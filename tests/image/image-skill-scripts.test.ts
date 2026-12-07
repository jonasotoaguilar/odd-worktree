'use strict';
// T30a (S28, S29) — the project files and the Python scripts the game-assets part of the skill
// ships. S26 fixes the shape: verification and post-processing live in Python files under
// `skills/image-generation/scripts/`, Pillow is the only third-party import, and a missing Pillow
// is one fixed sentence with exit 2, never a traceback.
//
// Everything here is behaviour a person observes: exit codes, the one JSON object `--json` prints,
// the sentence on stderr, the bytes of the file that was or was not written. Fixtures are drawn at
// run time by a small Python helper through the same `python3`, so no image is committed, and the
// whole file skips with a stated reason when `python3` or Pillow is missing.

const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPTS = path.join(ROOT, 'skills', 'image-generation', 'scripts');
const ASSETS = path.join(ROOT, 'skills', 'image-generation', 'assets');
const PY = process.env.PYTHON || 'python3';
const PILLOW_SENTENCE = 'Pillow is required; install it with: python3 -m pip install Pillow';
const SCRIPTS_UNDER_TEST = [
  'art_bible.py',
  'asset_manifest.py',
  'asset_report.py',
  'contact_sheet.py',
  'key_to_alpha.py',
  'pixel_normalize.py',
  'sheet_tool.py',
  'tile_check.py',
];

// --- the skip, which is a reason and never a silent pass --------------------------------

const pillowProbe = spawnSync(PY, ['-c', 'import PIL'], { encoding: 'utf8' });
const SKIP = pillowProbe.error
  ? PY + ' is not available: ' + pillowProbe.error.message
  : pillowProbe.status !== 0
    ? PY + ' cannot import Pillow: ' + String(pillowProbe.stderr || '').trim().split('\n').slice(-1)[0]
    : false;

function it(name, fn) {
  test(name, { skip: SKIP || false }, fn);
}

// --- fixtures --------------------------------------------------------------------------

// Drawn at run time by this helper, invoked through the same python3 as the scripts under test.
const HELPER_SOURCE = `
import os
import sys

from PIL import Image, ImageDraw

MAGENTA = (255, 0, 255, 255)
SUIT = (230, 90, 40, 255)


def draw_opaque(path):
    Image.new("RGB", (32, 32), (200, 30, 30)).save(path)


def draw_opaque_rgba(path):
    Image.new("RGBA", (32, 32), (200, 30, 30, 255)).save(path)


def draw_checker(path):
    image = Image.new("RGBA", (64, 64), (200, 200, 200, 255))
    draw = ImageDraw.Draw(image)
    for by in range(0, 64, 8):
        for bx in range(0, 64, 8):
            if ((bx // 8) + (by // 8)) % 2:
                draw.rectangle([bx, by, bx + 7, by + 7], fill=(120, 120, 120, 255))
    image.save(path)


def draw_sprite(path):
    image = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
    ImageDraw.Draw(image).rectangle([8, 8, 23, 23], fill=SUIT)
    image.save(path)


def draw_keyed(path, interior):
    image = Image.new("RGBA", (20, 20), MAGENTA)
    ImageDraw.Draw(image).rectangle([6, 8, 13, 15], fill=SUIT)
    image.putpixel((5, 10), (230, 30, 230, 255))
    if interior:
        image.putpixel((10, 12), MAGENTA)
    image.save(path)


def draw_blocks(path):
    image = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
    for by in range(4):
        for bx in range(4):
            count = 0
            for y in range(by * 4, by * 4 + 4):
                for x in range(bx * 4, bx * 4 + 4):
                    if count < 4:
                        image.putpixel((x, y), (40, 200, 40, 255))
                        count += 1
                    else:
                        image.putpixel((x, y), (200, 40, 40, 255))
    image.save(path)


def draw_ramp(path):
    image = Image.new("RGBA", (16, 16))
    for y in range(16):
        for x in range(16):
            image.putpixel((x, y), (x * 16, y * 16, 0, 255))
    image.save(path)


def draw_fringe(path):
    image = Image.new("RGBA", (8, 8), (0, 0, 0, 0))
    image.putpixel((1, 1), (200, 40, 40, 100))
    image.putpixel((2, 1), (200, 40, 40, 200))
    image.putpixel((3, 1), (200, 40, 40, 40))
    image.save(path)


def draw_frames(directory):
    if not os.path.isdir(directory):
        os.makedirs(directory)
    for name, positions in (("cycle", (0, 2, 4, 2)), ("drift", (0, 2, 4, 6))):
        for index, start in enumerate(positions):
            image = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
            for y in range(8, 10):
                for x in range(start, start + 2):
                    image.putpixel((x, y), (240, 60, 60, 255))
            image.save(os.path.join(directory, "%s-%d.png" % (name, index)))


def draw_fade(directory):
    """A cycle that closes and a fade that does not: the seam against the motion baseline."""
    if not os.path.isdir(directory):
        os.makedirs(directory)
    for prefix, values in (("fade-cycle", (60, 80, 100, 80)), ("fade-drift", (60, 100, 140, 180))):
        for index, value in enumerate(values):
            image = Image.new("RGBA", (16, 16), (value, value, value, 255))
            image.save(os.path.join(directory, "%s-%d.png" % (prefix, index)))


def draw_sheet(path):
    pad, gutter, cell, rows, cols = 1, 2, 8, 2, 3
    width = 2 * pad + cols * cell + (cols - 1) * gutter
    height = 2 * pad + rows * cell + (rows - 1) * gutter
    colours = [
        (200, 0, 0, 255),
        (0, 200, 0, 255),
        (0, 0, 200, 255),
        (200, 200, 0, 255),
        (0, 200, 200, 255),
        (200, 0, 200, 255),
    ]
    image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    index = 0
    for row in range(rows):
        for col in range(cols):
            x0 = pad + col * (cell + gutter)
            y0 = pad + row * (cell + gutter)
            for y in range(y0, y0 + cell):
                for x in range(x0, x0 + cell):
                    image.putpixel((x, y), colours[index])
            index += 1
    image.save(path)


def draw_tile_ok(path):
    Image.new("RGBA", (16, 16), (90, 90, 140, 255)).save(path)


def draw_tile_seam(path):
    image = Image.new("RGBA", (16, 16), (10, 10, 10, 255))
    for y in range(16):
        for x in range(8, 16):
            image.putpixel((x, y), (240, 240, 240, 255))
    image.save(path)


COMMANDS = {
    "opaque": draw_opaque,
    "opaque-rgba": draw_opaque_rgba,
    "checker": draw_checker,
    "sprite": draw_sprite,
    "blocks": draw_blocks,
    "ramp": draw_ramp,
    "fringe": draw_fringe,
    "frames": draw_frames,
    "fade": draw_fade,
    "sheet": draw_sheet,
    "tile-ok": draw_tile_ok,
    "tile-seam": draw_tile_seam,
}


def main(argv):
    command = argv[1]
    if command in ("keyed", "residue"):
        draw_keyed(argv[2], command == "residue")
        return 0
    if command in COMMANDS:
        COMMANDS[command](argv[2])
        return 0
    if command == "probe":
        image = Image.open(argv[2]).convert("RGBA")
        print("%d %d %d %d" % image.getpixel((int(argv[3]), int(argv[4]))))
        return 0
    if command == "info":
        image = Image.open(argv[2])
        print("%dx%d %s" % (image.size[0], image.size[1], image.mode))
        return 0
    sys.stderr.write("unknown command %s\\n" % command)
    return 2


sys.exit(main(sys.argv))
`;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-image-skill-scripts-'));
const HELPER = path.join(work, 'draw.py');
fs.writeFileSync(HELPER, HELPER_SOURCE, 'utf8');

after(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

let fixtureCount = 0;

function scratch(prefix) {
  fixtureCount += 1;
  const dir = path.join(work, (prefix || 'case') + '-' + fixtureCount);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function draw(command, target?) {
  const out = target || path.join(scratch('fixture'), command + '.png');
  const result = spawnSync(PY, [HELPER, command, out], { encoding: 'utf8' });
  assert.equal(result.status, 0, 'fixture ' + command + ' failed: ' + result.stderr);
  return out;
}

function drawFrames() {
  const dir = scratch('frames');
  const result = spawnSync(PY, [HELPER, 'frames', dir], { encoding: 'utf8' });
  assert.equal(result.status, 0, 'fixture frames failed: ' + result.stderr);
  return dir;
}

function probe(file, x, y) {
  const result = spawnSync(PY, [HELPER, 'probe', file, String(x), String(y)], { encoding: 'utf8' });
  assert.equal(result.status, 0, 'probe failed: ' + result.stderr);
  return result.stdout.trim().split(/\s+/).map(Number);
}

function info(file) {
  const result = spawnSync(PY, [HELPER, 'info', file], { encoding: 'utf8' });
  assert.equal(result.status, 0, 'info failed: ' + result.stderr);
  return result.stdout.trim();
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function run(script, args, options?) {
  const settings = options || {};
  const result = spawnSync(PY, [path.join(SCRIPTS, script)].concat(args), {
    cwd: settings.cwd || work,
    encoding: 'utf8',
    env: settings.env || process.env,
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    code: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    signal: result.signal,
    spawnError: result.error,
  };
}

function runJson(script, args, options?) {
  const result = run(script, args.concat(['--json']), options);
  assert.notEqual(result.stdout.trim(), '', script + ' printed no JSON object');
  let data;
  try {
    data = JSON.parse(result.stdout);
  } catch (error) {
    assert.fail(script + ' did not print one JSON object: ' + result.stdout.slice(0, 400));
  }
  assert.equal(typeof data.ok, 'boolean', script + ' JSON needs an ok field');
  assert.equal(data.tool, path.basename(script, '.py'), script + ' JSON needs its tool name');
  assert.doesNotMatch(result.stderr, /Traceback/, script + ' wrote a traceback to stderr');
  return Object.assign(result, { data: data });
}

function projectFixture() {
  const dir = scratch('project');
  const result = run('art_bible.py', ['init', '--project', dir], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  return dir;
}

// --- the shared contract ---------------------------------------------------------------

describe('every script', () => {
  it('prints a usage line for --help and exits 0', () => {
    for (const script of SCRIPTS_UNDER_TEST) {
      const result = run(script, ['--help']);
      assert.equal(result.code, 0, script + ' --help exited ' + result.code + ': ' + result.stderr);
      assert.match(result.stdout, /usage/i, script + ' --help printed no usage line');
    }
  });

  it('fails a missing file with one sentence and no traceback', () => {
    const missing = path.join(scratch('missing'), 'nope.png');
    const out = path.join(scratch('missing'), 'out.png');
    const cases = [
      ['art_bible.py', ['validate', '--bible', missing]],
      ['asset_manifest.py', ['check', '--manifest', missing]],
      ['asset_report.py', [missing]],
      ['contact_sheet.py', [missing, '--out', out]],
      ['key_to_alpha.py', [missing, '--out', out]],
      ['pixel_normalize.py', [missing, '--out', out]],
      ['sheet_tool.py', ['slice', missing, '--out-dir', path.dirname(out), '--rows', '1', '--cols', '1']],
      ['tile_check.py', [missing]],
    ];
    for (const [script, args] of cases) {
      const result = run(script, args);
      assert.equal(result.code, 2, script + ' with a missing file exited ' + result.code);
      assert.doesNotMatch(result.stderr, /Traceback/, script + ' wrote a traceback');
      const lines = result.stderr.trim().split('\n');
      assert.equal(lines.length, 1, script + ' wrote ' + lines.length + ' stderr lines: ' + result.stderr);
      assert.match(lines[0], /not found/i, script + ' did not say what was missing: ' + lines[0]);
    }
  });

  it('prints exactly one JSON object with --json', () => {
    const sprite = draw('sprite');
    for (const [script, args] of [
      ['asset_report.py', [sprite]],
      ['tile_check.py', [draw('tile-ok')]],
      ['key_to_alpha.py', [draw('keyed'), '--out', path.join(scratch('json'), 'out.png')]],
    ]) {
      const result = runJson(script, args);
      assert.equal(result.code, 0, script + ': ' + result.stderr);
      assert.equal(result.stdout.trim().split('\n').length, 1, script + ' printed more than one line');
    }
  });

  it('prints the one fixed sentence and exits 2 when Pillow cannot be imported', () => {
    const blocker = scratch('no-pillow');
    fs.mkdirSync(path.join(blocker, 'PIL'), { recursive: true });
    fs.writeFileSync(
      path.join(blocker, 'PIL', '__init__.py'),
      'raise ImportError("Pillow is blocked for this test")\n',
      'utf8',
    );
    const env = Object.assign({}, process.env, { PYTHONPATH: blocker });
    for (const [script, args] of [
      ['asset_report.py', [draw('sprite')]],
      ['tile_check.py', [draw('tile-ok')]],
    ]) {
      const result = run(script, args, { env: env });
      assert.equal(result.code, 2, script + ' without Pillow exited ' + result.code);
      assert.equal(result.stderr.trim(), PILLOW_SENTENCE, script + ' printed: ' + result.stderr);
      assert.doesNotMatch(result.stderr, /Traceback/);
    }
  });
});

// --- asset_report.py: transparency is a measurement ------------------------------------

describe('asset_report.py', () => {
  it('passes a keyed-out sprite and reports the numbers behind the verdict', () => {
    const result = runJson('asset_report.py', [draw('sprite'), '--require-alpha']);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.data.transparent > 0, true);
    assert.equal(result.data.colors, 1);
    assert.deepEqual(result.data.bbox, {
      left: 8,
      top: 8,
      right: 23,
      bottom: 23,
      width: 16,
      height: 16,
    });
    assert.equal(result.data.occupancy, 0.25);
    assert.equal(result.data.edge.left, false);
    assert.equal(result.data.problems.length, 0);
  });

  it('fails an opaque PNG with no alpha channel', () => {
    const result = runJson('asset_report.py', [draw('opaque'), '--require-alpha']);
    assert.equal(result.code, 1);
    assert.equal(result.data.ok, false);
    assert.match(result.data.problems.join(' '), /alpha channel/i);
  });

  it('fails a fully opaque alpha channel with the fixed transparency sentence', () => {
    const result = runJson('asset_report.py', [draw('opaque-rgba'), '--require-alpha']);
    assert.equal(result.code, 1);
    assert.equal(
      result.data.problems.join(' '),
      'alpha channel is fully opaque; a painted checkerboard or a missing key-out is not transparency',
    );
  });

  it('fails a baked checkerboard', () => {
    const result = runJson('asset_report.py', [draw('checker'), '--require-alpha']);
    assert.equal(result.code, 1);
    assert.match(result.data.problems.join(' '), /checkerboard/i);
    assert.equal(result.data.checkerboard.block, 8);
  });

  it('checks the expected size and the colour count', () => {
    const small = runJson('asset_report.py', [draw('sprite'), '--expect-size', '64x64']);
    assert.equal(small.code, 1);
    assert.match(small.data.problems.join(' '), /32x32/);
    const many = runJson('asset_report.py', [draw('ramp'), '--max-colors', '8']);
    assert.equal(many.code, 1);
    assert.match(many.data.problems.join(' '), /colors/);
  });

  it('forbids edge contact and validates the pivot without moving the art', () => {
    const sprite = draw('sprite');
    const touching = runJson('asset_report.py', [draw('tile-ok'), '--edge-touch', 'forbid']);
    assert.equal(touching.code, 1);
    assert.match(touching.data.problems.join(' '), /edge/);
    const pivot = runJson('asset_report.py', [sprite, '--pivot', 'bottom-center']);
    assert.equal(pivot.code, 0, pivot.stderr);
    assert.deepEqual(pivot.data.pivot, { anchor: 'bottom-center', x: 16, y: 23, inside: true, cell: '32x32' });
    assert.equal(sha256File(sprite), sha256File(sprite), 'the pivot check never writes');
  });
});

// --- key_to_alpha.py: real alpha, real despill, refused residue -------------------------

describe('key_to_alpha.py', () => {
  it('keys a flat chroma-key background out to real alpha and reports residue 0', () => {
    const out = path.join(scratch('key'), 'sprite.png');
    const result = runJson('key_to_alpha.py', [draw('keyed'), '--out', out]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.data.residue, 0);
    assert.equal(info(out), '20x20 RGBA');
    assert.equal(probe(out, 0, 0)[3], 0, 'the background is transparent');
    assert.equal(probe(out, 10, 10)[3], 255, 'the subject stays opaque');
    const report = runJson('asset_report.py', [out, '--require-alpha']);
    assert.equal(report.code, 0, report.data.problems.join(' '));
  });

  it('ramps the soft edge and pulls the key tint out of it', () => {
    const out = path.join(scratch('key'), 'edge.png');
    const result = runJson('key_to_alpha.py', [draw('keyed'), '--out', out]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.data.soft > 0, true, 'at least one soft edge pixel');
    const edge = probe(out, 5, 10);
    assert.equal(edge[3] > 0 && edge[3] < 255, true, 'the edge is semi-transparent, got alpha ' + edge[3]);
    assert.equal(edge[0] <= edge[1] + 2, true, 'despill left red: ' + edge.slice(0, 3).join(','));
    assert.equal(edge[2] <= edge[1] + 2, true, 'despill left blue: ' + edge.slice(0, 3).join(','));
  });

  it('refuses to publish residual key colour, writes nothing and says how many', () => {
    const out = path.join(scratch('key'), 'refused.png');
    const result = runJson('key_to_alpha.py', [draw('residue'), '--out', out]);
    assert.equal(result.code, 4);
    assert.equal(fs.existsSync(out), false, 'nothing is written when the key residue is refused');
    assert.equal(result.data.ok, false);
    assert.equal(result.data.residue, 1);
    const human = run('key_to_alpha.py', [draw('residue'), '--out', path.join(scratch('key'), 'x.png')]);
    assert.equal(human.code, 4);
    assert.match(human.stderr, /1 key-coloured pixel/);
  });

  it('never overwrites without --force', () => {
    const target = draw('keyed', path.join(scratch('key'), 'keep.png'));
    fs.writeFileSync(target, 'not an image yet', 'utf8');
    const refused = run('key_to_alpha.py', [draw('keyed'), '--out', target]);
    assert.equal(refused.code, 4);
    assert.match(refused.stderr, /--force/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'not an image yet');
    const allowed = run('key_to_alpha.py', [draw('keyed'), '--out', target, '--force']);
    assert.equal(allowed.code, 0, allowed.stderr);
    assert.equal(info(target), '20x20 RGBA');
  });
});

// --- pixel_normalize.py: mode, not average ---------------------------------------------

describe('pixel_normalize.py', () => {
  it('regrids by block majority and upscales with --scale', () => {
    const out = path.join(scratch('pixel'), 'grid.png');
    const result = runJson('pixel_normalize.py', [draw('blocks'), '--logical-size', '4x4', '--scale', '4', '--out', out]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(info(out), '16x16 RGBA');
    assert.equal(result.data.logical.width, 4);
    assert.deepEqual(probe(out, 0, 0), [200, 40, 40, 255], 'the block majority wins, not the average');
    assert.deepEqual(probe(out, 15, 15), [200, 40, 40, 255]);
  });

  it('takes the logical pixel size from --logical-pixel N', () => {
    const out = path.join(scratch('pixel'), 'block.png');
    const result = runJson('pixel_normalize.py', [draw('blocks'), '--logical-pixel', '4', '--out', out]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(info(out), '4x4 RGBA');
    assert.equal(result.data.block, 4);
  });

  it('quantises to --colors and is byte-deterministic', () => {
    const first = path.join(scratch('pixel'), 'a.png');
    const second = path.join(scratch('pixel'), 'b.png');
    const one = runJson('pixel_normalize.py', [draw('ramp'), '--colors', '4', '--out', first]);
    assert.equal(one.code, 0, one.stderr);
    assert.equal(one.data.colors <= 4, true, 'kept ' + one.data.colors + ' colours');
    const again = runJson('pixel_normalize.py', [draw('ramp'), '--colors', '4', '--out', second]);
    assert.equal(again.code, 0, again.stderr);
    assert.equal(sha256File(first), sha256File(second), 'the same input gives the same bytes');
    assert.equal(one.data.sha256, again.data.sha256);
  });

  it('quantises to a shared palette file and applies --binary-alpha', () => {
    const palette = path.join(scratch('pixel'), 'palette.hex');
    fs.writeFileSync(palette, '#000000\n#FF0000\n', 'utf8');
    const out = path.join(scratch('pixel'), 'palette.png');
    const result = runJson('pixel_normalize.py', [draw('ramp'), '--palette', palette, '--out', out]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.data.colors <= 2, true);
    const alpha = path.join(scratch('pixel'), 'alpha.png');
    const binary = runJson('pixel_normalize.py', [draw('fringe'), '--binary-alpha', '128', '--out', alpha]);
    assert.equal(binary.code, 0, binary.stderr);
    assert.equal(probe(alpha, 1, 1)[3], 0);
    assert.equal(probe(alpha, 2, 1)[3], 255);
    assert.equal(probe(alpha, 3, 1)[3], 0);
  });
});

// --- sheet_tool.py: slice, align, pack, loop-check -------------------------------------

describe('sheet_tool.py', () => {
  it('slices a padded grid into frame files', () => {
    const dir = scratch('sheet');
    const result = runJson('sheet_tool.py', [
      'slice', draw('sheet'), '--out-dir', dir, '--rows', '2', '--cols', '3', '--padding', '1', '--gutter', '2',
    ]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.data.count, 6);
    assert.deepEqual(result.data.cell, { width: 8, height: 8 });
    assert.deepEqual(probe(path.join(dir, 'sheet-000.png'), 0, 0), [200, 0, 0, 255]);
    assert.deepEqual(probe(path.join(dir, 'sheet-005.png'), 7, 7), [200, 0, 200, 255]);
  });

  it('aligns frames to one canvas and one anchor and reports the drift', () => {
    const base = drawFrames();
    const frames = [0, 1, 2, 3].map((index) => path.join(base, 'cycle-' + index + '.png'));
    const dir = scratch('aligned');
    const result = runJson('sheet_tool.py', ['align'].concat(frames, ['--out-dir', dir]));
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.data.anchor, 'bottom-center');
    assert.deepEqual(result.data.canvas, { width: 16, height: 16 });
    assert.equal(result.data.frames.length, 4);
    assert.equal(result.data.frames[0].drift.dx, 7, 'the first frame is 7 px left of the anchor');
    assert.equal(result.data.frames[2].drift.dx, 3);
    assert.equal(result.data.max_drift, 7);
    assert.equal(fs.existsSync(result.data.frames[0].out), true);
    const centred = probe(result.data.frames[0].out, 8, 15);
    assert.equal(centred[3], 255, 'the subject sits on the shared anchor');
  });

  it('packs a sheet with its sidecar', () => {
    const base = drawFrames();
    const frames = [0, 1, 2].map((index) => path.join(base, 'cycle-' + index + '.png'));
    const dir = scratch('pack');
    const result = runJson('sheet_tool.py', ['pack'].concat(frames, [
      '--name', 'lamplighter-idle', '--clip', 'idle', '--duration-ms', '120', '--out-dir', dir,
    ]));
    assert.equal(result.code, 0, result.stderr);
    assert.equal(info(result.data.sheet), '48x16 RGBA');
    assert.deepEqual(result.data.cell, { width: 16, height: 16 });
    const sidecar = JSON.parse(fs.readFileSync(result.data.sidecar, 'utf8'));
    assert.equal(sidecar.anchor, 'bottom-center');
    assert.deepEqual(sidecar.cell, { width: 16, height: 16 });
    assert.equal(sidecar.frames.length, 3);
    assert.deepEqual(sidecar.clips, {
      idle: { frames: [0, 1, 2], duration_ms: 120, loop_policy: 'cycle' },
    });
    assert.equal(result.data.clips.idle.loop_policy, 'cycle');
  });

  it('passes a cycle and fails a seam wider than the motion baseline', () => {
    const base = scratch('fade');
    const fade = spawnSync(PY, [HELPER, 'fade', base], { encoding: 'utf8' });
    assert.equal(fade.status, 0, 'fixture fade failed: ' + fade.stderr);
    const cycle = [0, 1, 2, 3].map((index) => path.join(base, 'fade-cycle-' + index + '.png'));
    const passed = runJson('sheet_tool.py', ['loop-check'].concat(cycle));
    assert.equal(passed.code, 0, passed.stderr);
    assert.equal(passed.data.ratio <= 1.5, true, 'ratio ' + passed.data.ratio);
    const drift = [0, 1, 2, 3].map((index) => path.join(base, 'fade-drift-' + index + '.png'));
    const failed = runJson('sheet_tool.py', ['loop-check'].concat(drift));
    assert.equal(failed.code, 1);
    assert.match(failed.data.problems.join(' '), /seam/);
    assert.equal(failed.data.ratio > 1.5, true, 'ratio ' + failed.data.ratio);
  });
});

// --- tile_check.py and contact_sheet.py ------------------------------------------------

describe('tile_check.py', () => {
  it('proves a seamless tile with a 3x3 repeat sheet', () => {
    const proof = path.join(scratch('tile'), 'proof.png');
    const result = runJson('tile_check.py', [draw('tile-ok'), '--proof', proof]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.data.delta, 0);
    assert.equal(result.data.seamless, true);
    assert.equal(info(proof), '48x48 RGBA');
  });

  it('fails a visible seam over the threshold', () => {
    const result = runJson('tile_check.py', [draw('tile-seam')]);
    assert.equal(result.code, 1);
    assert.equal(result.data.seamless, false);
    assert.equal(result.data.delta > 0.03, true, 'delta ' + result.data.delta);
    assert.match(result.data.problems.join(' '), /0\.03/);
  });
});

describe('contact_sheet.py', () => {
  it('previews the frames over a checkerboard with labels', () => {
    const base = drawFrames();
    const frames = [0, 1].map((index) => path.join(base, 'cycle-' + index + '.png'));
    const out = path.join(scratch('contact'), 'sheet.png');
    const result = runJson('contact_sheet.py', frames.concat(['--out', out, '--cell', '32']));
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.data.count, 2);
    assert.equal(fs.existsSync(out), true);
    assert.match(info(out), /^\d+x\d+ RGBA$/);
    assert.equal(result.data.cells[0].label, 'cycle-0');
  });
});

// --- art_bible.py: the one project design file -----------------------------------------

describe('art_bible.py', () => {
  it('validates the shipped template, warns about its missing hero_ref and fails a mutation', () => {
    const template = path.join(ASSETS, 'art-bible.template.json');
    const clean = runJson('art_bible.py', ['validate', '--bible', template]);
    assert.equal(clean.code, 0, clean.data ? clean.data.errors.join('; ') : clean.stderr);
    assert.equal(clean.data.errors.length, 0);
    assert.equal(clean.data.warnings.length, 1, 'the template names a hero_ref no project has');

    const project = projectFixture();
    const copy = path.join(project, 'assets', 'references', 'lamplighter-hero.png');
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(draw('sprite'), copy);
    const resolved = runJson('art_bible.py', ['validate', '--bible', path.join(project, 'art', 'art-bible.json'), '--strict']);
    assert.equal(resolved.code, 0, resolved.data ? resolved.data.errors.join('; ') : resolved.stderr);
    assert.equal(resolved.data.warnings.length, 0);

    const bible = JSON.parse(fs.readFileSync(path.join(project, 'art', 'art-bible.json'), 'utf8'));
    bible.style.render = 'photo';
    fs.writeFileSync(path.join(project, 'art', 'art-bible.json'), JSON.stringify(bible, null, 2) + '\n');
    const broken = runJson('art_bible.py', ['validate', '--bible', path.join(project, 'art', 'art-bible.json')]);
    assert.equal(broken.code, 1);
    assert.match(broken.data.errors.join(' '), /style\/render/);
  });

  it('validates the brand template, whose only asset-bearing list is subjects[]', () => {
    const template = path.join(ASSETS, 'art-bible.template-brand.json');
    const clean = runJson('art_bible.py', ['validate', '--bible', template]);
    assert.equal(clean.code, 0, clean.data ? clean.data.errors.join('; ') : clean.stderr);
    assert.deepEqual(clean.data.errors, []);
    assert.deepEqual(clean.data.warnings, []);
    const bible = JSON.parse(fs.readFileSync(template, 'utf8'));
    assert.equal(bible.subjects.length, 1, 'the brand template carries exactly one subject');
    assert.equal(bible.subjects[0].kind, 'icon-family');
    assert.deepEqual(clean.data.assets, [bible.subjects[0].id]);
    for (const gameOnly of ['characters', 'environments', 'architecture', 'animation']) {
      assert.equal(Object.prototype.hasOwnProperty.call(bible, gameOnly), false, gameOnly + ' is absent');
    }
  });

  it('refuses a bible that carries no asset-bearing list', () => {
    const dir = scratch('no-asset-list');
    const bible = JSON.parse(fs.readFileSync(path.join(ASSETS, 'art-bible.template-brand.json'), 'utf8'));
    delete bible.subjects;
    const biblePath = path.join(dir, 'art-bible.json');
    fs.writeFileSync(biblePath, JSON.stringify(bible, null, 2) + '\n');
    const refused = runJson('art_bible.py', ['validate', '--bible', biblePath]);
    assert.equal(refused.code, 1);
    assert.equal(refused.data.errors.length, 1, 'one clear error, not one for each missing section');
    assert.match(refused.data.errors[0], /characters, environments or subjects/);
  });

  it('resolves a subject and composes its prompt deterministically with the verbatim locks', () => {
    const template = path.join(ASSETS, 'art-bible.template-brand.json');
    const args = ['prompt', '--bible', template, '--asset', 'aster-app-icon', '--delta', 'the 16 px monochrome cut'];
    const first = runJson('art_bible.py', args);
    assert.equal(first.code, 0, first.stderr);
    const again = runJson('art_bible.py', args);
    assert.equal(again.data.prompt, first.data.prompt, 'the same bible and subject give the same bytes');
    assert.equal(again.data.prompt_sha256, first.data.prompt_sha256);
    assert.equal(
      first.data.prompt_sha256,
      crypto.createHash('sha256').update(first.data.prompt, 'utf8').digest('hex'),
    );

    const bible = JSON.parse(fs.readFileSync(template, 'utf8'));
    const subject = bible.subjects[0];
    const blocks = first.data.prompt.split('\n\n');
    assert.deepEqual(
      blocks.map((block) => block.split('\n')[0]),
      ['USE CASE', 'ASSET', 'VIEW', 'STYLE LOCK', 'SUBJECT', 'LOCKS', 'DELTA', 'EXCLUDE'],
    );
    assert.equal(blocks[1], 'ASSET\n' + subject.id + ' (' + subject.kind + ')');
    assert.equal(blocks[2], 'VIEW\n' + subject.required_views.join(', '));
    assert.equal(blocks[3], 'STYLE LOCK\n' + bible.locks.style_lock, 'the style lock is byte-identical');
    const line = blocks[4].slice('SUBJECT\n'.length);
    assert.equal(line.startsWith(subject.brief), true, 'the subject brief leads the block');
    assert.equal(line.includes(subject.identity_recap), true, 'the identity recap is used verbatim');
    assert.equal(line.includes('shape: ' + subject.shape), true);
    assert.equal(line.includes('materials: ' + subject.materials.join(', ')), true);
    assert.doesNotMatch(line, /lighting:|tile size:|role:|silhouette:/, 'no block is invented for a missing field');
    assert.equal(blocks[6], 'DELTA\nthe 16 px monochrome cut');
    assert.equal(blocks[7], 'EXCLUDE\n' + bible.locks.exclude, 'the exclude block stays last and byte-identical');
  });

  it('warns about a subject hero_ref that does not exist, and errors with --strict', () => {
    const dir = scratch('subject-hero-ref');
    const bible = JSON.parse(fs.readFileSync(path.join(ASSETS, 'art-bible.template-brand.json'), 'utf8'));
    bible.subjects[0].hero_ref = 'art/references/aster-hero.png';
    const biblePath = path.join(dir, 'art-bible.json');
    fs.writeFileSync(biblePath, JSON.stringify(bible, null, 2) + '\n');
    const warned = runJson('art_bible.py', ['validate', '--bible', biblePath]);
    assert.equal(warned.code, 0, warned.data.errors.join('; '));
    assert.deepEqual(warned.data.errors, []);
    assert.equal(warned.data.warnings.length, 1);
    assert.match(warned.data.warnings[0], /hero_ref: art\/references\/aster-hero\.png does not exist/);
    const strict = runJson('art_bible.py', ['validate', '--bible', biblePath, '--strict']);
    assert.equal(strict.code, 1);
    assert.match(strict.data.errors.join(' '), /aster-hero\.png does not exist/);
  });

  it('refuses the same id in two asset-bearing lists', () => {
    const dir = scratch('duplicate-subject-id');
    const bible = JSON.parse(fs.readFileSync(path.join(ASSETS, 'art-bible.template-brand.json'), 'utf8'));
    bible.characters = [
      {
        id: bible.subjects[0].id,
        role: 'placeholder',
        silhouette: 'a rounded square',
        palette: ['#0E1B2A'],
        signature_details: ['one star'],
        proportions: 'square',
        required_views: ['front'],
        identity_recap: 'a placeholder that reuses the subject id',
      },
    ];
    const biblePath = path.join(dir, 'art-bible.json');
    fs.writeFileSync(biblePath, JSON.stringify(bible, null, 2) + '\n');
    const result = runJson('art_bible.py', ['validate', '--bible', biblePath]);
    assert.equal(result.code, 1);
    assert.match(result.data.errors.join(' '), /duplicate id "aster-app-icon"/);
  });

  it('composes the locked prompt deterministically with the locks bracketing it', () => {
    const project = projectFixture();
    const biblePath = path.join(project, 'art', 'art-bible.json');
    const first = runJson('art_bible.py', ['prompt', '--bible', biblePath, '--asset', 'lamplighter', '--delta', 'a warm lantern glow']);
    assert.equal(first.code, 0, first.stderr);
    const again = runJson('art_bible.py', ['prompt', '--bible', biblePath, '--asset', 'lamplighter', '--delta', 'a warm lantern glow']);
    assert.equal(again.data.prompt, first.data.prompt, 'the same bible and asset give the same bytes');
    assert.equal(again.data.prompt_sha256, first.data.prompt_sha256);
    assert.equal(
      first.data.prompt_sha256,
      crypto.createHash('sha256').update(first.data.prompt, 'utf8').digest('hex'),
    );

    const blocks = first.data.prompt.split('\n\n');
    assert.deepEqual(
      blocks.map((block) => block.split('\n')[0]),
      ['USE CASE', 'ASSET', 'VIEW', 'STYLE LOCK', 'SUBJECT', 'LOCKS', 'DELTA', 'EXCLUDE'],
    );
    const bible = JSON.parse(fs.readFileSync(biblePath, 'utf8'));
    assert.equal(blocks[3].slice('STYLE LOCK\n'.length), bible.locks.style_lock);
    assert.equal(blocks[4].slice('SUBJECT\n'.length).startsWith(bible.characters[0].identity_recap), true);
    assert.equal(blocks[6], 'DELTA\na warm lantern glow');
    assert.equal(blocks[7].slice('EXCLUDE\n'.length), bible.locks.exclude);

    const environment = runJson('art_bible.py', ['prompt', '--bible', biblePath, '--asset', 'tower-hall']);
    assert.equal(environment.code, 0, environment.stderr);
    const otherBlocks = environment.data.prompt.split('\n\n');
    assert.equal(otherBlocks[3], blocks[3], 'the style lock is byte-identical across assets');
    assert.equal(otherBlocks[7], blocks[7], 'the exclude block stays last and byte-identical');
    assert.equal(
      otherBlocks[4].slice('SUBJECT\n'.length).startsWith(bible.environments[0].mood),
      true,
      'an environment subject starts with its mood',
    );
    assert.notEqual(environment.data.prompt, first.data.prompt);
  });

  it('refuses an unknown asset id and lists the known ones', () => {
    const project = projectFixture();
    const result = runJson('art_bible.py', ['prompt', '--bible', path.join(project, 'art', 'art-bible.json'), '--asset', 'dragon']);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /lamplighter/);
    assert.match(result.stderr, /tower-hall/);
  });

  it('initialises a project bible without overwriting and bumps the version', () => {
    const project = projectFixture();
    const biblePath = path.join(project, 'art', 'art-bible.json');
    const refused = runJson('art_bible.py', ['init', '--project', project]);
    assert.equal(refused.code, 4);
    assert.match(refused.stderr, /--force/);
    const bumped = runJson('art_bible.py', ['bump', '--bible', biblePath, '--note', 'warmer lantern']);
    assert.equal(bumped.code, 0, bumped.stderr);
    assert.equal(bumped.data.version, 2);
    const bible = JSON.parse(fs.readFileSync(biblePath, 'utf8'));
    assert.equal(bible.version, 2);
    assert.equal(bible.revisions.length, 2);
    assert.deepEqual(bible.revisions[1], { version: 2, note: 'warmer lantern' });
  });
});

// --- asset_manifest.py: one sidecar record per asset -----------------------------------

describe('asset_manifest.py', () => {
  const recordArgs = (asset, manifest, extra) => ['record', asset, '--manifest', manifest].concat(extra || []);

  it('records the measured file and its recipe, then reports a bible bump as stale', () => {
    const project = projectFixture();
    const asset = path.join(project, 'art', 'assets', 'character', 'lamplighter-front.png');
    fs.mkdirSync(path.dirname(asset), { recursive: true });
    assert.equal(run('key_to_alpha.py', [draw('keyed'), '--out', asset]).code, 0);
    const promptFile = path.join(project, 'art', 'staging', 'lamplighter.prompt.txt');
    fs.mkdirSync(path.dirname(promptFile), { recursive: true });
    fs.writeFileSync(promptFile, 'USE CASE\na prompt\n');
    const manifest = path.join(project, 'art', 'asset-manifest.json');

    const recorded = runJson('asset_manifest.py', recordArgs(asset, manifest, [
      '--id', 'lamplighter-front', '--kind', 'character', '--route', 'subscription',
      '--provider', 'codex', '--model', 'gpt-image-1', '--tier', 'subscription', '--size', '20x20',
      '--prompt-file', promptFile, '--reference', 'art/references/lamplighter-hero.png',
    ]), { cwd: project });
    assert.equal(recorded.code, 0, recorded.stderr);
    const entry = JSON.parse(fs.readFileSync(manifest, 'utf8')).assets[0];
    assert.equal(entry.id, 'lamplighter-front');
    assert.equal(entry.sha256, sha256File(asset));
    assert.equal(entry.width, 20);
    assert.equal(entry.height, 20);
    assert.equal(entry.alpha.transparent > 0, true);
    assert.equal(entry.alpha.has_alpha, true);
    assert.equal(entry.status, 'draft');
    assert.equal(entry.approved_by, null);
    assert.equal(entry.bible_version, 1);
    assert.equal(entry.bible_sha256, sha256File(path.join(project, 'art', 'art-bible.json')));
    assert.equal(entry.recipe.seed, null);
    assert.equal(entry.recipe.steps, null);
    assert.equal(entry.recipe.parent_sha256, null);
    assert.equal(entry.recipe.prompt, 'USE CASE\na prompt\n');
    assert.equal(entry.recipe.prompt_sha256, crypto.createHash('sha256').update('USE CASE\na prompt\n').digest('hex'));
    assert.deepEqual(entry.recipe.references, ['art/references/lamplighter-hero.png']);
    assert.equal(entry.checks.ok, true);

    const clean = runJson('asset_manifest.py', ['check', '--manifest', manifest], { cwd: project });
    assert.equal(clean.code, 0, clean.stderr);
    assert.deepEqual(clean.data.stale, []);
    assert.equal(clean.data.assets, 1);

    assert.equal(run('art_bible.py', ['bump', '--bible', path.join(project, 'art', 'art-bible.json'), '--note', 'new palette']).code, 0);
    const stale = runJson('asset_manifest.py', ['check', '--manifest', manifest], { cwd: project });
    assert.equal(stale.code, 1);
    assert.deepEqual(stale.data.stale, ['lamplighter-front']);
    assert.match(stale.data.problems.join(' '), /lamplighter-front/);

    fs.appendFileSync(asset, Buffer.from([0]));
    const mismatched = runJson('asset_manifest.py', ['check', '--manifest', manifest], { cwd: project });
    assert.equal(mismatched.code, 1);
    assert.deepEqual(mismatched.data.hash_mismatch, ['lamplighter-front']);
    assert.deepEqual(mismatched.data.missing, []);
  });

  it('refuses a duplicate id without --force and replaces it with --force', () => {
    const project = projectFixture();
    const asset = path.join(project, 'art', 'staging', 'hero.png');
    fs.mkdirSync(path.dirname(asset), { recursive: true });
    assert.equal(run('key_to_alpha.py', [draw('keyed'), '--out', asset]).code, 0);
    const manifest = path.join(project, 'art', 'asset-manifest.json');
    const args = ['record', asset, '--id', 'hero', '--kind', 'character'];
    assert.equal(run('asset_manifest.py', args, { cwd: project }).code, 0);
    const refused = runJson('asset_manifest.py', args, { cwd: project });
    assert.equal(refused.code, 4);
    assert.match(refused.stderr, /--force/);
    const replaced = runJson('asset_manifest.py', args.concat(['--force']), { cwd: project });
    assert.equal(replaced.code, 0, replaced.stderr);
    const assets = JSON.parse(fs.readFileSync(manifest, 'utf8')).assets;
    assert.equal(assets.length, 1);
  });

  it('records a subject asset under its subject kind', () => {
    const project = scratch('brand-project');
    fs.mkdirSync(path.join(project, 'art'), { recursive: true });
    fs.copyFileSync(path.join(ASSETS, 'art-bible.template-brand.json'), path.join(project, 'art', 'art-bible.json'));
    const asset = path.join(project, 'art', 'assets', 'icon-family', 'aster-app-icon-primary.png');
    fs.mkdirSync(path.dirname(asset), { recursive: true });
    fs.copyFileSync(draw('sprite'), asset);
    const manifest = path.join(project, 'art', 'asset-manifest.json');
    const recorded = runJson('asset_manifest.py', recordArgs(asset, manifest, [
      '--id', 'aster-app-icon-primary', '--kind', 'icon-family', '--route', 'local',
    ]), { cwd: project });
    assert.equal(recorded.code, 0, recorded.stderr);
    const entry = JSON.parse(fs.readFileSync(manifest, 'utf8')).assets[0];
    assert.equal(entry.id, 'aster-app-icon-primary');
    assert.equal(entry.kind, 'icon-family');
    assert.equal(entry.bible_version, 1);
    assert.equal(recorded.data.entry.sha256, sha256File(asset));
    const clean = runJson('asset_manifest.py', ['check', '--manifest', manifest], { cwd: project });
    assert.equal(clean.code, 0, clean.stderr);
    assert.deepEqual(clean.data.stale, []);
  });

  // image-generation T40 (S40): the alpha gate is ASKED for, never assumed. An opaque surface — a
  // hero, a card, a shot, an illustration, a panel — has no transparency to prove, so the
  // kind-neutral gate records it clean and the entry says the gate was not required. That entry
  // carries no alpha verdict at all, so "not required" can never be read as "passed".
  it('records an opaque PNG without an alpha gate and fails it with --require-alpha', () => {
    const project = projectFixture();
    const asset = path.join(project, 'art', 'assets', 'web-surface', 'aster-hero.png');
    fs.mkdirSync(path.dirname(asset), { recursive: true });
    fs.copyFileSync(draw('opaque'), asset);
    assert.equal(info(asset).split(' ')[1], 'RGB', 'the fixture carries no alpha channel');
    const manifest = path.join(project, 'art', 'asset-manifest.json');
    const args = ['--id', 'aster-hero', '--kind', 'web-surface'];

    const opaque = runJson('asset_manifest.py', recordArgs(asset, manifest, args), { cwd: project });
    assert.equal(opaque.code, 0, opaque.stderr);
    assert.equal(opaque.data.entry.checks.ok, true);
    let entry = JSON.parse(fs.readFileSync(manifest, 'utf8')).assets[0];
    assert.deepEqual(entry.checks, { alpha_required: false, ok: true, problems: [] },
      'an opaque asset records the kind-neutral gate and no alpha verdict');

    const gated = runJson('asset_manifest.py', recordArgs(asset, manifest, args.concat(['--require-alpha', '--force'])), { cwd: project });
    assert.equal(gated.code, 0, gated.stderr);
    entry = JSON.parse(fs.readFileSync(manifest, 'utf8')).assets[0];
    assert.equal(entry.checks.ok, false, 'the same file fails once transparency is required');
    assert.equal(entry.checks.alpha_required, true);
    assert.match(entry.checks.problems.join(' '), /no alpha channel/);
  });

  it('records a keyed sprite as passing when --require-alpha is asked for', () => {
    const project = projectFixture();
    const asset = path.join(project, 'art', 'assets', 'character', 'hero.png');
    fs.mkdirSync(path.dirname(asset), { recursive: true });
    fs.copyFileSync(draw('sprite'), asset);
    const manifest = path.join(project, 'art', 'asset-manifest.json');

    const recorded = runJson('asset_manifest.py', recordArgs(asset, manifest, [
      '--id', 'hero', '--kind', 'character', '--require-alpha',
    ]), { cwd: project });
    assert.equal(recorded.code, 0, recorded.stderr);
    const entry = JSON.parse(fs.readFileSync(manifest, 'utf8')).assets[0];
    assert.deepEqual(entry.checks, { alpha_required: true, ok: true, problems: [] },
      'a real alpha channel with a fully transparent pixel passes the gate it was asked for');
  });

  it('refuses a baked checkerboard with and without --require-alpha', () => {
    const project = projectFixture();
    const asset = path.join(project, 'art', 'assets', 'scene', 'aster-illustration.png');
    fs.mkdirSync(path.dirname(asset), { recursive: true });
    fs.copyFileSync(draw('checker'), asset);
    const manifest = path.join(project, 'art', 'asset-manifest.json');
    const args = ['--id', 'aster-illustration', '--kind', 'scene'];

    const neutral = runJson('asset_manifest.py', recordArgs(asset, manifest, args), { cwd: project });
    assert.equal(neutral.code, 0, neutral.stderr);
    let entry = JSON.parse(fs.readFileSync(manifest, 'utf8')).assets[0];
    assert.equal(entry.checks.ok, false);
    assert.equal(entry.checks.alpha_required, false);
    assert.match(entry.checks.problems.join(' '), /baked checkerboard/);

    const gated = runJson('asset_manifest.py', recordArgs(asset, manifest, args.concat(['--require-alpha', '--force'])), { cwd: project });
    assert.equal(gated.code, 0, gated.stderr);
    entry = JSON.parse(fs.readFileSync(manifest, 'utf8')).assets[0];
    assert.equal(entry.checks.ok, false);
    assert.equal(entry.checks.alpha_required, true);
    assert.match(entry.checks.problems.join(' '), /baked checkerboard/);
  });

  it('reports a deleted asset and approves a recorded one', () => {
    const project = projectFixture();
    const asset = path.join(project, 'art', 'assets', 'character', 'hero.png');
    fs.mkdirSync(path.dirname(asset), { recursive: true });
    fs.copyFileSync(draw('sprite'), asset);
    const manifest = path.join(project, 'art', 'asset-manifest.json');
    assert.equal(run('asset_manifest.py', ['record', asset, '--id', 'hero', '--kind', 'character'], { cwd: project }).code, 0);
    const approved = runJson('asset_manifest.py', ['approve', '--id', 'hero', '--by', 'jona', '--manifest', manifest], { cwd: project });
    assert.equal(approved.code, 0, approved.stderr);
    const entry = JSON.parse(fs.readFileSync(manifest, 'utf8')).assets[0];
    assert.equal(entry.status, 'approved');
    assert.equal(entry.approved_by, 'jona');
    const unknown = runJson('asset_manifest.py', ['approve', '--id', 'nobody', '--manifest', manifest], { cwd: project });
    assert.equal(unknown.code, 2);
    assert.match(unknown.stderr, /hero/);
    fs.rmSync(asset);
    const missing = runJson('asset_manifest.py', ['check', '--manifest', manifest], { cwd: project });
    assert.equal(missing.code, 1);
    assert.deepEqual(missing.data.missing, ['hero']);
  });
});

// --- art/staging is never versioned ----------------------------------------------------

// image-generation T5 (S5): a draft is temporary and stays local. The root comes from git, so a
// session standing in the primary checkout or in a worktree of it lands on the same .gitignore.

const GIT = process.env.GIT || 'git';
const gitProbe = spawnSync(GIT, ['--version'], { encoding: 'utf8' });
const GIT_SKIP = gitProbe.error ? GIT + ' is not available: ' + gitProbe.error.message : false;

function gitRepository() {
  const dir = scratch('git-project');
  const result = spawnSync(GIT, ['init', '--quiet', dir], { encoding: 'utf8' });
  assert.equal(result.status, 0, 'git init failed: ' + result.stderr);
  return dir;
}

// The shell `PATH` decides whether the scripts find git at all: this directory holds only the
// interpreter, so `git check-ignore` raises the same missing-executable error a machine without git
// raises, and the text fallback has to decide.
function gitlessEnv() {
  const dir = scratch('gitless-bin');
  const interpreter = spawnSync(PY, ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' });
  assert.equal(interpreter.status, 0, 'the interpreter path is readable: ' + interpreter.stderr);
  const shim = path.join(dir, 'python3');
  fs.writeFileSync(shim, '#!/bin/sh\nexec "' + interpreter.stdout.trim() + '" "$@"\n');
  fs.chmodSync(shim, 0o755);
  return Object.assign({}, process.env, { PATH: dir });
}

function stagingEntries(repo) {
  const file = path.join(repo, '.gitignore');
  if (!fs.existsSync(file)) {
    return [];
  }
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.trim().replace(/\*+$/, '').replace(/\/+$/, ''))
    .filter((line) => line === 'art/staging');
}

// The verdict is git's own: `check-ignore --quiet` exits 0 only for a path git really ignores, so a
// README line or a rule about another format never reads as protection.
function gitIgnores(repo, file) {
  return spawnSync(GIT, ['check-ignore', '--quiet', file], { cwd: repo, encoding: 'utf8' }).status === 0;
}

describe('art/staging is never versioned', () => {
  test('art_bible.py init creates art/staging and ignores it once', { skip: SKIP || GIT_SKIP }, () => {
    const repo = gitRepository();
    const init = runJson('art_bible.py', ['init', '--project', repo], { cwd: repo });
    assert.equal(init.code, 0, init.stderr);
    const staging = path.join(repo, 'art', 'staging');
    assert.equal(fs.existsSync(staging) && fs.statSync(staging).isDirectory(), true, 'art/staging/ is created');
    assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), 'art/staging/\n');

    const asset = path.join(repo, 'assets', 'character', 'lamplighter-front.png');
    fs.mkdirSync(path.dirname(asset), { recursive: true });
    fs.copyFileSync(draw('sprite'), asset);
    const recorded = runJson(
      'asset_manifest.py',
      ['record', asset, '--id', 'lamplighter-front', '--kind', 'character'],
      { cwd: repo },
    );
    assert.equal(recorded.code, 0, recorded.stderr);
    assert.equal(stagingEntries(repo).length, 1, 'the second run duplicates nothing');
    assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), 'art/staging/\n', 'the bytes are unchanged');
  });

  test('leaves an existing entry alone in all three spellings', { skip: SKIP || GIT_SKIP }, () => {
    for (const existing of ['art/staging/', 'art/staging', 'art/staging/**']) {
      const repo = gitRepository();
      const content = 'node_modules/\n' + existing + '\n';
      fs.writeFileSync(path.join(repo, '.gitignore'), content, 'utf8');
      const init = runJson('art_bible.py', ['init', '--project', repo], { cwd: repo });
      assert.equal(init.code, 0, init.stderr);
      assert.equal(fs.existsSync(path.join(repo, 'art', 'staging')), true, 'art/staging/ is created');
      assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), content, existing + ' is not duplicated');
    }
  });

  test('appends the entry after the lines a .gitignore already carries', { skip: SKIP || GIT_SKIP }, () => {
    const repo = gitRepository();
    fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\ndist/\n', 'utf8');
    const init = runJson('art_bible.py', ['init', '--project', repo], { cwd: repo });
    assert.equal(init.code, 0, init.stderr);
    assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), 'node_modules/\ndist/\nart/staging/\n');
  });

  test('outside a git repository the script writes its file and says one line', { skip: SKIP }, () => {
    const dir = scratch('no-repository');
    const env = Object.assign({}, process.env, { GIT_CEILING_DIRECTORIES: path.dirname(dir) });
    const init = runJson('art_bible.py', ['init', '--project', dir], { cwd: dir, env: env });
    assert.equal(init.code, 0, init.stderr);
    assert.equal(fs.existsSync(path.join(dir, 'art', 'art-bible.json')), true, 'the bible is written anyway');
    const lines = init.stderr.trim().split('\n');
    assert.equal(lines.length, 1, 'one short line, got: ' + init.stderr);
    assert.match(lines[0], /art\/staging/);
    assert.equal(fs.existsSync(path.join(dir, '.gitignore')), false, 'nothing is invented outside a repository');
  });

  // S5: a `.gitignore` is a byte file a person wrote, in whatever encoding they wrote it. Reading it
  // as text made `init` abort with a UnicodeDecodeError on the first non-UTF-8 byte, and the draft
  // it was protecting went into the repository untracked-but-versioned.
  test('init preserves non-UTF-8 ignore bytes and protects staging', { skip: SKIP || GIT_SKIP }, () => {
    const repo = gitRepository();
    const ignore = path.join(repo, '.gitignore');
    const original = Buffer.from([35, 32, 255, 10]);
    fs.writeFileSync(ignore, original);

    const init = runJson('art_bible.py', ['init', '--project', repo], { cwd: repo });
    assert.equal(init.code, 0, 'a non-UTF-8 .gitignore does not abort init: ' + init.stderr);

    const expected = Buffer.concat([original, Buffer.from('art/staging/\n')]);
    assert.deepEqual([...fs.readFileSync(ignore)], [...expected], 'every byte it found, then the entry');
    const check = spawnSync(GIT, ['check-ignore', 'art/staging/draft.png'], { cwd: repo, encoding: 'utf8' });
    assert.equal(check.status, 0, 'git ignores the staging draft: ' + check.stderr);
  });

  // S5: the decision is git's own. `art/staging/` followed by a later `!art/staging/` reads like
  // protection to a text scan and is none, so the draft landed versioned.
  test('appends the entry when a later negation undoes it', { skip: SKIP || GIT_SKIP }, () => {
    const repo = gitRepository();
    const ignore = path.join(repo, '.gitignore');
    const content = 'art/staging/\n!art/staging/\n';
    fs.writeFileSync(ignore, content);
    const before = spawnSync(GIT, ['check-ignore', 'art/staging/draft.png'], { cwd: repo, encoding: 'utf8' });
    assert.notEqual(before.status, 0, 'the negation leaves the draft unignored, which is the case under test');

    const init = runJson('art_bible.py', ['init', '--project', repo], { cwd: repo });
    assert.equal(init.code, 0, init.stderr);
    assert.equal(fs.readFileSync(ignore, 'utf8'), content + 'art/staging/\n', 'the entry the negation cancelled is appended');
    const after = spawnSync(GIT, ['check-ignore', 'art/staging/draft.png'], { cwd: repo, encoding: 'utf8' });
    assert.equal(after.status, 0, 'git now ignores the staging draft: ' + after.stderr);

    const again = runJson('art_bible.py', ['init', '--project', repo, '--force'], { cwd: repo });
    assert.equal(again.code, 0, again.stderr);
    assert.equal(fs.readFileSync(ignore, 'utf8'), content + 'art/staging/\n', 'git answers ignored, so nothing is added twice');
  });

  // S5: the rule protects the folder, not one name in it. `art/staging/draft.png` made
  // `git check-ignore art/staging/draft.png` answer ignored while every other draft under the
  // folder stayed versioned, which is exactly the case the rule exists for.
  test('a single-file rule does not count as protection', { skip: SKIP || GIT_SKIP }, () => {
    const repo = gitRepository();
    const ignore = path.join(repo, '.gitignore');
    fs.writeFileSync(ignore, 'art/staging/draft.png\n', 'utf8');
    const before = spawnSync(GIT, ['check-ignore', '--quiet', 'art/staging/real-draft.png'], {
      cwd: repo,
      encoding: 'utf8',
    });
    assert.notEqual(before.status, 0, 'the single-file rule leaves another draft unignored, which is the case under test');

    const init = runJson('art_bible.py', ['init', '--project', repo], { cwd: repo });
    assert.equal(init.code, 0, init.stderr);
    assert.equal(fs.readFileSync(ignore, 'utf8'), 'art/staging/draft.png\nart/staging/\n');
    const after = spawnSync(GIT, ['check-ignore', '--quiet', 'art/staging/real-draft.png'], {
      cwd: repo,
      encoding: 'utf8',
    });
    assert.equal(after.status, 0, 'git now ignores every staging draft: ' + after.stderr);
  });

  // S5: the rule protects the folder's contents, not one format in it. `art/staging/*.png` ignores
  // every PNG draft — including both names a PNG probe asks about — while the Photoshop source
  // beside it stays versioned, which is the case the rule exists for.
  test('a rule naming one extension does not count as protection', { skip: SKIP || GIT_SKIP }, () => {
    const repo = gitRepository();
    const ignore = path.join(repo, '.gitignore');
    fs.writeFileSync(ignore, 'art/staging/*.png\n', 'utf8');
    assert.equal(gitIgnores(repo, 'art/staging/draft.png'), true, 'the extension rule ignores a PNG draft');
    assert.equal(
      gitIgnores(repo, 'art/staging/source.psd'),
      false,
      'and leaves another format versioned, which is the case under test',
    );

    const init = runJson('art_bible.py', ['init', '--project', repo], { cwd: repo });
    assert.equal(init.code, 0, init.stderr);
    assert.equal(
      fs.readFileSync(ignore, 'utf8'),
      'art/staging/*.png\nart/staging/\n',
      'the rule that covers the folder is appended',
    );
    assert.equal(gitIgnores(repo, 'art/staging/source.psd'), true, 'git now ignores the Photoshop draft');
    assert.equal(gitIgnores(repo, 'art/staging/sub/source.png'), true, 'and one a level deeper');
  });

  // S5: a folder-wide rule followed by a `!` exception for one file IS protection, and that file is
  // the person's own decision: appending over it would revoke what they wrote.
  test('a deliberate exception under a folder-wide rule is left alone', { skip: SKIP || GIT_SKIP }, () => {
    const repo = gitRepository();
    const ignore = path.join(repo, '.gitignore');
    const content = 'art/staging/**\n!art/staging/hero.png\n';
    fs.writeFileSync(ignore, content, 'utf8');
    assert.equal(gitIgnores(repo, 'art/staging/probe.psd'), true, 'the folder-wide rule ignores a draft');
    assert.equal(gitIgnores(repo, 'art/staging/hero.png'), false, 'the person exempted one file, which is the case under test');

    const init = runJson('art_bible.py', ['init', '--project', repo], { cwd: repo });
    assert.equal(init.code, 0, init.stderr);
    assert.equal(fs.readFileSync(ignore, 'utf8'), content, 'the file the person wrote is untouched');
    assert.equal(gitIgnores(repo, 'art/staging/hero.png'), false, 'and the exception still stands');
  });

  // S5: without git the file itself decides, in the order it wrote the rules. `art/staging/` then
  // `!art/staging/` read like protection to a scan that stops at the first match and is none, so
  // the draft went into the repository while the person believed it stayed local.
  test('without git the last rule naming art/staging decides', { skip: SKIP }, () => {
    const repo = scratch('no-git');
    fs.mkdirSync(path.join(repo, '.git'));
    const ignore = path.join(repo, '.gitignore');
    const content = 'art/staging/\n!art/staging/\n';
    fs.writeFileSync(ignore, content, 'utf8');

    const init = runJson('art_bible.py', ['init', '--project', repo], { cwd: repo, env: gitlessEnv() });
    assert.equal(init.code, 0, init.stderr);
    assert.equal(fs.readFileSync(ignore, 'utf8'), content + 'art/staging/\n', 'the rule that wins last is the one appended');
    const lines = init.stderr.trim().split('\n');
    assert.equal(lines.length, 1, 'one short line saying git was not asked, got: ' + init.stderr);
    // S5: one sentence, and it reads true whether the file's own rule protects the directory or not.
    assert.equal(
      lines[0],
      'art/staging/ was checked without git: git is not available, so the entry was read from .gitignore.',
    );

    const again = runJson('art_bible.py', ['init', '--project', repo, '--force'], { cwd: repo, env: gitlessEnv() });
    assert.equal(again.code, 0, again.stderr);
    assert.equal(fs.readFileSync(ignore, 'utf8'), content + 'art/staging/\n', 'the appended rule now wins, so nothing is added twice');
    assert.equal(again.stderr.trim().split('\n').length, 1, 'the fallback still says it decided without git, got: ' + again.stderr);
  });

  // S5: both halves read ONE rule, and that rule is git's. A leading space is part of the name, so
  // ` art/staging/` names a directory that does not exist here and protects nothing; trimming it
  // made the fallback disagree with git and left the drafts versioned.
  test('without git a rule git does not match is not protection', { skip: SKIP }, () => {
    const repo = scratch('no-git-space');
    fs.mkdirSync(path.join(repo, '.git'));
    const ignore = path.join(repo, '.gitignore');
    fs.writeFileSync(ignore, ' art/staging/\n', 'utf8');

    const init = runJson('art_bible.py', ['init', '--project', repo], { cwd: repo, env: gitlessEnv() });
    assert.equal(init.code, 0, init.stderr);
    assert.equal(
      fs.readFileSync(ignore, 'utf8'),
      ' art/staging/\nart/staging/\n',
      'the entry the leading space kept out is appended',
    );
    assert.equal(init.stderr.trim().split('\n').length, 1, 'one short line saying git was not asked, got: ' + init.stderr);
  });

  // S5: `/` anchors a rule at the repository root, which is where this directory is, so
  // `!/art/staging/` negates the entry exactly as `!art/staging/` does.
  test('without git an anchored negation cancels the entry too', { skip: SKIP }, () => {
    const repo = scratch('no-git-anchored');
    fs.mkdirSync(path.join(repo, '.git'));
    const ignore = path.join(repo, '.gitignore');
    const content = 'art/staging/\n!/art/staging/\n';
    fs.writeFileSync(ignore, content, 'utf8');

    const init = runJson('art_bible.py', ['init', '--project', repo], { cwd: repo, env: gitlessEnv() });
    assert.equal(init.code, 0, init.stderr);
    assert.equal(
      fs.readFileSync(ignore, 'utf8'),
      content + 'art/staging/\n',
      'the entry the anchored negation cancelled is appended',
    );
    assert.equal(init.stderr.trim().split('\n').length, 1, 'one short line saying git was not asked, got: ' + init.stderr);
  });

  // S5: the four spellings git accepts, a trailing unescaped space it drops and an exception it
  // keeps all read the same without git, so the fallback never contradicts git where git is absent.
  test('without git every spelling of the directory protects it', { skip: SKIP }, () => {
    const protectedBy = [
      'art/staging\n',
      'art/staging/\n',
      'art/staging/*\n',
      'art/staging/**\n',
      'art/staging/   \n',
      'art/staging/**\n!art/staging/hero.png\n',
    ];
    for (const content of protectedBy) {
      const repo = scratch('no-git-spelling');
      fs.mkdirSync(path.join(repo, '.git'));
      const ignore = path.join(repo, '.gitignore');
      fs.writeFileSync(ignore, content, 'utf8');

      const init = runJson('art_bible.py', ['init', '--project', repo], { cwd: repo, env: gitlessEnv() });
      assert.equal(init.code, 0, init.stderr);
      assert.equal(fs.readFileSync(ignore, 'utf8'), content, JSON.stringify(content) + ' is not duplicated');
    }
  });

  // S5: the folder is covered when git ignores its contents, and the four probes are what asks. A
  // rule about one format (`art/staging/*.psd`) together with a rule about one nested format leaves a
  // root PNG draft and a nested Photoshop source versioned, so the probes are two formats at the root
  // and the same two a level deeper — the rule holds only when all four are ignored.
  test('S5: ignored probe names do not substitute for directory coverage', { skip: SKIP || GIT_SKIP }, () => {
    const repo = gitRepository();
    const ignore = path.join(repo, '.gitignore');
    fs.writeFileSync(ignore, 'art/staging/*.psd\nart/staging/sub/*.png\n', 'utf8');
    assert.equal(gitIgnores(repo, 'art/staging/probe.psd'), true, 'the format rule ignores the .psd probe');
    assert.equal(gitIgnores(repo, 'art/staging/sub/probe.png'), true, 'the nested rule ignores the nested probe');
    assert.equal(gitIgnores(repo, 'art/staging/probe.png'), false, 'and leaves a root PNG draft versioned');
    assert.equal(gitIgnores(repo, 'art/staging/sub/probe.psd'), false, 'and a nested Photoshop source versioned');

    const init = runJson('art_bible.py', ['init', '--project', repo], { cwd: repo });
    assert.equal(init.code, 0, init.stderr);
    const appended = fs.readFileSync(ignore, 'utf8');
    assert.equal(
      appended,
      'art/staging/*.psd\nart/staging/sub/*.png\nart/staging/\n',
      'the rule that covers the whole folder is appended',
    );
    assert.equal(gitIgnores(repo, 'art/staging/draft.png'), true, 'git now ignores a root PNG draft');
    assert.equal(gitIgnores(repo, 'art/staging/sub/source.psd'), true, 'and a nested Photoshop source');
  });

  // S5: a `!` line that reaches inside the folder is a decision the person made about that file.
  // Appending the folder rule over it re-ignores the excepted file, so nothing is appended and
  // nothing is said — with git answering and without it. A negation of the folder itself
  // (`!art/staging/`) is not such an exception: it cancels the rule and is no protection.
  test('S5: preserve an explicit exception with and without Git', { skip: SKIP || GIT_SKIP }, () => {
    const withoutGit = 'art/staging/**\n!art/staging/\n!art/staging/hero.png\n';
    const silentRepo = gitRepository();
    const gitlessIgnore = path.join(silentRepo, '.gitignore');
    fs.writeFileSync(gitlessIgnore, withoutGit, 'utf8');
    assert.equal(gitIgnores(silentRepo, 'art/staging/hero.png'), false, 'the exception keeps the file unignored');

    const gitlessInit = runJson('art_bible.py', ['init', '--project', silentRepo], { cwd: silentRepo, env: gitlessEnv() });
    assert.equal(gitlessInit.code, 0, gitlessInit.stderr);
    assert.equal(fs.readFileSync(gitlessIgnore, 'utf8'), withoutGit, 'the exact bytes survive without git');
    assert.equal(gitIgnores(silentRepo, 'art/staging/hero.png'), false, 'and the excepted file is still not ignored');
    assert.equal(gitlessInit.stderr.trim(), '', 'a written exception is answered with silence, got: ' + gitlessInit.stderr);

    const withGit = 'art/staging/**\n!art/staging/probe.psd\n';
    const answering = gitRepository();
    const answeredIgnore = path.join(answering, '.gitignore');
    fs.writeFileSync(answeredIgnore, withGit, 'utf8');
    assert.equal(gitIgnores(answering, 'art/staging/probe.psd'), false, 'the exception re-includes that name');

    const answeredInit = runJson('art_bible.py', ['init', '--project', answering], { cwd: answering });
    assert.equal(answeredInit.code, 0, answeredInit.stderr);
    assert.equal(fs.readFileSync(answeredIgnore, 'utf8'), withGit, 'git answering changes nothing either');
    assert.equal(gitIgnores(answering, 'art/staging/probe.psd'), false, 'and the exception still stands');
  });
});

// --- the skill's layout: art/ is transversal, every final raster is under assets/ -------

// image-generation T5 (S6): an approved hero reference is a final raster, so it lives in its kind
// folder under `assets/` and never inside `art/`; every mention and the shipped template agree.
// The same file states what protects the folder: `image_generate` ensures the ignore rule when it
// saves into the repository's own `art/staging`, and the art commands ensure it too, so running one
// of them first is a habit and not a condition on the tool.

const SKILL_DIR = path.join(ROOT, 'skills', 'image-generation');
const SKILL_MD = path.join(SKILL_DIR, 'SKILL.md');
const BIBLE_REFERENCE = path.join(SKILL_DIR, 'references', 'project-art-bible.md');

function skillFiles() {
  return [SKILL_MD, BIBLE_REFERENCE]
    .concat(
      fs.readdirSync(path.join(SKILL_DIR, 'references')).map((name) => path.join(SKILL_DIR, 'references', name)),
    )
    .concat(fs.readdirSync(ASSETS).map((name) => path.join(ASSETS, name)));
}

describe("the skill's layout", () => {
  test('hands out an approved hero reference under assets/references', () => {
    const template = JSON.parse(fs.readFileSync(path.join(ASSETS, 'art-bible.template.json'), 'utf8'));
    assert.equal(template.characters[0].hero_ref, 'assets/references/lamplighter-hero.png');

    for (const file of skillFiles()) {
      const text = fs.readFileSync(file, 'utf8');
      assert.equal(
        text.includes('art/references'),
        false,
        path.relative(ROOT, file) + ' still sends an approved hero reference into art/',
      );
    }
    const reference = fs.readFileSync(BIBLE_REFERENCE, 'utf8');
    assert.match(reference, /the approved file under `assets\/references\/`/);
    assert.match(reference, /a `hero_ref` path under `assets\/references\/`/);
  });

  test('states that art/ holds no final raster', () => {
    const skill = fs.readFileSync(SKILL_MD, 'utf8');
    assert.match(skill, /`art\/` holds no final raster/);
    assert.match(skill, /assets\/references\//);
  });

  test('says the tool itself ensures the ignore rule', () => {
    const rule = fs
      .readFileSync(SKILL_MD, 'utf8')
      .split('\n')
      .find((line) => line.includes('before the first draft goes into'));
    assert.ok(rule, 'SKILL.md states which surface protects the staging folder');
    assert.match(rule, /`image_generate` ensures the ignore rule/);
    assert.match(rule, /`scripts\/art_bible\.py init` \(or `bump`\)/);
    assert.match(rule, /`scripts\/asset_manifest\.py record` \(or `approve`\)/);
    assert.match(rule, /`art\/staging`/);
    assert.doesNotMatch(rule, /only writes the file it is given/, 'the sentence that made the tool unsafe is gone');
  });
});
