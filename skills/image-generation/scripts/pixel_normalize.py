#!/usr/bin/env python3
"""pixel_normalize.py — regrid to the logical pixel size, quantise, binary alpha (S29).

Downsampling takes the block majority (the mode), never an average: an average invents a colour the
palette does not have and softens the pixel edge a pixel-art asset must keep. The result is
deterministic — the same input gives the same bytes.
"""

import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import _common  # noqa: E402

TOOL = "pixel_normalize"
SIZE = re.compile(r"^([0-9]+)[xX]([0-9]+)$")


def parse_size(text, what):
    match = SIZE.match(text.strip())
    if not match:
        _common.fail("%s takes WxH, for example 4x4: %s" % (what, text))
    width = int(match.group(1))
    height = int(match.group(2))
    if width < 1 or height < 1:
        _common.fail("%s needs positive dimensions: %s" % (what, text))
    return (width, height)


def block_size(args, width, height):
    """The source pixels per logical pixel, and the logical grid it produces."""
    if args.logical_pixel and args.logical_size:
        _common.fail("pass either --logical-size or --logical-pixel, not both")
    if args.logical_pixel:
        if args.logical_pixel < 1:
            _common.fail("--logical-pixel must be at least 1: %s" % args.logical_pixel)
        if width % args.logical_pixel or height % args.logical_pixel:
            _common.fail(
                "--logical-pixel %d does not divide %dx%d" % (args.logical_pixel, width, height)
            )
        return args.logical_pixel, (width // args.logical_pixel, height // args.logical_pixel)
    if args.logical_size:
        logical = parse_size(args.logical_size, "--logical-size")
        if width % logical[0] or height % logical[1]:
            _common.fail("--logical-size %dx%d does not divide %dx%d" % (logical[0], logical[1], width, height))
        return (width // logical[0], height // logical[1]), logical
    return 1, (width, height)


def regrid(image, block, logical):
    from PIL import Image

    step_x, step_y = block if isinstance(block, tuple) else (block, block)
    source = image.convert("RGBA")
    width, height = source.size
    data = source.tobytes()
    target = Image.new("RGBA", logical)
    pixels = target.load()
    for cell_y in range(logical[1]):
        for cell_x in range(logical[0]):
            counts = {}
            order = []
            for y in range(cell_y * step_y, min((cell_y + 1) * step_y, height)):
                base = y * width * 4
                for x in range(cell_x * step_x, min((cell_x + 1) * step_x, width)):
                    index = base + x * 4
                    key = data[index:index + 4]
                    if key in counts:
                        counts[key] += 1
                    else:
                        counts[key] = 1
                        order.append(key)
            best = None
            best_count = -1
            for key in order:
                count = counts[key]
                if count > best_count:
                    best = key
                    best_count = count
            pixels[cell_x, cell_y] = (best[0], best[1], best[2], best[3])
    return target


def palette_from_file(path):
    if path.lower().endswith(".hex"):
        colors = []
        for line in _common.read_text(path, "palette file").splitlines():
            entry = line.strip()
            if not entry:
                continue
            if entry.startswith("#") and len(entry) != 7:
                continue  # a comment, not a colour
            if entry.startswith("#") or len(entry) == 6:
                colors.append(_common.hex_rgb(entry, "palette entry"))
        if not colors:
            _common.fail("palette file has no colours: %s" % path)
        return colors
    image = _common.open_image(path, "palette image").convert("RGBA")
    data = image.tobytes()
    counts = {}
    for index in range(0, len(data), 4):
        if data[index + 3] == 0:
            continue
        key = data[index:index + 3]
        counts[key] = counts.get(key, 0) + 1
    if not counts:
        _common.fail("palette image has no visible colour: %s" % path)
    ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    return [(key[0], key[1], key[2]) for key, _ in ranked]


def visible_counts(image):
    data = image.convert("RGBA").tobytes()
    counts = {}
    for index in range(0, len(data), 4):
        if data[index + 3] == 0:
            continue
        key = data[index:index + 3]
        counts[key] = counts.get(key, 0) + 1
    return counts


def quantise(image, colors):
    if not colors:
        return image
    source = image.convert("RGBA")
    data = bytearray(source.tobytes())
    for index in range(0, len(data), 4):
        if data[index + 3] == 0:
            continue
        pixel = (data[index], data[index + 1], data[index + 2])
        best = colors[0]
        best_distance = None
        for candidate in colors:
            distance = (
                (pixel[0] - candidate[0]) ** 2
                + (pixel[1] - candidate[1]) ** 2
                + (pixel[2] - candidate[2]) ** 2
            )
            if best_distance is None or distance < best_distance:
                best = candidate
                best_distance = distance
        data[index] = best[0]
        data[index + 1] = best[1]
        data[index + 2] = best[2]
    from PIL import Image

    return Image.frombytes("RGBA", source.size, bytes(data))


def binary_alpha(image, threshold):
    from PIL import Image

    source = image.convert("RGBA")
    data = bytearray(source.tobytes())
    for index in range(3, len(data), 4):
        data[index] = 255 if data[index] >= threshold else 0
    return Image.frombytes("RGBA", source.size, bytes(data))


def normalise(args):
    _common.pillow()
    from PIL import Image

    if args.binary_alpha is not None and not 1 <= args.binary_alpha <= 255:
        _common.fail("--binary-alpha takes a threshold from 1 to 255: %s" % args.binary_alpha)
    if args.scale is not None and args.scale < 1:
        _common.fail("--scale must be at least 1: %s" % args.scale)
    if args.colors is not None and args.colors < 1:
        _common.fail("--colors must be at least 1: %s" % args.colors)
    image = _common.open_image(args.input)
    source_width, source_height = image.size
    block, logical = block_size(args, source_width, source_height)
    result = regrid(image, block, logical) if block != 1 else image.convert("RGBA")

    if args.palette:
        colors = palette_from_file(args.palette)
    elif args.colors is not None:
        counts = visible_counts(result)
        ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
        colors = [(key[0], key[1], key[2]) for key, _ in ranked[: args.colors]]
    else:
        colors = None
    result = quantise(result, colors)
    if args.binary_alpha is not None:
        result = binary_alpha(result, args.binary_alpha)
    scale = args.scale or 1
    if scale != 1:
        result = result.resize((logical[0] * scale, logical[1] * scale), Image.NEAREST)

    digest = _common.save_image(result, args.out, args.force)
    facts = _common.analyse(result)
    palette = [_common.rgb_hex(color) for color in colors] if colors else []
    payload = {
        "input": args.input,
        "out": args.out,
        "source": {"width": source_width, "height": source_height},
        "logical": {"width": logical[0], "height": logical[1]},
        "block": block if not isinstance(block, tuple) else block[0],
        "scale": scale,
        "colors": facts["colors"],
        "palette": palette,
        "binary_alpha": args.binary_alpha,
        "sha256": digest,
    }
    human = [
        "%s -> %s" % (args.input, args.out),
        "%dx%d logical at block %s, scale %d: %dx%d, %d colours"
        % (
            logical[0],
            logical[1],
            payload["block"],
            scale,
            facts["width"],
            facts["height"],
            facts["colors"],
        ),
    ]
    return payload, human, _common.OK


def main(argv):
    parser = _common.Parser(prog="pixel_normalize.py", description="Regrid, quantise and binarise alpha.")
    parser.add_argument("input", help="the image to normalise")
    parser.add_argument("--out", required=True, help="the RGBA PNG to write")
    parser.add_argument("--logical-size", metavar="WxH", help="the logical grid, for example 32x32")
    parser.add_argument("--logical-pixel", type=int, metavar="N", help="source pixels per logical pixel")
    parser.add_argument("--scale", type=int, metavar="F", help="upscale the logical grid by F (nearest neighbour)")
    parser.add_argument("--colors", type=int, metavar="N", help="quantise to at most N colours")
    parser.add_argument("--palette", metavar="PATH", help="quantise to the colours of a .png or .hex palette")
    parser.add_argument("--binary-alpha", type=int, metavar="THRESHOLD", help="alpha below the threshold becomes 0, the rest 255")
    parser.add_argument("--force", action="store_true", help="replace an existing output")
    parser.add_argument("--json", action="store_true", help="print exactly one JSON object")
    args = parser.parse_args(argv)
    return _common.run(TOOL, args.json, lambda: normalise(args))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
