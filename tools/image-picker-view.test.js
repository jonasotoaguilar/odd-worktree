'use strict';
// T27/T31 (S17, S18, S19, S31a, S31b — image-generation): the pure `/image-generation` picker view.
//
// These tests never mount a TUI and never touch the disk: the view is `state + key -> state/effect`
// and `render(width) -> lines`, so every rule it owns is asserted on the plain text it returns —
// the two entries, each list, the two header lines with the scope suffix, the legend per screen,
// focus movement, the `d`/`s`/enter keys, the login hand-off and the refusal path — plus the frame
// rules: no line wider than the width given, truncation with an ellipsis, and focus marked by a
// glyph and not by colour alone.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { stripAnsi } = require('../lib/odd-markdown.js');
const picker = require('../lib/image-generation/picker-view.js');

const { createImagePickerView } = picker;

const EXTERNAL_LINE = 'Codex (ChatGPT subscription) · ready · default: gpt-6-astra';
const EXTERNAL_ROWS = [
  {
    id: 'codex',
    label: 'Codex (ChatGPT subscription)',
    ready: true,
    line: EXTERNAL_LINE,
    model: 'gpt-6-astra',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    ready: false,
    line: 'OpenAI · no key · default: gpt-image-1',
    model: 'gpt-image-1',
  },
  {
    id: 'google',
    label: 'Google Gemini',
    ready: false,
    line: 'Google Gemini · no key · default: gemini-3-pro-image-preview',
    model: 'gemini-3-pro-image-preview',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    ready: false,
    line: 'OpenRouter · unconfigured · no model',
    model: '',
  },
];
const LOCAL_ROWS = [
  {
    id: 'sd-turbo',
    label: 'SD-Turbo',
    installed: true,
    // T29 (S33a): the focus comes first, before the label.
    line: 'local · general · SD-Turbo · installed · 5.21 GB on disk',
  },
  {
    id: 'sd-15',
    label: 'Stable Diffusion 1.5',
    installed: false,
    line: 'local · general · Stable Diffusion 1.5 · not installed · 4.27 GB',
  },
];

// The refusal sentences `selection.canSelect` produces; the view only forwards them.
const NOT_READY = 'OpenAI is not connected or installed, so it cannot be the image provider.';
const NOT_INSTALLED = 'Stable Diffusion 1.5 is not installed, so it cannot be the image provider.';

function makeView(options = {}) {
  const effects = [];
  const refusals = [];
  const paints = [];
  const view = createImagePickerView({
    externals: options.externals === undefined ? EXTERNAL_ROWS : options.externals,
    locals: options.locals === undefined ? LOCAL_ROWS : options.locals,
    localsUnreadable: options.localsUnreadable === true,
    selectedProvider: options.selectedProvider === undefined ? '' : options.selectedProvider,
    selectedScope: options.selectedScope,
    screen: options.screen,
    helpers: options.helpers === undefined ? null : options.helpers,
    theme: options.theme === undefined ? null : options.theme,
    rowsAvailable: () => (options.rows === undefined ? 24 : options.rows),
    requestRender: () => paints.push(true),
    canSelect: options.canSelect || ((id) => {
      if (id === 'codex') return { ok: true };
      if (id === 'local:sd-turbo') return { ok: true };
      if (id === 'openai') return { ok: false, message: NOT_READY };
      if (id === 'local:sd-15') return { ok: false, message: NOT_INSTALLED };
      return { ok: false, message: 'unknown' };
    }),
    onRefuse: (text) => refusals.push(text),
    done: (value) => effects.push(value),
  });
  return { view, effects, refusals, paints };
}

// The frame is `│ <inner> │`; `rows` is the inner text of every content line, trimmed.
function screen(view, width = 100) {
  const lines = view.render(width).map((line) => stripAnsi(line));
  const rows = lines.map((line) => (line.startsWith('│') ? line.slice(2, -2).replace(/\s+$/, '') : line));
  return { lines, rows };
}

// The list block sits between the blank row after the two headers and the blank row before the
// legend, so a layout regression fails one named region instead of a magic index.
function listRows(view, width = 100) {
  const { rows } = screen(view, width);
  return rows.slice(4, rows.length - 3);
}

function legendOf(view, width = 100) {
  const { rows } = screen(view, width);
  return rows[rows.length - 2].trim();
}

function open(view, target) {
  if (target === 'local') view.handleInput('\u001b[B');
  view.handleInput('\r');
}

test('S17: the entry screen has exactly two focusable rows, External providers and Local models', () => {
  const { view } = makeView();
  const { lines, rows } = screen(view, 80);

  assert.equal(rows[0].startsWith('╭─ Image generation · 2 sections'), true, 'the title names the panel and its count');
  assert.equal(rows[0].endsWith('esc ─╮'), true, 'the corner carries the close key');
  assert.equal(rows[1], 'provider: none', 'header line 1 is the selected provider');
  assert.equal(rows[2], 'model: none', 'header line 2 is its selected model');
  assert.equal(rows[3], '', 'a blank row separates the two headers from the list');
  assert.deepEqual(listRows(view), ['▸ External providers', '  Local models'], 'exactly two focusable entries');
  assert.equal(lines.length, 9, 'title, two headers, blank, two rows, blank, legend, bottom rule');
  for (const line of lines) assert.ok([...line].length <= 80, 'no line is wider than the width given');
});

test('S17: enter opens the external list, which is the roster in order with readiness and model', () => {
  const { view } = makeView({ selectedProvider: 'codex' });
  open(view, 'external');
  const { rows } = screen(view);
  assert.equal(view.state.screen, 'external');
  assert.match(rows[0], /^╭─ Image generation · 4 providers ─+ esc ─╮$/, 'the title names the list and its count');
  assert.equal(rows[1], 'provider: codex', 'line 1 is the selected provider id, the one the tool uses');
  assert.equal(rows[2], 'model: gpt-6-astra', 'line 2 is the model in effect for it');
  assert.deepEqual(listRows(view), [
    `▸ ${EXTERNAL_LINE}`,
    '  OpenAI · no key · default: gpt-image-1',
    '  Google Gemini · no key · default: gemini-3-pro-image-preview',
    '  OpenRouter · unconfigured · no model',
  ], 'every provider is shown with its status, and only the focused row carries the mark');
});

test('S17: enter on Local models lists the catalog with installed state, and a local header reads local', () => {
  const { view } = makeView({ selectedProvider: 'local:sd-turbo' });
  open(view, 'local');
  const { rows } = screen(view);
  assert.equal(view.state.screen, 'local');
  assert.match(rows[0], /^╭─ Image generation · 2 local models /);
  assert.equal(rows[1], 'provider: local', 'a local selection reads `local`');
  assert.equal(rows[2], 'model: SD-Turbo', 'and the model is the local model\'s label');
  assert.deepEqual(listRows(view), [
    '▸ local · general · SD-Turbo · installed · 5.21 GB on disk',
    '  local · general · Stable Diffusion 1.5 · not installed · 4.27 GB',
  ]);
});

// T29 (S33a): a local row's focus is part of the text the view draws, so it survives a narrow frame
// as an ellipsis rather than a wrap — the panel never grows past the width it is given.
test('S33a: a focused local row keeps its focus word, and truncates rather than wraps', () => {
  const { view } = makeView({
    locals: [
      {
        id: 'pixel-art-xl',
        label: 'Pixel Art XL (SDXL + LoRA)',
        installed: false,
        line: 'local · pixel art · Pixel Art XL (SDXL + LoRA) · not installed · 170.5 MB + base 6.94 GB',
      },
    ],
  });
  open(view, 'local');

  const wide = listRows(view);
  assert.deepEqual(wide, ['▸ local · pixel art · Pixel Art XL (SDXL + LoRA) · not installed · 170.5 MB + base 6.94 GB']);

  const narrow = view.render(40).map((line) => stripAnsi(line));
  for (const line of narrow) {
    assert.ok(line.length <= 40, 'no line is wider than the frame it was asked for');
  }
  const row = screen(view, 40).rows.find((line) => line.includes('pixel art'));
  assert.ok(row !== undefined, 'the focus survives, because it comes before the part that is cut');
  assert.match(row, /…$/, 'the long tail is an ellipsis, never a second line');
});

test('S19: the header says none in both lines when nothing is selected', () => {
  const { view } = makeView({ selectedProvider: '' });
  open(view, 'external');
  const { rows } = screen(view);
  assert.equal(rows[1], 'provider: none');
  assert.equal(rows[2], 'model: none');
});

test('S19/T27/T31: each screen carries its own exact legend', () => {
  const entry = makeView();
  assert.equal(legendOf(entry.view), '↑↓ move · enter open · esc close');

  const external = makeView();
  open(external.view, 'external');
  assert.equal(legendOf(external.view), '↑↓ move · enter model · d global · s project · esc back');

  const local = makeView();
  open(local.view, 'local');
  assert.equal(legendOf(local.view), '↑↓ move · enter install/remove · d global · s project · esc back');
});

test('S31a: the provider header names the scope that supplies it, and a resolved or absent one carries none', () => {
  const project = makeView({ selectedProvider: 'codex', selectedScope: 'project' });
  assert.equal(screen(project.view).rows[1], 'provider: codex · project');
  assert.equal(screen(project.view).rows[2], 'model: gpt-6-astra', 'the model line is unchanged');

  const global = makeView({ selectedProvider: 'codex', selectedScope: 'global' });
  open(global.view, 'external');
  assert.equal(screen(global.view).rows[1], 'provider: codex · global', 'the scope follows the provider on every screen');

  for (const scope of ['resolved', 'none', undefined]) {
    const resolved = makeView({ selectedProvider: 'codex', selectedScope: scope });
    assert.equal(screen(resolved.view).rows[1], 'provider: codex', `scope ${String(scope)} adds no suffix`);
  }

  const local = makeView({ selectedProvider: 'local:sd-turbo', selectedScope: 'project' });
  open(local.view, 'local');
  assert.equal(screen(local.view).rows[1], 'provider: local · project', 'a local selection keeps its scope too');
  assert.equal(screen(local.view).rows[2], 'model: SD-Turbo');

  const nothing = makeView({ selectedProvider: '', selectedScope: 'none' });
  assert.equal(screen(nothing.view).rows[1], 'provider: none');
  assert.equal(screen(nothing.view).rows[2], 'model: none');
});

test('S18: ↑/↓ and j/k move the focus and clamp at both ends, and only one row is marked', () => {
  const { view, paints } = makeView();
  assert.equal(listRows(view)[0].startsWith('▸'), true, 'the first entry starts focused');
  view.handleInput('\u001b[B');
  assert.equal(listRows(view)[1].startsWith('▸'), true, 'down moves to the second entry');
  view.handleInput('\u001b[B');
  assert.equal(view.state.cursor, 1, 'the cursor clamps at the last entry');
  view.handleInput('k');
  assert.equal(view.state.cursor, 0, 'k moves up');
  view.handleInput('k');
  assert.equal(view.state.cursor, 0, 'and clamps at the first');
  view.handleInput('j');
  assert.equal(view.state.cursor, 1, 'j moves down');
  const marks = listRows(view).filter((row) => row.startsWith('▸'));
  assert.equal(marks.length, 1, 'a single focused row');
  assert.ok(paints.length > 0, 'a move asks for a repaint');
});

test('S18/S31a: d on a ready external makes it the GLOBAL default and leaves through one default effect', () => {
  const { view, effects, refusals } = makeView();
  open(view, 'external');
  const effect = view.handleInput('d');
  assert.deepEqual(effect, { kind: 'default', id: 'codex', label: 'Codex (ChatGPT subscription)', scope: 'global' });
  assert.deepEqual(effects, [effect], 'the effect is handed to the host once');
  assert.deepEqual(refusals, [], 'a selectable entry is never refused');
});

test('S31a: s on a ready external makes it the PROJECT provider; s is no longer the model key', () => {
  const { view, effects, refusals } = makeView();
  open(view, 'external');
  const effect = view.handleInput('s');
  assert.deepEqual(effect, { kind: 'default', id: 'codex', label: 'Codex (ChatGPT subscription)', scope: 'project' });
  assert.deepEqual(effects, [effect]);
  assert.deepEqual(refusals, []);
});

test('S18/S31a: d and s on a not-ready external post the one refusal sentence and write nothing', () => {
  for (const key of ['d', 's']) {
    const { view, effects, refusals } = makeView();
    open(view, 'external');
    view.handleInput('\u001b[B');
    const effect = view.handleInput(key);
    assert.deepEqual(effect, { kind: 'refuse', id: 'openai', message: NOT_READY }, key);
    assert.deepEqual(effects, [], `${key}: nothing leaves, so nothing can be written`);
    assert.deepEqual(refusals, [NOT_READY], 'the sentence is posted once, as the exact canSelect wording');
  }
});

test('S31a: d and s on an installed local model select local:<id> with their own scope; a missing one refuses', () => {
  const installedView = makeView();
  open(installedView.view, 'local');
  assert.deepEqual(installedView.view.handleInput('d'), { kind: 'default', id: 'local:sd-turbo', label: 'SD-Turbo', scope: 'global' });

  const installedProject = makeView();
  open(installedProject.view, 'local');
  assert.deepEqual(installedProject.view.handleInput('s'), { kind: 'default', id: 'local:sd-turbo', label: 'SD-Turbo', scope: 'project' });

  const missing = makeView();
  open(missing.view, 'local');
  missing.view.handleInput('\u001b[B');
  assert.deepEqual(missing.view.handleInput('s'), { kind: 'refuse', id: 'local:sd-15', message: NOT_INSTALLED });
  assert.deepEqual(missing.effects, []);
  assert.deepEqual(missing.refusals, [NOT_INSTALLED]);
});

test('S31b: enter on a not-ready provider hands off to the login; enter on a ready one opens its model choice', () => {
  const notReady = makeView({ selectedProvider: 'codex' });
  open(notReady.view, 'external');
  notReady.view.handleInput('\u001b[B');
  const effect = notReady.view.handleInput('\r');
  assert.deepEqual(effect, { kind: 'login', id: 'openai', label: 'OpenAI' });
  assert.deepEqual(notReady.effects, [effect], 'the login hand-off is the only outcome');
  assert.deepEqual(notReady.refusals, [], 'a not-connected provider is not refused: it is sent to the login');

  for (const key of ['\r', '\n']) {
    const readyView = makeView({ selectedProvider: 'codex' });
    open(readyView.view, 'external');
    assert.deepEqual(readyView.view.handleInput(key), { kind: 'model', id: 'codex', label: 'Codex (ChatGPT subscription)' }, JSON.stringify(key));
    assert.deepEqual(readyView.view.handleInput('\r'), undefined, 'and the panel has already left');
  }
});

test('S17: esc steps back from a list to the entries, and closes from the entries', () => {
  const { view, effects } = makeView();
  open(view, 'external');
  view.handleInput('\u001b');
  assert.equal(view.state.screen, 'entry', 'esc returns to the two entries');
  assert.deepEqual(effects, []);
  view.handleInput('\u001b');
  assert.deepEqual(effects, [{ kind: 'close' }], 'esc on the entry screen is the one cancel');
});

test('S17: an empty catalog renders its empty line, which is not focusable and has no effect', () => {
  const entries = makeView({ externals: [], locals: [] });
  open(entries.view, 'external');
  assert.deepEqual(listRows(entries.view), ['(no external providers)']);
  assert.equal(entries.view.handleInput('\r'), undefined);
  assert.equal(entries.view.handleInput('d'), undefined);
  assert.deepEqual(entries.effects, []);

  const localEmpty = makeView({ externals: [], locals: [] });
  open(localEmpty.view, 'local');
  assert.deepEqual(listRows(localEmpty.view), ['(no local models)']);
  assert.deepEqual(localEmpty.effects, []);
});

test('S17: an unreadable local directory and an unavailable roster say so instead of lying', () => {
  const local = makeView({ localsUnreadable: true });
  open(local.view, 'local');
  assert.deepEqual(listRows(local.view), ['(local models unavailable)']);

  const external = makeView({ externals: null });
  open(external.view, 'external');
  assert.deepEqual(listRows(external.view), ['(external providers unavailable)']);
  assert.deepEqual(external.effects, []);
});

test('T27: every line fits widths 80 and 120, and a narrow terminal gets one enlargement line', () => {
  const widths = [80, 120];
  const routes = ['entry', 'external', 'local'];
  for (const route of routes) {
    for (const width of widths) {
      const { view } = makeView({ selectedProvider: 'codex' });
      if (route !== 'entry') open(view, route);
      const { lines } = screen(view, width);
      assert.ok(lines.length > 0, `${route} renders at ${width}`);
      for (const line of lines) {
        assert.ok([...line].length <= width, `${route} at ${width}: ${JSON.stringify(line)} is not wider than the frame`);
      }
    }
  }

  const narrow = makeView();
  const { lines } = screen(narrow.view, 20);
  assert.equal(lines.length, 1, 'a frame too narrow to read says so on one line');
  assert.match(lines[0], /^Image generation — /);
  assert.ok([...lines[0]].length <= 20, 'and the one line still fits the width given');
});

test('T27: a row longer than the frame truncates with an ellipsis instead of wrapping', () => {
  const longLine = `local · ${'A very long local model label '.repeat(4)}· not installed · 4.27 GB download`;
  const { view } = makeView({ locals: [{ id: 'long', label: 'Long', installed: false, line: longLine }] });
  open(view, 'local');
  const { lines } = screen(view, 60);
  const row = lines.find((line) => line.includes('local · '));
  assert.ok(row, 'the row is drawn');
  assert.equal([...row].length, 60, 'the framed line is exactly the width given');
  assert.equal(row.endsWith('… │'), true, 'and it ends in an ellipsis, never a wrap');
});

test('T27: only the focused row is highlighted and it also carries the monochrome mark', () => {
  const painted = [];
  const theme = {
    fg: (role, value) => {
      painted.push({ role, value });
      return `[${role}]${value}[/]`;
    },
    bold: (value) => `[bold]${value}[/]`,
    bg: (role, value) => {
      painted.push({ role, value });
      return `[${role}]${value}[/]`;
    },
  };
  const { view } = makeView({ theme });
  const raw = view.render(80).map((line) => stripAnsi(line));
  assert.ok(painted.some((entry) => entry.role === 'selectedBg'), 'the focused row takes the theme band');
  assert.equal(painted.filter((entry) => entry.role === 'selectedBg').length, 1, 'one band, not a second copy');
  assert.equal(raw.join('\n').split('▸').length - 1, 1, 'the glyph marks the focus without colour too');
  for (const line of raw) assert.equal(line.includes('\u001b'), false, 'the frame is painted through the theme, never raw codes');
});

test('T27: injected host helpers are what measure and match the keys', () => {
  const matched = [];
  const helpers = {
    visibleWidth: (text) => [...stripAnsi(text)].length,
    truncateToWidth: (text, width, tail) => {
      const chars = [...text];
      return chars.length <= width ? text : `${chars.slice(0, Math.max(0, width - tail.length)).join('')}${tail}`;
    },
    matchesKey: (data, name) => {
      matched.push({ data, name });
      return (data === '\u001b[B' && name === 'down') || (data === '\r' && name === 'enter');
    },
    isKeyRelease: () => false,
  };
  const { view, effects } = makeView({ helpers });
  view.handleInput('\r');
  view.handleInput('\r');
  assert.equal(matched.length > 0, true, 'the helper matcher is consulted');
  assert.deepEqual(effects, [{ kind: 'model', id: 'codex', label: 'Codex (ChatGPT subscription)' }], 'and it drives navigation');
});
