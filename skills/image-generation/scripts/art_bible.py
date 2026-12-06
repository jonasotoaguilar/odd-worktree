#!/usr/bin/env python3
"""art_bible.py — the one project design file every asset is generated from (S28, S29, S38).

`init` copies the shipped template into the project, `validate` checks it against
`assets/art-bible.schema.json` with the schema subset implemented here (no dependency may be added),
`prompt` composes the labelled prompt from the bible and prints its sha256, and `bump` raises the
version and appends a revision so the manifest can tell which assets were made under which bible.

The asset-bearing lists are `characters`, `environments` and `subjects`; the game sections
`architecture` and `animation` are optional, and a document must carry at least one of the three
lists, which `validate` enforces with one clear error.

The prompt is composed in one fixed block order — USE CASE, ASSET, VIEW, STYLE LOCK, SUBJECT,
LOCKS, DELTA, EXCLUDE — and the style lock and the exclude list are copied verbatim from
`locks`, so they are byte-identical across every asset of the project. Same bible, same asset,
same delta: same bytes.
"""

import argparse
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import _common  # noqa: E402

TOOL = "art_bible"
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ASSETS_DIR = os.path.normpath(os.path.join(SCRIPT_DIR, "..", "assets"))
SCHEMA_PATH = os.path.join(ASSETS_DIR, "art-bible.schema.json")
TEMPLATE_PATH = os.path.join(ASSETS_DIR, "art-bible.template.json")
DEFAULT_BIBLE = os.path.join("art", "art-bible.json")
ASSET_SECTIONS = ("characters", "environments", "subjects")
HEX = re.compile(r"^#[0-9a-fA-F]{6}$")

TYPE_CHECKS = {
    "object": lambda value: isinstance(value, dict),
    "array": lambda value: isinstance(value, list),
    "string": lambda value: isinstance(value, str),
    "integer": lambda value: isinstance(value, int) and not isinstance(value, bool),
    "number": lambda value: isinstance(value, (int, float)) and not isinstance(value, bool),
    "boolean": lambda value: isinstance(value, bool),
    "null": lambda value: value is None,
}


def join_path(path, name):
    return name if not path else "%s/%s" % (path, name)


def validate_node(value, schema, path, errors):
    """The JSON Schema subset the shipped schemas use: type, enum, pattern, bounds, required keys,
    additionalProperties, items, uniqueItems. No dependency, no silent acceptance."""
    types = schema.get("type")
    if types is not None:
        allowed = types if isinstance(types, list) else [types]
        known = [name for name in allowed if name in TYPE_CHECKS]
        if known and not any(TYPE_CHECKS[name](value) for name in known):
            errors.append("%s: expected %s" % (path or "bible", " or ".join(allowed)))
            return
    if "enum" in schema:
        choices = schema["enum"]
        matches = any(
            choice == value and (not isinstance(choice, bool) or isinstance(value, bool)) for choice in choices
        )
        if not matches:
            errors.append(
                "%s: %s is not one of %s"
                % (path or "bible", json.dumps(value), ", ".join(json.dumps(choice) for choice in choices))
            )
    if isinstance(value, str):
        if "pattern" in schema and not re.match(schema["pattern"], value):
            errors.append("%s: %s does not match %s" % (path or "bible", json.dumps(value), schema["pattern"]))
        if "minLength" in schema and len(value) < schema["minLength"]:
            errors.append("%s: shorter than %d characters" % (path or "bible", schema["minLength"]))
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            errors.append("%s: %s is under the minimum %s" % (path or "bible", value, schema["minimum"]))
        if "maximum" in schema and value > schema["maximum"]:
            errors.append("%s: %s is over the maximum %s" % (path or "bible", value, schema["maximum"]))
    if isinstance(value, dict):
        for name in schema.get("required", []):
            if name not in value:
                errors.append("%s: missing required key %s" % (path or "bible", json.dumps(name)))
        properties = schema.get("properties", {})
        additional = schema.get("additionalProperties", True)
        for name in sorted(value):
            if name in properties:
                validate_node(value[name], properties[name], join_path(path, name), errors)
            elif additional is False:
                errors.append("%s: unexpected key %s" % (path or "bible", json.dumps(name)))
            elif isinstance(additional, dict):
                validate_node(value[name], additional, join_path(path, name), errors)
    if isinstance(value, list):
        if "items" in schema:
            for index, item in enumerate(value):
                validate_node(item, schema["items"], "%s/%d" % (path, index), errors)
        if schema.get("uniqueItems"):
            seen = []
            for item in value:
                if item in seen:
                    errors.append("%s: duplicate item %s" % (path or "bible", json.dumps(item)))
                else:
                    seen.append(item)
        if "minItems" in schema and len(value) < schema["minItems"]:
            errors.append("%s: needs at least %d items" % (path or "bible", schema["minItems"]))


def resolve_reference(reference, bible_path):
    project_root = os.path.dirname(os.path.dirname(os.path.abspath(bible_path)))
    candidates = [
        os.path.join(project_root, reference),
        os.path.join(os.path.dirname(os.path.abspath(bible_path)), reference),
    ]
    for candidate in candidates:
        if os.path.exists(candidate):
            return candidate
    return None


def check_bible(bible, bible_path, strict):
    errors = []
    warnings = []
    schema = _common.read_json(SCHEMA_PATH, "art bible schema")
    validate_node(bible, schema, "", errors)
    if isinstance(bible, dict):
        if not any(isinstance(bible.get(section), list) and bible[section] for section in ASSET_SECTIONS):
            errors.append(
                "bible: needs at least one asset-bearing list: characters, environments or subjects"
            )
        identifiers = []
        for section in ASSET_SECTIONS:
            entries = bible.get(section)
            if not isinstance(entries, list):
                continue
            for entry in entries:
                if not isinstance(entry, dict) or "id" not in entry:
                    continue
                identifier = entry.get("id")
                if identifier in identifiers:
                    errors.append("%s: duplicate id %s" % (section, json.dumps(identifier)))
                else:
                    identifiers.append(identifier)
        for section in ("characters", "subjects"):
            entries = bible.get(section)
            if not isinstance(entries, list):
                continue
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                reference = entry.get("hero_ref")
                if isinstance(reference, str) and resolve_reference(reference, bible_path) is None:
                    message = "%s/%s/hero_ref: %s does not exist" % (section, entry.get("id"), reference)
                    if strict:
                        errors.append(message)
                    else:
                        warnings.append(message)
    return errors, warnings


def assets_of(bible):
    found = []
    for entry in bible.get("characters") or []:
        if isinstance(entry, dict) and "id" in entry:
            found.append((entry["id"], "character", entry))
    for entry in bible.get("environments") or []:
        if isinstance(entry, dict) and "id" in entry:
            found.append((entry["id"], "environment", entry))
    for entry in bible.get("subjects") or []:
        if isinstance(entry, dict) and "id" in entry:
            found.append((entry["id"], entry.get("kind") or "subject", entry))
    return found


def subject_line(entry):
    """A subject's SUBJECT line: the brief, then only the fields it really carries."""
    parts = [entry["brief"]]
    if entry.get("identity_recap"):
        parts.append(entry["identity_recap"])
    if entry.get("shape"):
        parts.append("shape: %s" % entry["shape"])
    if entry.get("materials"):
        parts.append("materials: %s" % ", ".join(entry["materials"]))
    return "; ".join(parts)


def compose_prompt(bible, asset_id, delta):
    found = None
    for identifier, kind, entry in assets_of(bible):
        if identifier == asset_id:
            found = (kind, entry)
            break
    if found is None:
        known = ", ".join(identifier for identifier, _kind, _entry in assets_of(bible)) or "none"
        _common.fail("unknown asset id %s; known ids: %s" % (asset_id, known))
    kind, entry = found
    concept = bible["concept"]
    technical = bible["technical"]
    animation = bible.get("animation")
    locks = bible["locks"]

    use_case = [
        "USE CASE",
        concept["pitch"],
        "genre: %s" % concept["genre"],
        "tone: %s" % concept["tone"],
        "pillars: %s" % "; ".join(concept["pillars"]),
        "avoid: %s" % "; ".join(concept["avoid"]),
    ]
    asset = ["ASSET", "%s (%s)" % (asset_id, kind)]
    if kind == "character":
        views = ", ".join(entry["required_views"])
        subject = [
            "SUBJECT",
            "%s. role: %s; silhouette: %s; proportions: %s; signature details: %s; palette: %s"
            % (
                entry["identity_recap"],
                entry["role"],
                entry["silhouette"],
                entry["proportions"],
                ", ".join(entry["signature_details"]),
                ", ".join(entry["palette"]),
            ),
        ]
    elif kind == "environment":
        views = "single view"
        subject = [
            "SUBJECT",
            "%s. palette: %s; lighting: %s; tile size: %d; layers: %s"
            % (
                entry["mood"],
                ", ".join(entry["palette"]),
                entry["lighting"],
                entry["tile_size"],
                ", ".join(entry["layers"]),
            ),
        ]
    else:
        views = ", ".join(entry["required_views"]) if entry.get("required_views") else "single view"
        subject = ["SUBJECT", subject_line(entry)]
    view = ["VIEW", views]
    style_lock = ["STYLE LOCK", locks["style_lock"]]
    locks_parts = [
        "canvas %s" % technical["canvas"],
        "background %s (key %s)" % (technical["background"], technical["key_colour"]),
    ]
    if animation is not None:
        locks_parts.extend(
            [
                "fps %d" % animation["fps"],
                "directions %d" % animation["directions"],
                "anchor %s" % animation["anchor"],
                "loop policy %s" % animation["loop_policy"],
            ]
        )
    locks_parts.append("naming %s" % technical["naming"])
    locks_block = ["LOCKS", "; ".join(locks_parts)]
    delta_block = ["DELTA", delta or "(none)"]
    exclude = ["EXCLUDE", locks["exclude"]]
    blocks = [use_case, asset, view, style_lock, subject, locks_block, delta_block, exclude]
    return "\n\n".join("\n".join(block) for block in blocks)


def bible_path_of(args):
    return args.bible or DEFAULT_BIBLE


def do_init(args):
    project = args.project or "."
    destination = os.path.join(project, DEFAULT_BIBLE)
    existed = os.path.exists(destination)
    template = _common.read_bytes(TEMPLATE_PATH, "art bible template")
    _common.write_bytes(destination, template, args.force)
    _common.ensure_staging(project)
    payload = {
        "command": "init",
        "bible": destination,
        "template": TEMPLATE_PATH,
        "replaced": existed,
    }
    human = ["%s %s" % ("replaced" if existed else "created", destination), "next: art_bible.py validate"]
    return payload, human, _common.OK


def do_validate(args):
    path = bible_path_of(args)
    bible = _common.read_json(path, "art bible")
    errors, warnings = check_bible(bible, path, args.strict)
    identifiers = [identifier for identifier, _kind, _entry in assets_of(bible)] if isinstance(bible, dict) else []
    payload = {
        "command": "validate",
        "bible": path,
        "version": bible.get("version") if isinstance(bible, dict) else None,
        "assets": identifiers,
        "errors": errors,
        "warnings": warnings,
    }
    human = ["%s: %d errors, %d warnings" % (path, len(errors), len(warnings))]
    human.extend("error: " + error for error in errors)
    human.extend("warning: " + warning for warning in warnings)
    return payload, human, _common.OK if not errors else _common.CHECK_FAILED


def do_prompt(args):
    path = bible_path_of(args)
    bible = _common.read_json(path, "art bible")
    prompt = compose_prompt(bible, args.asset, args.delta)
    payload = {
        "command": "prompt",
        "bible": path,
        "asset": args.asset,
        "delta": args.delta,
        "prompt": prompt,
        "prompt_sha256": _common.sha256_bytes(prompt.encode("utf-8")),
    }
    human = [prompt, "", "prompt_sha256: %s" % payload["prompt_sha256"]]
    return payload, human, _common.OK


def do_bump(args):
    path = bible_path_of(args)
    bible = _common.read_json(path, "art bible")
    version = bible.get("version")
    if not isinstance(version, int) or isinstance(version, bool):
        _common.fail("%s has no integer version to bump" % path)
    revision = {"version": version + 1, "note": args.note}
    bible["version"] = revision["version"]
    revisions = bible.get("revisions")
    if not isinstance(revisions, list):
        revisions = []
        bible["revisions"] = revisions
    revisions.append(revision)
    _common.write_text(path, json.dumps(bible, indent=2) + "\n", True)
    _common.ensure_staging(os.path.dirname(os.path.abspath(path)))
    payload = {
        "command": "bump",
        "bible": path,
        "version": revision["version"],
        "revision": revision,
    }
    human = ["%s is now version %d: %s" % (path, revision["version"], args.note)]
    return payload, human, _common.OK


def main(argv):
    parser = _common.Parser(prog="art_bible.py", description="The project art bible: init, validate, prompt, bump.")
    subparsers = parser.add_subparsers(dest="command")

    initialising = subparsers.add_parser("init", help="copy the shipped template into the project")
    initialising.add_argument("--project", help="the project root (default: the current directory)")
    initialising.add_argument("--force", action="store_true", help="replace an existing art bible")
    initialising.add_argument("--json", action="store_true", help="print exactly one JSON object")

    validating = subparsers.add_parser("validate", help="check the bible against the schema and its references")
    validating.add_argument("--bible", help="the art bible path (default: art/art-bible.json)")
    validating.add_argument("--strict", action="store_true", help="treat a missing hero_ref as an error")
    validating.add_argument("--json", action="store_true", help="print exactly one JSON object")

    prompting = subparsers.add_parser("prompt", help="compose the labelled prompt for one asset")
    prompting.add_argument("--asset", required=True, help="the character, environment or subject id")
    prompting.add_argument("--bible", help="the art bible path (default: art/art-bible.json)")
    prompting.add_argument("--delta", help="the one clause this call changes")
    prompting.add_argument("--json", action="store_true", help="print exactly one JSON object")

    bumping = subparsers.add_parser("bump", help="raise the version and append a revision")
    bumping.add_argument("--note", required=True, help="what changed and why")
    bumping.add_argument("--bible", help="the art bible path (default: art/art-bible.json)")
    bumping.add_argument("--json", action="store_true", help="print exactly one JSON object")

    args = parser.parse_args(argv)
    if not args.command:
        parser.error("one of init, validate, prompt or bump is required")
    if args.command == "init":
        return _common.run(TOOL, args.json, lambda: do_init(args))
    if args.command == "validate":
        return _common.run(TOOL, args.json, lambda: do_validate(args))
    if args.command == "prompt":
        return _common.run(TOOL, args.json, lambda: do_prompt(args))
    return _common.run(TOOL, args.json, lambda: do_bump(args))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
