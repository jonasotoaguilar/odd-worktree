#!/usr/bin/env python3
"""key_to_alpha.py — flat key colour to real alpha with despill and a residue refusal (S24, S29).

Every route that cannot produce native alpha generates on a flat key colour; this script is the
answer. The key is removed from the background region connected to the image border only, so a
subject that legitimately contains the key colour stays visible: those pixels are the residue, and
while any remain above `--max-residue` the script publishes nothing and says how many. The answer
is to pass `--key` another colour.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import _common  # noqa: E402

TOOL = "key_to_alpha"


def neighbours(index, width, height):
    x = index % width
    y = index // width
    if x > 0:
        yield index - 1
    if x + 1 < width:
        yield index + 1
    if y > 0:
        yield index - width
    if y + 1 < height:
        yield index + width


def background_mask(data, width, height, key, tolerance):
    """Pixels near the key colour that are connected to the border through such pixels."""
    total = width * height
    limit = tolerance * tolerance
    near = [False] * total
    for index in range(total):
        base = index * 4
        delta_r = data[base] - key[0]
        delta_g = data[base + 1] - key[1]
        delta_b = data[base + 2] - key[2]
        near[index] = delta_r * delta_r + delta_g * delta_g + delta_b * delta_b <= limit
    mask = bytearray(total)
    stack = []
    for x in range(width):
        for index in (x, (height - 1) * width + x):
            if near[index] and not mask[index]:
                mask[index] = 1
                stack.append(index)
    for y in range(height):
        for index in (y * width, y * width + width - 1):
            if near[index] and not mask[index]:
                mask[index] = 1
                stack.append(index)
    while stack:
        index = stack.pop()
        for candidate in neighbours(index, width, height):
            if near[candidate] and not mask[candidate]:
                mask[candidate] = 1
                stack.append(candidate)
    return mask


def despill(pixel, key):
    """Pull the key tint out of one edge pixel: clamp the key-dominant channels to the others."""
    dominant = [channel for channel in range(3) if key[channel] >= 128]
    rest = [channel for channel in range(3) if key[channel] < 128]
    if not dominant or not rest:
        return pixel
    ceiling = max(pixel[channel] for channel in rest)
    result = list(pixel)
    for channel in dominant:
        if result[channel] > ceiling:
            result[channel] = ceiling
    return tuple(result)


def key_out(args):
    _common.pillow()
    from PIL import Image

    if args.tolerance < 1:
        _common.fail("--tolerance must be at least 1: %s" % args.tolerance)
    if args.max_residue < 0:
        _common.fail("--max-residue cannot be negative: %s" % args.max_residue)
    key = _common.hex_rgb(args.key, "--key")
    image = _common.open_image(args.input).convert("RGBA")
    width, height = image.size
    data = image.tobytes()
    total = width * height
    keyed = background_mask(data, width, height, key, args.tolerance)

    out = bytearray(data)
    residue = 0
    soft = 0
    removed = 0
    limit = args.tolerance
    for index in range(total):
        base = index * 4
        if keyed[index]:
            out[base + 3] = 0
            removed += 1
            continue
        delta_r = data[base] - key[0]
        delta_g = data[base + 1] - key[1]
        delta_b = data[base + 2] - key[2]
        distance = (delta_r * delta_r + delta_g * delta_g + delta_b * delta_b) ** 0.5
        if distance <= limit:
            residue += 1
            continue
        if distance > 2 * limit:
            continue
        if not any(keyed[candidate] for candidate in neighbours(index, width, height)):
            continue
        alpha = int(round(255.0 * (distance - limit) / float(limit)))
        if alpha < 1:
            alpha = 1
        if alpha > 255:
            alpha = 255
        out[base + 3] = (data[base + 3] * alpha) // 255
        r, g, b = despill((data[base], data[base + 1], data[base + 2]), key)
        out[base] = r
        out[base + 1] = g
        out[base + 2] = b
        soft += 1

    if residue > args.max_residue:
        noun = "pixel" if residue == 1 else "pixels"
        sentence = (
            "%d key-coloured %s remain visible (%s); pass --key another colour or raise --max-residue"
            % (residue, noun, _common.rgb_hex(key))
        )
        sys.stderr.write(sentence + "\n")
        payload = {
            "input": args.input,
            "out": args.out,
            "key": _common.rgb_hex(key),
            "tolerance": args.tolerance,
            "max_residue": args.max_residue,
            "width": width,
            "height": height,
            "keyed": removed,
            "soft": soft,
            "residue": residue,
            "published": False,
        }
        return payload, [sentence, "nothing was written to %s" % args.out], _common.NOTHING_PUBLISHED

    result = Image.frombytes("RGBA", (width, height), bytes(out))
    digest = _common.save_image(result, args.out, args.force)
    payload = {
        "input": args.input,
        "out": args.out,
        "key": _common.rgb_hex(key),
        "tolerance": args.tolerance,
        "max_residue": args.max_residue,
        "width": width,
        "height": height,
        "keyed": removed,
        "soft": soft,
        "residue": residue,
        "sha256": digest,
    }
    human = [
        "%s -> %s (%dx%d RGBA)" % (args.input, args.out, width, height),
        "key %s within %d: %d px keyed out, %d soft edge px despilled, residue %d"
        % (_common.rgb_hex(key), args.tolerance, removed, soft, residue),
    ]
    return payload, human, _common.OK


def main(argv):
    parser = _common.Parser(prog="key_to_alpha.py", description="Turn a flat key colour into real alpha.")
    parser.add_argument("input", help="the image generated on a flat key colour")
    parser.add_argument("--out", required=True, help="the RGBA PNG to write")
    parser.add_argument("--key", default="#FF00FF", metavar="#RRGGBB", help="the flat key colour (default #FF00FF)")
    parser.add_argument("--tolerance", type=int, default=40, help="RGB distance treated as the key (default 40)")
    parser.add_argument("--max-residue", type=int, default=0, help="refuse above this many visible key-coloured pixels (default 0)")
    parser.add_argument("--force", action="store_true", help="replace an existing output")
    parser.add_argument("--json", action="store_true", help="print exactly one JSON object")
    args = parser.parse_args(argv)
    return _common.run(TOOL, args.json, lambda: key_out(args))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
