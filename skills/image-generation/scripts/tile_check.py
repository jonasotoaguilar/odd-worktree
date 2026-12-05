#!/usr/bin/env python3
"""tile_check.py — the 3x3 repeat proof and the opposite-edge difference (S29).

A tile is seamless when the pixels at one edge continue into the pixels at the opposite edge. The
measurement is the mean absolute difference between the first and last column and between the first
and last row, on a 0-1 scale; over `--threshold` the check fails, and `--proof` writes the 3x3
repeat sheet so the seam is visible as well as measured.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import _common  # noqa: E402

TOOL = "tile_check"


def edge_difference(image, vertical):
    rgba = image.convert("RGBA")
    width, height = rgba.size
    data = rgba.tobytes()
    total = 0
    count = 0
    if vertical:
        for y in range(height):
            left = y * width * 4
            right = left + (width - 1) * 4
            for channel in range(4):
                total += abs(data[left + channel] - data[right + channel])
                count += 1
    else:
        top = 0
        bottom = (height - 1) * width * 4
        for x in range(width):
            for channel in range(4):
                total += abs(data[top + x * 4 + channel] - data[bottom + x * 4 + channel])
                count += 1
    if not count:
        return 0.0
    return total / float(count) / 255.0


def check(args):
    _common.pillow()
    from PIL import Image

    if args.threshold < 0:
        _common.fail("--threshold cannot be negative: %s" % args.threshold)
    image = _common.open_image(args.path, "tile")
    width, height = image.size
    column_delta = edge_difference(image, True)
    row_delta = edge_difference(image, False)
    delta = max(column_delta, row_delta)
    seamless = delta <= args.threshold
    proof = None
    tiled = Image.new("RGBA", (width * 3, height * 3), (0, 0, 0, 0))
    rgba = image.convert("RGBA")
    for row in range(3):
        for column in range(3):
            tiled.paste(rgba, (column * width, row * height))
    if args.proof:
        _common.save_image(tiled, args.proof, args.force)
        proof = args.proof
    problems = []
    if not seamless:
        problems.append(
            "the tile seam is %.4f, over the %.2f threshold: the opposite edges do not continue"
            % (delta, args.threshold)
        )
    payload = {
        "path": args.path,
        "width": width,
        "height": height,
        "edge_column_delta": round(column_delta, 6),
        "edge_row_delta": round(row_delta, 6),
        "delta": round(delta, 6),
        "threshold": args.threshold,
        "seamless": seamless,
        "proof": proof,
        "proof_size": "%dx%d" % (tiled.size[0], tiled.size[1]),
        "problems": problems,
    }
    human = [
        "%s: %dx%d, edge column %.4f, edge row %.4f, seam %.4f (max %.2f)"
        % (args.path, width, height, column_delta, row_delta, delta, args.threshold),
    ]
    if proof:
        human.append("repeat proof: %s" % proof)
    human.extend("problem: " + problem for problem in problems)
    return payload, human, _common.OK if seamless else _common.CHECK_FAILED


def main(argv):
    parser = _common.Parser(prog="tile_check.py", description="Prove a tile repeats without a seam.")
    parser.add_argument("path", help="the tile image")
    parser.add_argument("--threshold", type=float, default=0.03, help="fail above this edge difference (default 0.03)")
    parser.add_argument("--proof", metavar="PATH", help="write the 3x3 repeat proof sheet here")
    parser.add_argument("--force", action="store_true", help="replace an existing proof sheet")
    parser.add_argument("--json", action="store_true", help="print exactly one JSON object")
    args = parser.parse_args(argv)
    return _common.run(TOOL, args.json, lambda: check(args))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
