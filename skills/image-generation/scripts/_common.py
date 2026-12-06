"""Shared helpers for the image-generation skill scripts (S26, S29).

Pillow is the only third-party import. A missing Pillow prints one fixed sentence and exits 2,
never a traceback. Every script prints exactly one JSON object with `--json`, writes an existing
path only with `--force`, and writes nothing outside the paths it was given.
"""

import argparse
import fnmatch
import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile

PILLOW_SENTENCE = "Pillow is required; install it with: python3 -m pip install Pillow"

OK = 0
CHECK_FAILED = 1
USAGE = 2
NOTHING_PUBLISHED = 4

GREY_TOLERANCE = 12
CHECKERBOARD_MIN_SHARE = 0.5


class Failure(Exception):
    """A failure the person reads: one fixed sentence, never a traceback."""

    def __init__(self, sentence, code=USAGE):
        Exception.__init__(self, sentence)
        self.sentence = sentence
        self.code = code


def fail(sentence, code=USAGE):
    raise Failure(sentence, code)


class Parser(argparse.ArgumentParser):
    """argparse, but a usage mistake is one line instead of a usage block plus a traceback."""

    def error(self, message):
        sys.stderr.write("%s: %s\n" % (self.prog, single_line(message)))
        sys.exit(USAGE)


def single_line(text):
    return " ".join(str(text).split())


def _error_payload(tool, sentence, code):
    return {"ok": False, "tool": tool, "error": sentence, "exit": code}


def run(tool, json_mode, handler):
    """Run one script body and print its one JSON object or its human text.

    The handler returns (payload, human_lines, exit_code).
    """
    try:
        payload, human, code = handler()
    except Failure as failure:
        sys.stderr.write(failure.sentence + "\n")
        if json_mode:
            sys.stdout.write(json.dumps(_error_payload(tool, failure.sentence, failure.code), sort_keys=True) + "\n")
        return failure.code
    except BrokenPipeError:
        return USAGE
    except KeyboardInterrupt:
        return USAGE
    except Exception as error:  # a traceback is never the answer (S26)
        sentence = single_line("%s failed: %s: %s" % (tool, type(error).__name__, error))
        sys.stderr.write(sentence + "\n")
        if json_mode:
            sys.stdout.write(json.dumps(_error_payload(tool, sentence, USAGE), sort_keys=True) + "\n")
        return USAGE
    payload["ok"] = code == OK
    payload["tool"] = tool
    if json_mode:
        sys.stdout.write(json.dumps(payload, sort_keys=True) + "\n")
    else:
        sys.stdout.write("\n".join(human) + "\n")
    return code


def pillow():
    """Import Pillow or print the one fixed sentence and exit 2."""
    try:
        from PIL import Image  # noqa: F401  (the import is the check)
    except Exception:
        sys.stderr.write(PILLOW_SENTENCE + "\n")
        sys.exit(USAGE)
    return True


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sha256_file(path):
    if not os.path.isfile(path):
        fail("file not found: %s" % path)
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 16), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_bytes(path, what="file"):
    if not os.path.isfile(path):
        fail("%s not found: %s" % (what, path))
    with open(path, "rb") as handle:
        return handle.read()


def read_text(path, what="file"):
    return read_bytes(path, what).decode("utf-8")


def read_json(path, what="JSON file"):
    text = read_text(path, what)
    try:
        return json.loads(text)
    except ValueError as error:
        fail("%s is not valid JSON: %s" % (what, single_line(error)))


def require_free(paths, force):
    """Refuse before anything is written, so a refused run leaves no half-written set."""
    if force:
        return
    for path in paths:
        if os.path.exists(path):
            fail("refusing to overwrite %s; pass --force" % path, NOTHING_PUBLISHED)


def write_bytes(path, data, force=False):
    """Atomic write that refuses to replace an existing file without --force."""
    if os.path.exists(path) and not force:
        fail("refusing to overwrite %s; pass --force" % path, NOTHING_PUBLISHED)
    directory = os.path.dirname(os.path.abspath(path))
    if not os.path.isdir(directory):
        os.makedirs(directory, exist_ok=True)
    handle, temporary = tempfile.mkstemp(prefix=".write-", dir=directory)
    try:
        with os.fdopen(handle, "wb") as stream:
            stream.write(data)
        if force:
            os.replace(temporary, path)
        else:
            try:
                os.link(temporary, path)
            except FileExistsError:
                fail("refusing to overwrite %s; pass --force" % path, NOTHING_PUBLISHED)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def write_text(path, text, force=False):
    write_bytes(path, text.encode("utf-8"), force)


STAGING_DIRECTORY = "art/staging"
STAGING_ENTRY = "art/staging/"
STAGING_SEGMENTS = (b"art", b"staging")
# The four spellings of one directory rule: the folder itself and everything inside it. A rule
# naming one file or one extension (`art/staging/draft.png`, `art/staging/*.png`) is a different
# rule and says nothing about the folder. The entry appended is the first of them.
STAGING_RULES = (
    STAGING_DIRECTORY.encode("ascii"),
    STAGING_ENTRY.encode("ascii"),
    (STAGING_DIRECTORY + "/*").encode("ascii"),
    (STAGING_DIRECTORY + "/**").encode("ascii"),
)
# git answers for a path, so the probes are draft files: two formats at the root and the same two a
# level deeper, because the skill's own `sheet_tool.py` writes frames into a folder under this one. A
# rule about one extension (`art/staging/*.psd`) ignores every Photoshop draft and leaves a PNG one
# versioned, so two probes of one format — or probes whose names a rule happens to name — prove
# nothing about the folder. The rule holds only when git ignores all four.
STAGING_PROBES = (
    STAGING_DIRECTORY + "/probe.png",
    STAGING_DIRECTORY + "/probe.psd",
    STAGING_DIRECTORY + "/sub/probe.png",
    STAGING_DIRECTORY + "/sub/probe.psd",
)

# A path segment the rule itself chooses the name of, standing for every draft a probe cannot name.
ANY_NAME = object()


def _staging_note(reason):
    sys.stderr.write("%s is not ignored: %s\n" % (STAGING_ENTRY, reason))


def _dot_git_root(directory):
    """The nearest ancestor holding `.git`, which is the root git reports without being run."""
    while True:
        if os.path.exists(os.path.join(directory, ".git")):
            return directory
        parent = os.path.dirname(directory)
        if parent == directory:
            return None
        directory = parent


def repository_root(start=None):
    """The repository root for `start`, and the sentence that explains a decision git could not make.

    The session may stand in the primary checkout or in a worktree of it, so the root comes from
    git and never from the path the script happens to run with. A directory that does not exist
    yet — the project's own `art/` — is walked up first, because git needs a real directory. A
    missing git is not an answer either: the nearest `.git` ancestor still supplies the root so the
    caller can read the entry out of the file by hand, and the note says why git was not asked.
    """
    directory = os.path.abspath(start or os.getcwd())
    while not os.path.isdir(directory) and os.path.dirname(directory) != directory:
        directory = os.path.dirname(directory)
    try:
        result = subprocess.run(
            ["git", "rev-parse", "--show-toplevel"],
            cwd=directory,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            universal_newlines=True,
        )
    except OSError:
        return _dot_git_root(directory), "git is not available"
    root = (result.stdout or "").strip()
    if result.returncode != 0 or not root:
        return None, "not inside a git repository"
    return root, None


def _git_ignores(root):
    """Whether git says every probe under `art/staging` is ignored; None when it cannot answer."""
    for probe in STAGING_PROBES:
        try:
            result = subprocess.run(
                ["git", "check-ignore", "--quiet", probe],
                cwd=root,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except OSError:
            return None
        if result.returncode == 1:
            return False
        if result.returncode != 0:
            return None
    return True


def _trim_trailing_spaces(line):
    """The line without the trailing spaces git drops: a space escaped with `\\` stays part of it."""
    last_space = None
    index = 0
    while index < len(line):
        char = line[index:index + 1]
        if char == b" ":
            if last_space is None:
                last_space = index
        elif char == b"\\":
            index += 1
            if index >= len(line):
                return line
            last_space = None
        else:
            last_space = None
        index += 1
    return line if last_space is None else line[:last_space]


def _ignore_rule(line):
    """One `.gitignore` line as git reads it: the negation flag and the rule it negates.

    The LF terminator and the CR of a CRLF one are not part of the rule, and neither is a trailing
    unescaped space; leading whitespace is, so ` art/staging/` names a directory that does not exist
    here and is no protection. One leading `!` negates the rule and one leading `/` anchors it at the
    repository root, which is where this directory is.
    """
    if line.endswith(b"\r"):
        line = line[:-1]
    rule = _trim_trailing_spaces(line)
    negated = rule.startswith(b"!")
    if negated:
        rule = rule[1:]
    if rule.startswith(b"/"):
        rule = rule[1:]
    return negated, rule


def _rule_pattern(rule):
    """Whether one rule starts at the repository root, and its path segments as git reads them.

    A rule holding a `/` is relative to the root of the `.gitignore` it sits in, and a trailing `/`
    only says it names a directory, so `art/staging/` is the two segments `art`, `staging`.
    """
    body = rule
    while body.endswith(b"/"):
        body = body[:-1]
    return b"/" in body, body.split(b"/")


def _segments_match(pattern, path):
    """Whether one rule's segments match a path's segments, `**` crossing separators.

    A path segment may be ANY_NAME, which stands for every name a rule can name and no probe can
    spell: that is how the question "can this rule reach a path here?" is asked without inventing a
    file name some rule happens to name.
    """
    if not pattern:
        return not path
    if pattern[0] == b"**":
        for index in range(len(path) + 1):
            if _segments_match(pattern[1:], path[index:]):
                return True
        return False
    if not path:
        return False
    candidate = path[0]
    if candidate is not ANY_NAME and not fnmatch.fnmatchcase(candidate, pattern[0]):
        return False
    return _segments_match(pattern[1:], path[1:])


def _pattern_names(anchored, segments, path):
    """Whether one rule matches a path the way git reads it: a rule holding a `/` starts at the root,
    and one bare name matches at any depth."""
    if anchored:
        return _segments_match(segments, path)
    if not segments:
        return False
    return any(name is ANY_NAME or fnmatch.fnmatchcase(name, segments[0]) for name in path)


def _names_staging(rule):
    """Whether one rule names `art/staging` itself.

    That is one of its four spellings, or a glob that matches the path `art/staging` itself
    (`art/stag*/`). A rule naming one file or one extension matches neither, and says nothing about
    the folder.
    """
    if rule in STAGING_RULES:
        return True
    anchored, segments = _rule_pattern(rule)
    return _pattern_names(anchored, segments, STAGING_SEGMENTS)


def _names_draft(rule):
    """Whether one rule can name a path strictly inside `art/staging`.

    `art/staging/**`, `art/staging/*.png`, `art/staging/sub/x.png` and `**/hero.png` all do;
    `art/staging` and `art/staging/` name the folder and stop there. A bare name holding no `/` is not
    a path in this folder: git reads it as that name at any depth, and it can never re-include a file
    under an excluded directory.
    """
    anchored, segments = _rule_pattern(rule)
    if not anchored or not segments:
        return False
    for tail in range(1, len(segments) + 2):
        if _segments_match(segments, STAGING_SEGMENTS + (ANY_NAME,) * tail):
            return True
    return False


def _staging_rule(line):
    """What one `.gitignore` line says about `art/staging`: True ignores it, False keeps it, None
    says nothing about it."""
    negated, rule = _ignore_rule(line)
    if not _names_staging(rule):
        return None
    return not negated


def _carries_staging_entry(data):
    """Whether the last rule naming `art/staging` in the file ignores it, read as bytes.

    A `.gitignore` is read top to bottom and the last matching rule wins, so `art/staging/`
    followed by `!art/staging/` cancels the entry and protects nothing. All four spellings name
    the same directory; a rule naming something inside it stays a different rule, and a `!`
    exception for one draft is the person's own decision about that file.
    """
    ignored = False
    for line in data.split(b"\n"):
        rule = _staging_rule(line)
        if rule is not None:
            ignored = rule
    return ignored


def _carries_staging_exception(data):
    """Whether the file excepts a path strictly inside `art/staging`, read as bytes.

    A person who wrote `!art/staging/hero.png` decided that file stays versioned, and appending the
    directory rule would re-ignore it. A negation of the folder itself (`!art/staging/`) is not such
    an exception: it cancels the directory rule and so proves nothing is protected.
    """
    for line in data.split(b"\n"):
        negated, rule = _ignore_rule(line)
        if negated and _names_draft(rule):
            return True
    return False


def ensure_staging(start=None):
    """Make `art/staging/` exist and be ignored, in the repository git reports for `start`.

    Every command that establishes or writes into `art/` calls this, so the drafts stay local in
    the primary checkout and in a worktree of it alike. One decision comes first and is silent: a
    `!` line that names a path strictly inside `art/staging` is a person's exception, so nothing is
    written and nothing is said, because appending the directory rule would re-ignore their file.
    Then the decision is git's own — `git check-ignore` says whether all four probe drafts are
    really ignored, two formats at the root and the same two a level deeper, so neither an entry a
    later `!` negation cancels, a rule naming one file, nor a rule naming one extension is mistaken
    for protection. The file is read and appended as bytes, so no encoding can abort the command and
    every existing byte survives untouched. Without git the text check decides by the same rules: the
    last rule naming `art/staging` wins, and the note says git was not asked. Nothing here may abort
    the caller's own work, so a missing git, a directory outside a repository or a `.gitignore` that
    cannot be read or written prints one short line and returns None.
    """
    root, note = repository_root(start)
    if root is None:
        _staging_note(note)
        return None
    staging = os.path.join(root, STAGING_DIRECTORY)
    try:
        os.makedirs(staging, exist_ok=True)
    except OSError as error:
        _staging_note("cannot create %s: %s" % (staging, single_line(error.strerror or error)))
        return None
    ignore = os.path.join(root, ".gitignore")
    data = b""
    if os.path.exists(ignore):
        try:
            with open(ignore, "rb") as handle:
                data = handle.read()
        except OSError as error:
            _staging_note("cannot read %s: %s" % (ignore, single_line(error.strerror or error)))
            return None
    if _carries_staging_exception(data):
        return None
    ignored = _git_ignores(root)
    if ignored is None:
        # The one sentence both halves print when git cannot answer: it states what happened, so it
        # reads true whether the file's own rule protects the directory or not.
        sys.stderr.write(
            "%s was checked without git: %s, so the entry was read from .gitignore.\n"
            % (STAGING_ENTRY, note or "git could not answer")
        )
        if _carries_staging_entry(data):
            return ignore
    elif ignored:
        return ignore
    addition = STAGING_ENTRY.encode("ascii") + b"\n"
    if data and not data.endswith(b"\n"):
        addition = b"\n" + addition
    try:
        with open(ignore, "ab") as handle:
            handle.write(addition)
    except OSError as error:
        _staging_note("cannot write %s: %s" % (ignore, single_line(error.strerror or error)))
        return None
    return ignore


def json_text(value):
    return json.dumps(value, indent=2, sort_keys=True) + "\n"


def save_image(image, path, force=False):
    """Encode a PNG in memory and write it once, so a refusal leaves no file behind."""
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    data = buffer.getvalue()
    write_bytes(path, data, force)
    return sha256_bytes(data)


def open_image(path, what="image"):
    if not os.path.isfile(path):
        fail("%s not found: %s" % (what, path))
    from PIL import Image

    try:
        image = Image.open(path)
        image.load()
    except Exception as error:
        fail("cannot read %s %s: %s" % (what, path, single_line(error)))
    return image


def has_alpha(image):
    return "A" in image.getbands() or "transparency" in image.info


def analyse(image):
    """Measure one image. Transparency is a measurement, never a promise (S24)."""
    rgba = image.convert("RGBA")
    width, height = rgba.size
    data = rgba.tobytes()
    transparent = 0
    partial = 0
    opaque = 0
    colors = set()
    left, top, right, bottom = width, height, -1, -1
    edge = {"left": False, "right": False, "top": False, "bottom": False}
    for y in range(height):
        base = y * width * 4
        for x in range(width):
            index = base + x * 4
            alpha = data[index + 3]
            if alpha == 0:
                transparent += 1
                continue
            if alpha == 255:
                opaque += 1
            else:
                partial += 1
            colors.add(data[index:index + 3])
            if x < left:
                left = x
            if y < top:
                top = y
            if x > right:
                right = x
            if y > bottom:
                bottom = y
            if x == 0:
                edge["left"] = True
            if x == width - 1:
                edge["right"] = True
            if y == 0:
                edge["top"] = True
            if y == height - 1:
                edge["bottom"] = True
    visible = opaque + partial
    total = width * height
    if visible:
        bounds = {
            "left": left,
            "top": top,
            "right": right,
            "bottom": bottom,
            "width": right - left + 1,
            "height": bottom - top + 1,
        }
    else:
        bounds = None
    return {
        "width": width,
        "height": height,
        "mode": image.mode,
        "has_alpha": has_alpha(image),
        "transparent": transparent,
        "partial": partial,
        "opaque": opaque,
        "visible": visible,
        "fringe_share": round(partial / float(visible), 6) if visible else 0.0,
        "colors": len(colors),
        "occupancy": round(visible / float(total), 6) if total else 0.0,
        "bbox": bounds,
        "edge": edge,
    }


def _grey_level(key):
    return key[0] if abs(key[0] - key[1]) <= GREY_TOLERANCE and abs(key[1] - key[2]) <= GREY_TOLERANCE else None


def detect_checkerboard(image):
    """Find a baked checkerboard: two alternating grey fills covering the image at full alpha.

    A model that "draws transparency" paints the alpha checkerboard into the pixels. The pattern is
    recognisable: two neutral greys take most of the image and alternate on a square grid.
    """
    rgba = image.convert("RGBA")
    width, height = rgba.size
    data = rgba.tobytes()
    totals = {}
    for index in range(0, len(data), 4):
        key = data[index:index + 3]
        totals[key] = totals.get(key, 0) + 1
    ranked = sorted(totals.items(), key=lambda item: (-item[1], item[0]))[:2]
    if len(ranked) < 2:
        return None
    share = (ranked[0][1] + ranked[1][1]) / float(width * height)
    if share < CHECKERBOARD_MIN_SHARE:
        return None
    first, second = ranked[0][0], ranked[1][0]
    level_a = _grey_level(first)
    level_b = _grey_level(second)
    if level_a is None or level_b is None:
        return None
    if abs(level_a - level_b) < 8:
        return None
    for size in (2, 4, 8, 16, 32, 64):
        if width % size or height % size:
            continue
        blocks_x = width // size
        blocks_y = height // size
        if blocks_x < 4 or blocks_y < 4:
            continue
        labels = {}
        uniform = 0
        for block_y in range(blocks_y):
            for block_x in range(blocks_x):
                count_a = 0
                count_b = 0
                for y in range(block_y * size, block_y * size + size):
                    base = y * width * 4
                    for x in range(block_x * size, block_x * size + size):
                        index = base + x * 4
                        key = data[index:index + 3]
                        if key == first:
                            count_a += 1
                        elif key == second:
                            count_b += 1
                majority = count_a if count_a >= count_b else count_b
                labels[(block_x, block_y)] = "a" if count_a >= count_b else "b"
                if majority >= size * size * 0.9:
                    uniform += 1
        if uniform < len(labels) * 0.9:
            continue
        pairs = 0
        alternating = 0
        for (block_x, block_y), label in labels.items():
            for neighbour in ((block_x + 1, block_y), (block_x, block_y + 1)):
                if neighbour in labels:
                    pairs += 1
                    if labels[neighbour] != label:
                        alternating += 1
        if pairs and alternating / float(pairs) >= 0.9:
            return {
                "block": size,
                "colours": ["#%02X%02X%02X" % tuple(first), "#%02X%02X%02X" % tuple(second)],
                "share": round(share, 6),
            }
    return None


def transparency_problems(facts):
    """The two ways a file claims transparency and has none."""
    if not facts["has_alpha"]:
        return ["no alpha channel; a painted checkerboard or a missing key-out is not transparency"]
    if facts["transparent"] == 0:
        return [
            "alpha channel is fully opaque; a painted checkerboard or a missing key-out is not transparency"
        ]
    return []


def hex_rgb(text, what="colour"):
    value = text.strip()
    if value.startswith("#"):
        value = value[1:]
    if len(value) != 6:
        fail("%s must be a six digit hex colour: %s" % (what, text))
    try:
        return (int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16))
    except ValueError:
        fail("%s must be a six digit hex colour: %s" % (what, text))


def rgb_hex(triple):
    return "#%02X%02X%02X" % (triple[0], triple[1], triple[2])


def mean_absolute_difference(first, second):
    """Mean absolute per-channel difference of two same-size images, on a 0-1 scale."""
    left = first.convert("RGBA")
    right = second.convert("RGBA")
    if left.size != right.size:
        fail("images must be the same size: %dx%d and %dx%d" % (left.size[0], left.size[1], right.size[0], right.size[1]))
    data_left = left.tobytes()
    data_right = right.tobytes()
    if not data_left:
        return 0.0
    total = 0
    for index in range(len(data_left)):
        total += abs(data_left[index] - data_right[index])
    return total / float(len(data_left)) / 255.0
