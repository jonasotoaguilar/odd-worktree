#!/usr/bin/env python3
"""asset_report.py — measure one image; a person's eye is not the check (S24, S29).

Transparency is a measurement: an alpha channel exists AND at least one pixel is fully
transparent. A baked checkerboard is two alternating grey fills painted into opaque pixels, and
it is reported as such. The same measurement records the fringe share, the opaque bounding box,
the occupancy, the edge contact and the colour count, and `--pivot` validates that the pivot of
the measured bounding box falls inside the cell without moving the art.
"""

import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import _common  # noqa: E402

TOOL = "asset_report"
SIZE = re.compile(r"^([0-9]+)[xX]([0-9]+)$")


def parse_size(text):
    match = SIZE.match(text.strip())
    if not match:
        _common.fail("--expect-size takes WxH, for example 64x64: %s" % text)
    return (int(match.group(1)), int(match.group(2)))


def pivot_facts(facts, anchor, cell):
    bounds = facts["bbox"]
    if bounds is None:
        return {"anchor": anchor, "x": None, "y": None, "inside": False, "cell": cell}
    x = (bounds["left"] + bounds["right"] + 1) // 2
    if anchor == "bottom-center":
        y = bounds["bottom"]
    else:
        y = (bounds["top"] + bounds["bottom"] + 1) // 2
    inside = 0 <= x < facts["width"] and 0 <= y < facts["height"]
    return {"anchor": anchor, "x": x, "y": y, "inside": inside, "cell": cell}


def report(args):
    _common.pillow()
    image = _common.open_image(args.path)
    facts = _common.analyse(image)
    problems = []

    if args.expect_size:
        expected = parse_size(args.expect_size)
        if (facts["width"], facts["height"]) != expected:
            problems.append(
                "size is %dx%d but %dx%d was expected" % (facts["width"], facts["height"], expected[0], expected[1])
            )

    checkerboard = _common.detect_checkerboard(image)
    if checkerboard:
        problems.append(
            "baked checkerboard: %d px blocks of %s and %s cover %d%% of the image, so the background is painted, not transparent"
            % (
                checkerboard["block"],
                checkerboard["colours"][0],
                checkerboard["colours"][1],
                int(round(checkerboard["share"] * 100)),
            )
        )

    if args.require_alpha:
        problems.extend(_common.transparency_problems(facts))

    if args.max_colors is not None and facts["colors"] > args.max_colors:
        problems.append("%d colours, over the %d allowed by --max-colors" % (facts["colors"], args.max_colors))

    if args.edge_touch == "forbid":
        touching = [side for side in ("left", "right", "top", "bottom") if facts["edge"][side]]
        if touching:
            problems.append("the subject touches the %s edge; --edge-touch forbid" % "/".join(touching))

    pivot = None
    if args.pivot:
        pivot = pivot_facts(facts, args.pivot, "%dx%d" % (facts["width"], facts["height"]))
        if not pivot["inside"]:
            problems.append(
                "the %s pivot does not fall inside the %dx%d cell" % (args.pivot, facts["width"], facts["height"])
            )

    payload = {
        "path": args.path,
        "width": facts["width"],
        "height": facts["height"],
        "mode": facts["mode"],
        "has_alpha": facts["has_alpha"],
        "transparent": facts["transparent"],
        "partial": facts["partial"],
        "opaque": facts["opaque"],
        "fringe_share": facts["fringe_share"],
        "colors": facts["colors"],
        "occupancy": facts["occupancy"],
        "bbox": facts["bbox"],
        "edge": facts["edge"],
        "checkerboard": checkerboard,
        "pivot": pivot,
        "problems": problems,
    }
    human = [
        "%s: %dx%d %s%s" % (args.path, facts["width"], facts["height"], facts["mode"], "" if facts["has_alpha"] else " (no alpha channel)"),
        "alpha: %d transparent, %d partial, %d opaque (fringe %.2f%%)"
        % (facts["transparent"], facts["partial"], facts["opaque"], facts["fringe_share"] * 100.0),
    ]
    if facts["bbox"]:
        human.append(
            "bbox: %d,%d..%d,%d (%dx%d), occupancy %.2f%%"
            % (
                facts["bbox"]["left"],
                facts["bbox"]["top"],
                facts["bbox"]["right"],
                facts["bbox"]["bottom"],
                facts["bbox"]["width"],
                facts["bbox"]["height"],
                facts["occupancy"] * 100.0,
            )
        )
    else:
        human.append("bbox: nothing visible, the file is fully transparent")
    human.append("colours: %d" % facts["colors"])
    if pivot:
        human.append("pivot %s: %s,%s inside %s" % (pivot["anchor"], pivot["x"], pivot["y"], pivot["inside"]))
    if problems:
        human.extend("problem: " + problem for problem in problems)
    else:
        human.append("problems: none")
    return payload, human, _common.OK if not problems else _common.CHECK_FAILED


def main(argv):
    parser = _common.Parser(prog="asset_report.py", description="Measure one image and fail on what an eye misses.")
    parser.add_argument("path", help="the image to measure")
    parser.add_argument("--expect-size", metavar="WxH", help="exact expected size, for example 64x64")
    parser.add_argument("--require-alpha", action="store_true", help="fail unless real transparency is present")
    parser.add_argument("--max-colors", type=int, metavar="N", help="fail above N distinct visible colours")
    parser.add_argument("--pivot", choices=("bottom-center", "center"), help="validate this pivot of the measured bounding box")
    parser.add_argument("--edge-touch", choices=("forbid", "allow"), default="allow", help="fail when the subject touches the cell edge")
    parser.add_argument("--json", action="store_true", help="print exactly one JSON object")
    args = parser.parse_args(argv)
    return _common.run(TOOL, args.json, lambda: report(args))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
