#!/usr/bin/env python3
"""contact_sheet.py — nearest-neighbour preview over a checkerboard, with labels (S29).

A preview is for looking, so it never resamples the art smoothly: the frames are scaled with
nearest neighbour over a checkerboard, which makes a transparent background and a painted
checkerboard tell themselves apart at a glance.
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import _common  # noqa: E402

TOOL = "contact_sheet"
PADDING = 4
LABEL_HEIGHT = 12
CHECKER_LIGHT = (200, 200, 200, 255)
CHECKER_DARK = (150, 150, 150, 255)
LABEL_TEXT = (24, 24, 28, 255)
LABEL_BACKGROUND = (235, 235, 235, 255)


def preview_cell(image, size):
    from PIL import Image

    source = image.convert("RGBA")
    width, height = source.size
    if not width or not height:
        return source
    scale = min(size / float(width), size / float(height))
    target = (max(1, int(round(width * scale))), max(1, int(round(height * scale))))
    return source.resize(target, Image.NEAREST)


def checkerboard(width, height, square):
    from PIL import Image

    board = Image.new("RGBA", (width, height), CHECKER_LIGHT)
    pixels = board.load()
    for y in range(height):
        for x in range(width):
            if ((x // square) + (y // square)) % 2:
                pixels[x, y] = CHECKER_DARK
    return board


def sheet(args):
    _common.pillow()
    from PIL import Image, ImageDraw, ImageFont

    if not args.images:
        _common.fail("contact_sheet needs at least one image")
    if args.cell < 8:
        _common.fail("--cell must be at least 8: %s" % args.cell)
    if args.columns < 1:
        _common.fail("--columns must be at least 1: %s" % args.columns)
    images = [_common.open_image(path, "image") for path in args.images]
    columns = min(args.columns, len(images))
    rows = int(math.ceil(len(images) / float(columns)))
    cell_width = args.cell
    cell_height = args.cell + LABEL_HEIGHT + PADDING
    width = columns * (cell_width + PADDING) + PADDING
    height = rows * cell_height + PADDING
    board = checkerboard(width, height, 8)
    draw = ImageDraw.Draw(board)
    font = ImageFont.load_default()
    cells = []
    for index, (path, image) in enumerate(zip(args.images, images)):
        row = index // columns
        column = index % columns
        left = PADDING + column * (cell_width + PADDING)
        top = PADDING + row * cell_height
        tile = checkerboard(cell_width, args.cell, 8)
        preview = preview_cell(image, args.cell)
        tile.paste(preview, ((cell_width - preview.size[0]) // 2, (args.cell - preview.size[1]) // 2))
        board.paste(tile, (left, top))
        label = os.path.splitext(os.path.basename(path))[0]
        draw.rectangle([left, top + args.cell, left + cell_width, top + args.cell + LABEL_HEIGHT], fill=LABEL_BACKGROUND)
        draw.text((left + 2, top + args.cell + 1), label, fill=LABEL_TEXT, font=font)
        cells.append(
            {"path": path, "label": label, "x": left, "y": top, "width": preview.size[0], "height": preview.size[1]}
        )
    digest = _common.save_image(board, args.out, args.force)
    payload = {
        "out": args.out,
        "width": width,
        "height": height,
        "columns": columns,
        "cell": args.cell,
        "count": len(cells),
        "cells": cells,
        "sha256": digest,
    }
    human = ["%s: %d images over a checkerboard, %dx%d" % (args.out, len(cells), width, height)]
    human.extend("%s at %d,%d" % (cell["label"], cell["x"], cell["y"]) for cell in cells)
    return payload, human, _common.OK


def main(argv):
    parser = _common.Parser(prog="contact_sheet.py", description="Preview images over a checkerboard with labels.")
    parser.add_argument("images", nargs="+", help="the images to preview")
    parser.add_argument("--out", required=True, help="the preview PNG to write")
    parser.add_argument("--cell", type=int, default=96, help="the preview cell size in px (default 96)")
    parser.add_argument("--columns", type=int, default=4, help="cells per row (default 4)")
    parser.add_argument("--force", action="store_true", help="replace an existing preview")
    parser.add_argument("--json", action="store_true", help="print exactly one JSON object")
    args = parser.parse_args(argv)
    return _common.run(TOOL, args.json, lambda: sheet(args))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
