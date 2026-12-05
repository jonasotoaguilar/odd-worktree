#!/usr/bin/env python3
"""sheet_tool.py — slice, align, pack and loop-check a sprite sheet (S29).

`slice` cuts a generated strip or grid into frames, `align` puts every frame on one shared canvas
around one anchor and reports how far each frame had to move, `pack` writes the sheet plus
`<name>.sheet.json`, and `loop-check` compares the seam against the motion baseline so a cycle
that does not close is a failed check and not an opinion.
"""

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import _common  # noqa: E402

TOOL = "sheet_tool"
ANCHORS = ("bottom-center", "center", "bottom-left")
LOOP_POLICIES = ("cycle", "pingpong", "oneshot")


def anchor_point(width, height, anchor):
    if anchor == "center":
        return (width // 2, height // 2)
    if anchor == "bottom-left":
        return (0, height - 1)
    return (width // 2, height - 1)


def frame_anchor(facts, anchor):
    bounds = facts["bbox"]
    if bounds is None:
        return (0, 0)
    x = (bounds["left"] + bounds["right"] + 1) // 2
    if anchor == "center":
        return (x, (bounds["top"] + bounds["bottom"] + 1) // 2)
    if anchor == "bottom-left":
        return (bounds["left"], bounds["bottom"])
    return (x, bounds["bottom"])


def slice_sheet(args):
    _common.pillow()
    image = _common.open_image(args.sheet, "sheet")
    width, height = image.size
    if args.rows < 1 or args.cols < 1:
        _common.fail("--rows and --cols must be at least 1")
    if args.padding < 0 or args.gutter < 0:
        _common.fail("--padding and --gutter cannot be negative")
    inner_width = width - 2 * args.padding - (args.cols - 1) * args.gutter
    inner_height = height - 2 * args.padding - (args.rows - 1) * args.gutter
    if inner_width <= 0 or inner_height <= 0:
        _common.fail("padding and gutter leave no cell in a %dx%d sheet" % (width, height))
    if inner_width % args.cols or inner_height % args.rows:
        _common.fail("a %dx%d sheet does not cut into %dx%d equal cells" % (width, height, args.cols, args.rows))
    cell_width = inner_width // args.cols
    cell_height = inner_height // args.rows
    if args.frames is not None and args.frames != args.rows * args.cols:
        _common.fail("--frames %d does not match %d rows x %d cols" % (args.frames, args.rows, args.cols))

    prefix = args.prefix or os.path.splitext(os.path.basename(args.sheet))[0]
    targets = []
    for index in range(args.rows * args.cols):
        targets.append(os.path.join(args.out_dir, "%s-%03d.png" % (prefix, index)))
    _common.require_free(targets, args.force)
    frames = []
    for index, target in enumerate(targets):
        row = index // args.cols
        column = index % args.cols
        left = args.padding + column * (cell_width + args.gutter)
        top = args.padding + row * (cell_height + args.gutter)
        cell = image.crop((left, top, left + cell_width, top + cell_height)).convert("RGBA")
        _common.save_image(cell, target, args.force)
        frames.append({"index": index, "path": target, "width": cell_width, "height": cell_height})
    payload = {
        "command": "slice",
        "sheet": args.sheet,
        "rows": args.rows,
        "cols": args.cols,
        "padding": args.padding,
        "gutter": args.gutter,
        "cell": {"width": cell_width, "height": cell_height},
        "frames": frames,
        "count": len(frames),
    }
    human = [
        "%s: %dx%d -> %d frames of %dx%d in %s"
        % (args.sheet, width, height, len(frames), cell_width, cell_height, args.out_dir)
    ]
    human.extend("%03d %s" % (frame["index"], frame["path"]) for frame in frames)
    return payload, human, _common.OK


def align_frames(args):
    _common.pillow()
    from PIL import Image

    if not args.frames:
        _common.fail("align needs at least one frame")
    images = [_common.open_image(path, "frame") for path in args.frames]
    canvas_width = max(image.size[0] for image in images)
    canvas_height = max(image.size[1] for image in images)
    target = anchor_point(canvas_width, canvas_height, args.anchor)
    outs = []
    for path in args.frames:
        stem = os.path.splitext(os.path.basename(path))[0]
        outs.append(os.path.join(args.out_dir, stem + ".aligned.png"))
    _common.require_free(outs, args.force)
    frames = []
    for path, image, out in zip(args.frames, images, outs):
        facts = _common.analyse(image)
        here = frame_anchor(facts, args.anchor)
        drift_x = target[0] - here[0]
        drift_y = target[1] - here[1]
        canvas = Image.new("RGBA", (canvas_width, canvas_height), (0, 0, 0, 0))
        canvas.paste(image.convert("RGBA"), (drift_x, drift_y))
        _common.save_image(canvas, out, args.force)
        frames.append({"path": path, "out": out, "drift": {"dx": drift_x, "dy": drift_y}})
    payload = {
        "command": "align",
        "anchor": args.anchor,
        "canvas": {"width": canvas_width, "height": canvas_height},
        "frames": frames,
        "max_drift": max(max(abs(frame["drift"]["dx"]), abs(frame["drift"]["dy"])) for frame in frames),
    }
    human = ["align %d frames on %s of a %dx%d canvas" % (len(frames), args.anchor, canvas_width, canvas_height)]
    human.extend(
        "%s -> %s (drift %+d, %+d)" % (frame["path"], frame["out"], frame["drift"]["dx"], frame["drift"]["dy"])
        for frame in frames
    )
    return payload, human, _common.OK


def pack_sheet(args):
    _common.pillow()
    from PIL import Image

    if not args.frames:
        _common.fail("pack needs at least one frame")
    images = [_common.open_image(path, "frame") for path in args.frames]
    cell_width = max(image.size[0] for image in images)
    cell_height = max(image.size[1] for image in images)
    sheet = Image.new("RGBA", (cell_width * len(images), cell_height), (0, 0, 0, 0))
    frames = []
    for index, (path, image) in enumerate(zip(args.frames, images)):
        left = index * cell_width + (cell_width - image.size[0]) // 2
        top = cell_height - image.size[1] if args.anchor != "center" else (cell_height - image.size[1]) // 2
        sheet.paste(image.convert("RGBA"), (left, top))
        frames.append(
            {"index": index, "path": path, "x": left, "y": top, "width": image.size[0], "height": image.size[1]}
        )
    sheet_path = os.path.join(args.out_dir, args.name + ".png")
    sidecar_path = os.path.join(args.out_dir, args.name + ".sheet.json")
    _common.require_free([sheet_path, sidecar_path], args.force)
    digest = _common.save_image(sheet, sheet_path, args.force)
    clips = {
        args.clip: {
            "frames": [frame["index"] for frame in frames],
            "duration_ms": args.duration_ms,
            "loop_policy": args.loop_policy,
        }
    }
    sidecar = {
        "name": args.name,
        "sheet": os.path.basename(sheet_path),
        "sha256": digest,
        "anchor": args.anchor,
        "cell": {"width": cell_width, "height": cell_height},
        "frames": frames,
        "clips": clips,
    }
    _common.write_text(sidecar_path, json.dumps(sidecar, indent=2, sort_keys=True) + "\n", args.force)
    payload = {
        "command": "pack",
        "name": args.name,
        "sheet": sheet_path,
        "sidecar": sidecar_path,
        "anchor": args.anchor,
        "cell": {"width": cell_width, "height": cell_height},
        "frames": frames,
        "clips": clips,
    }
    human = [
        "%s: %d frames of %dx%d -> %s and %s"
        % (args.name, len(frames), cell_width, cell_height, sheet_path, sidecar_path)
    ]
    return payload, human, _common.OK


def loop_check(args):
    _common.pillow()
    if len(args.frames) < 2:
        _common.fail("loop-check needs at least two frames")
    images = [_common.open_image(path, "frame") for path in args.frames]
    first = images[0].size
    for path, image in zip(args.frames, images):
        if image.size != first:
            _common.fail("frames must be the same size: %s is %dx%d" % (path, image.size[0], image.size[1]))
    steps = [
        _common.mean_absolute_difference(images[index], images[index + 1]) for index in range(len(images) - 1)
    ]
    seam = _common.mean_absolute_difference(images[-1], images[0])
    baseline = sum(steps) / float(len(steps)) if steps else 0.0
    if baseline > 0:
        ratio = seam / baseline
        exceeded = ratio > args.max_ratio
        reported_ratio = round(ratio, 6)
    else:
        ratio = None
        exceeded = seam > 0
        reported_ratio = None
    problems = []
    if exceeded:
        detail = "%.2f" % ratio if ratio is not None else "an infinite"
        problems.append(
            "the seam is %s times the motion baseline (max %.2f): the cycle does not close"
            % (detail, args.max_ratio)
        )
    payload = {
        "command": "loop-check",
        "frames": len(images),
        "seam_delta": round(seam, 6),
        "motion_baseline": round(baseline, 6),
        "ratio": reported_ratio,
        "max_ratio": args.max_ratio,
        "problems": problems,
    }
    human = [
        "seam %.4f against a motion baseline of %.4f: ratio %s (max %.2f)"
        % (seam, baseline, "n/a" if reported_ratio is None else "%.2f" % reported_ratio, args.max_ratio)
    ]
    human.extend("problem: " + problem for problem in problems)
    return payload, human, _common.OK if not problems else _common.CHECK_FAILED


def add_output_options(parser):
    parser.add_argument("--out-dir", required=True, help="the directory the files are written to")
    parser.add_argument("--force", action="store_true", help="replace existing outputs")
    parser.add_argument("--json", action="store_true", help="print exactly one JSON object")


def main(argv):
    parser = _common.Parser(prog="sheet_tool.py", description="Slice, align, pack and loop-check a sprite sheet.")
    subparsers = parser.add_subparsers(dest="command")

    slicing = subparsers.add_parser("slice", help="cut a strip or grid into frame files")
    slicing.add_argument("sheet")
    slicing.add_argument("--rows", type=int, required=True)
    slicing.add_argument("--cols", type=int, required=True)
    slicing.add_argument("--padding", type=int, default=0, help="outer border in px")
    slicing.add_argument("--gutter", type=int, default=0, help="gap between cells in px")
    slicing.add_argument("--frames", type=int, help="assert the expected frame count")
    slicing.add_argument("--prefix", help="frame file prefix (default: the sheet name)")
    add_output_options(slicing)

    aligning = subparsers.add_parser("align", help="put every frame on one canvas around one anchor")
    aligning.add_argument("frames", nargs="+")
    aligning.add_argument("--anchor", choices=ANCHORS, default="bottom-center")
    add_output_options(aligning)

    packing = subparsers.add_parser("pack", help="write the sheet and its sidecar")
    packing.add_argument("frames", nargs="+")
    packing.add_argument("--name", required=True, help="the sheet and sidecar file name")
    packing.add_argument("--clip", help="the clip name (default: the sheet name)")
    packing.add_argument("--duration-ms", type=int, default=100)
    packing.add_argument("--loop-policy", choices=LOOP_POLICIES, default="cycle")
    packing.add_argument("--anchor", choices=ANCHORS, default="bottom-center")
    add_output_options(packing)

    looping = subparsers.add_parser("loop-check", help="compare the seam with the motion baseline")
    looping.add_argument("frames", nargs="+")
    looping.add_argument("--max-ratio", type=float, default=1.5, help="fail above this seam/baseline ratio (default 1.5)")
    looping.add_argument("--json", action="store_true", help="print exactly one JSON object")

    args = parser.parse_args(argv)
    if not args.command:
        parser.error("one of slice, align, pack or loop-check is required")
    if args.command == "slice":
        return _common.run(TOOL, args.json, lambda: slice_sheet(args))
    if args.command == "align":
        return _common.run(TOOL, args.json, lambda: align_frames(args))
    if args.command == "pack":
        return _common.run(TOOL, args.json, lambda: pack_sheet(args))
    return _common.run(TOOL, args.json, lambda: loop_check(args))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
