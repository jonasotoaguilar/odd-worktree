#!/usr/bin/env python3
"""asset_manifest.py — one sidecar record per asset (S28, S29, S38).

`record` measures the file with Pillow, hashes it, copies the art bible version and hash it was made
under, and stores the recipe the flags describe. Its own gate is kind-neutral: it records the measured
size and colour count, refuses a baked checkerboard, and requires real transparency only when
`--require-alpha` asks for it — so an opaque asset records clean, and its `checks` carries
`alpha_required: false` with no alpha verdict, so "not required" is never read as "passed". `check`
lists the assets made under an older bible, the ones whose file is gone and the ones whose bytes
changed. `approve` is the deliberate step that moves a draft to approved, and it never approves a file
that is missing or changed.

`--kind` accepts the game kinds and the bible's own `subjects[].kind` values, so a brand, product,
icon family, web surface or scene asset records exactly like a character does.
"""

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import _common  # noqa: E402

TOOL = "asset_manifest"
DEFAULT_MANIFEST = os.path.join("art", "asset-manifest.json")
DEFAULT_BIBLE = os.path.join("art", "art-bible.json")
KINDS = (
    "character",
    "environment",
    "prop",
    "tile",
    "ui",
    "effect",
    "icon",
    "other",
    "brand",
    "product",
    "icon-family",
    "web-surface",
    "scene",
)
TIERS = {
    "local": "local",
    "gemini": "gemini",
    "google": "gemini",
    "subscription": "subscription",
    "openai": "openai",
    "openrouter": "openrouter",
}


def manifest_of(args):
    return args.manifest or DEFAULT_MANIFEST


def bible_of(args):
    return args.bible or DEFAULT_BIBLE


def load_manifest(path):
    if not os.path.exists(path):
        return {"version": 1, "assets": []}
    manifest = _common.read_json(path, "asset manifest")
    if not isinstance(manifest, dict) or not isinstance(manifest.get("assets"), list):
        _common.fail("asset manifest has no assets list: %s" % path)
    return manifest


def resolve_asset_path(stored, manifest_path):
    if os.path.isabs(stored):
        return stored if os.path.exists(stored) else None
    project_root = os.path.dirname(os.path.dirname(os.path.abspath(manifest_path)))
    for base in (os.getcwd(), project_root, os.path.dirname(os.path.abspath(manifest_path))):
        candidate = os.path.join(base, stored)
        if os.path.exists(candidate):
            return candidate
    return None


def measure_checks(image, require_alpha):
    """The kind-neutral gate, plus the transparency rule only when it was asked for (S40)."""
    facts = _common.analyse(image)
    problems = list(_common.transparency_problems(facts)) if require_alpha else []
    checkerboard = _common.detect_checkerboard(image)
    if checkerboard:
        problems.append(
            "baked checkerboard: %d px blocks of %s and %s cover %d%% of the image"
            % (
                checkerboard["block"],
                checkerboard["colours"][0],
                checkerboard["colours"][1],
                int(round(checkerboard["share"] * 100)),
            )
        )
    return facts, {"ok": not problems, "problems": problems, "alpha_required": bool(require_alpha)}


def record(args):
    _common.pillow()
    if not args.id:
        _common.fail("--id is required")
    if args.kind not in KINDS:
        _common.fail("--kind must be one of %s: %s" % (", ".join(KINDS), args.kind))
    if not os.path.isfile(args.path):
        _common.fail("asset file not found: %s" % args.path)
    bible_path = bible_of(args)
    bible = _common.read_json(bible_path, "art bible")
    version = bible.get("version") if isinstance(bible, dict) else None
    if not isinstance(version, int) or isinstance(version, bool):
        _common.fail("art bible has no integer version: %s" % bible_path)
    manifest_path = manifest_of(args)
    manifest = load_manifest(manifest_path)

    image = _common.open_image(args.path, "asset file")
    facts, checks = measure_checks(image, args.require_alpha)
    prompt = ""
    if args.prompt_file:
        prompt = _common.read_text(args.prompt_file, "prompt file")
    tier = args.tier or TIERS.get(args.route)
    entry = {
        "id": args.id,
        "kind": args.kind,
        "path": args.path,
        "sha256": _common.sha256_file(args.path),
        "width": facts["width"],
        "height": facts["height"],
        "alpha": {
            "mode": facts["mode"],
            "has_alpha": facts["has_alpha"],
            "transparent": facts["transparent"],
            "partial": facts["partial"],
            "opaque": facts["opaque"],
            "fringe_share": facts["fringe_share"],
            "colors": facts["colors"],
        },
        "bible_version": version,
        "bible_sha256": _common.sha256_file(bible_path),
        "status": "draft",
        "recipe": {
            "route": args.route,
            "provider": args.provider,
            "model": args.model,
            "seed": args.seed,
            "tier": tier,
            "size": args.size or "%dx%d" % (facts["width"], facts["height"]),
            "steps": args.steps,
            "prompt": prompt,
            "prompt_sha256": _common.sha256_bytes(prompt.encode("utf-8")),
            "references": list(args.reference or []),
            "parent_sha256": _common.sha256_file(args.parent) if args.parent else None,
        },
        "checks": checks,
        "approved_by": None,
    }

    replaced = False
    for index, existing in enumerate(manifest["assets"]):
        if isinstance(existing, dict) and existing.get("id") == args.id:
            if not args.force:
                _common.fail(
                    "asset id %s is already recorded; pass --force to replace it" % args.id,
                    _common.NOTHING_PUBLISHED,
                )
            manifest["assets"][index] = entry
            replaced = True
            break
    if not replaced:
        manifest["assets"].append(entry)
    _common.write_text(manifest_path, _common.json_text(manifest), True)
    _common.ensure_staging(os.path.dirname(os.path.abspath(manifest_path)))
    payload = {
        "command": "record",
        "manifest": manifest_path,
        "bible": bible_path,
        "bible_version": version,
        "replaced": replaced,
        "entry": entry,
    }
    human = [
        "recorded %s (%s) %dx%d in %s" % (entry["id"], entry["path"], entry["width"], entry["height"], manifest_path),
        "bible version %s, status %s, checks %s" % (entry["bible_version"], entry["status"], "ok" if checks["ok"] else "failed"),
    ]
    human.extend("problem: " + problem for problem in checks["problems"])
    return payload, human, _common.OK


def check(args):
    manifest_path = manifest_of(args)
    bible_path = bible_of(args)
    manifest = load_manifest(manifest_path)
    bible = _common.read_json(bible_path, "art bible")
    bible_sha256 = _common.sha256_file(bible_path)
    stale = []
    missing = []
    mismatched = []
    status = {"draft": 0, "approved": 0}
    for entry in manifest["assets"]:
        if not isinstance(entry, dict):
            continue
        identifier = entry.get("id")
        if entry.get("bible_sha256") != bible_sha256:
            stale.append(identifier)
        resolved = resolve_asset_path(entry.get("path") or "", manifest_path)
        if resolved is None:
            missing.append(identifier)
        elif _common.sha256_file(resolved) != entry.get("sha256"):
            mismatched.append(identifier)
        if entry.get("status") in status:
            status[entry["status"]] += 1
    problems = []
    problems.extend("%s was made under an older art bible" % identifier for identifier in stale)
    problems.extend("%s is missing on disk" % identifier for identifier in missing)
    problems.extend("%s no longer matches its recorded sha256" % identifier for identifier in mismatched)
    payload = {
        "command": "check",
        "manifest": manifest_path,
        "bible": bible_path,
        "bible_version": bible.get("version") if isinstance(bible, dict) else None,
        "bible_sha256": bible_sha256,
        "assets": len(manifest["assets"]),
        "stale": stale,
        "missing": missing,
        "hash_mismatch": mismatched,
        "status": status,
        "problems": problems,
    }
    human = ["%s: %d assets, %d stale, %d missing, %d changed" % (manifest_path, len(manifest["assets"]), len(stale), len(missing), len(mismatched))]
    human.extend("problem: " + problem for problem in problems)
    return payload, human, _common.OK if not problems else _common.CHECK_FAILED


def approve(args):
    manifest_path = manifest_of(args)
    manifest = load_manifest(manifest_path)
    entry = None
    for existing in manifest["assets"]:
        if isinstance(existing, dict) and existing.get("id") == args.id:
            entry = existing
            break
    if entry is None:
        known = ", ".join(str(existing.get("id")) for existing in manifest["assets"] if isinstance(existing, dict))
        _common.fail("unknown asset id %s; recorded ids: %s" % (args.id, known or "none"))
    problems = []
    resolved = resolve_asset_path(entry.get("path") or "", manifest_path)
    if resolved is None:
        problems.append("%s is missing on disk" % args.id)
    elif _common.sha256_file(resolved) != entry.get("sha256"):
        problems.append("%s no longer matches its recorded sha256" % args.id)
    if problems:
        _common.fail("cannot approve %s: %s" % (args.id, "; ".join(problems)), _common.CHECK_FAILED)
    entry["status"] = "approved"
    entry["approved_by"] = args.by
    _common.write_text(manifest_path, _common.json_text(manifest), True)
    _common.ensure_staging(os.path.dirname(os.path.abspath(manifest_path)))
    payload = {
        "command": "approve",
        "manifest": manifest_path,
        "entry": {"id": entry["id"], "status": entry["status"], "approved_by": entry["approved_by"]},
    }
    human = ["approved %s%s" % (entry["id"], " by " + entry["approved_by"] if entry["approved_by"] else "")]
    return payload, human, _common.OK


def main(argv):
    parser = _common.Parser(prog="asset_manifest.py", description="Record, check and approve the project assets.")
    subparsers = parser.add_subparsers(dest="command")

    recording = subparsers.add_parser("record", help="measure one asset and write its manifest entry")
    recording.add_argument("path", help="the asset file")
    recording.add_argument("--id", required=True)
    recording.add_argument("--kind", required=True, choices=KINDS)
    recording.add_argument("--manifest", help="the manifest path (default: art/asset-manifest.json)")
    recording.add_argument("--bible", help="the art bible path (default: art/art-bible.json)")
    recording.add_argument("--route", help="the generation route")
    recording.add_argument("--provider", help="the provider the route used")
    recording.add_argument("--model", help="the model as the route reported it")
    recording.add_argument("--seed", type=int, help="the seed, when the route has one")
    recording.add_argument("--tier", choices=sorted(TIERS.values()), help="the determinism tier (default: from --route)")
    recording.add_argument("--size", help="the requested size, for example 64x64")
    recording.add_argument("--steps", type=int, help="the sampling steps, when the route has them")
    recording.add_argument("--prompt-file", help="the file holding the exact prompt")
    recording.add_argument("--reference", action="append", help="a reference image path (repeatable)")
    recording.add_argument("--parent", help="the file this asset was edited from")
    recording.add_argument("--force", action="store_true", help="replace an entry with the same id")
    recording.add_argument("--require-alpha", action="store_true", help="fail unless real transparency is present (a native_alpha or chroma_key asset)")
    recording.add_argument("--json", action="store_true", help="print exactly one JSON object")

    checking = subparsers.add_parser("check", help="list stale, missing and changed assets")
    checking.add_argument("--manifest", help="the manifest path (default: art/asset-manifest.json)")
    checking.add_argument("--bible", help="the art bible path (default: art/art-bible.json)")
    checking.add_argument("--json", action="store_true", help="print exactly one JSON object")

    approving = subparsers.add_parser("approve", help="move a recorded asset to approved")
    approving.add_argument("--id", required=True)
    approving.add_argument("--by", help="who approved it")
    approving.add_argument("--manifest", help="the manifest path (default: art/asset-manifest.json)")
    approving.add_argument("--json", action="store_true", help="print exactly one JSON object")

    args = parser.parse_args(argv)
    if not args.command:
        parser.error("one of record, check or approve is required")
    if args.command == "record":
        return _common.run(TOOL, args.json, lambda: record(args))
    if args.command == "check":
        return _common.run(TOOL, args.json, lambda: check(args))
    return _common.run(TOOL, args.json, lambda: approve(args))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
