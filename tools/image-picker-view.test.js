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
    install: options.install,
    cancelInstall: options.cancelInstall,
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

  assert.equal(rows[0].startsWith('╭─ Image generation ─'), true, 'the title names the panel and no count');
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
  assert.equal(screen(local.view).rows[2], 'model: SD-Turbo · project', 'and its model names that same document');

  const nothing = makeView({ selectedProvider: '', selectedScope: 'none' });
  assert.equal(screen(nothing.view).rows[1], 'provider: none');
  assert.equal(screen(nothing.view).rows[2], 'model: none');
});

test('S7: a stored local model names its own scope on the model half too', () => {
  // A local selection has ONE document for both halves, so both halves name the same scope.
  for (const scope of ['global', 'project']) {
    const { view } = makeView({ selectedProvider: 'local:sd-turbo', selectedScope: scope });
    open(view, 'local');
    const { rows } = screen(view);
    assert.equal(rows[1], `provider: local · ${scope}`);
    assert.equal(rows[2], `model: SD-Turbo · ${scope}`, 'the model half names the document it was chosen for');
  }

  const resolved = makeView({ selectedProvider: 'local:sd-turbo' });
  open(resolved.view, 'local');
  assert.equal(screen(resolved.view).rows[2], 'model: SD-Turbo', 'a scope nothing reports adds no suffix');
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

// --- T36 (S36): the install block the panel draws while a model downloads ---------------

// The block is the run of rows directly above the legend (the layout is: blank row, the phase line,
// the bar line, legend, bottom rule), so a layout regression fails one named region.
function blockRows(view, width = 100) {
  const { rows } = screen(view, width);
  const block = [];
  for (let index = rows.length - 3; index >= 4; index -= 1) {
    const row = rows[index];
    if (row === '') break;
    block.unshift(row);
  }
  return block;
}

const BAR_FILLED = '█';
const BAR_EMPTY = '░';

// One report as the store really sends it: the component being fetched, its own declared bytes, and
// the whole set's.
function progressOf(values = {}) {
  return {
    phase: values.phase === undefined ? 'downloading' : values.phase,
    label: values.label === undefined ? 'SDXL Base 1.0' : values.label,
    file: 'sd_xl_base_1.0.safetensors',
    receivedBytes: values.receivedBytes === undefined ? 2310000000 : values.receivedBytes,
    ...(values.totalBytes === null ? {} : { totalBytes: values.totalBytes === undefined ? 6940000000 : values.totalBytes }),
    overallReceivedBytes: values.overallReceivedBytes === undefined ? 2310000000 : values.overallReceivedBytes,
    ...(values.overallTotalBytes === null
      ? {}
      : { overallTotalBytes: values.overallTotalBytes === undefined ? 6940000000 : values.overallTotalBytes }),
    components: values.components === undefined ? 1 : values.components,
  };
}

test('T36: the bar line at a known fraction has 24 cells, the percentage and the component label', () => {
  const { view } = makeView({ screen: 'local', install: () => new Promise(() => {}) });
  view.update(progressOf());

  for (const width of [80, 120]) {
    const block = blockRows(view, width);
    assert.equal(block.length, 2, `${width}: one line for the phase and one for the bar`);
    assert.equal(block[0], '↓ SDXL Base 1.0 · 2.31 GB of 6.94 GB · 33%', `${width}: the component, its bytes, the total and the percentage`);

    const filled = [...block[1]].filter((char) => char === BAR_FILLED).length;
    const empty = [...block[1]].filter((char) => char === BAR_EMPTY).length;
    assert.equal(filled + empty, 24, `${width}: the bar is 24 cells`);
    assert.equal(filled, 8, `${width}: 33% of 24 cells is 8 filled`);
    assert.equal(empty, 16, `${width}: and 16 empty`);
    assert.equal(block[1], `${BAR_FILLED.repeat(8)}${BAR_EMPTY.repeat(16)} 33%`, `${width}: the exact bar line`);
  }
});

test('T36: the bar fills its cells in the accent role and empties them in the dim one', () => {
  const painted = [];
  const theme = {
    fg: (role, value) => {
      painted.push({ role, value });
      return value;
    },
    bold: (value) => value,
    bg: (role, value) => value,
  };
  const { view } = makeView({ screen: 'local', theme, install: () => new Promise(() => {}) });
  view.update(progressOf());
  view.render(80);

  const roleOf = (value) => painted.filter((entry) => entry.value === value).map((entry) => entry.role);
  assert.deepEqual(roleOf(BAR_FILLED.repeat(8)), ['accent'], 'the eight filled cells take the theme accent, and only it');
  assert.deepEqual(roleOf(BAR_EMPTY.repeat(16)), ['dim'], 'the sixteen empty ones take the dim role');
});

test('T36: a source that declared no total shows bytes and no percentage anywhere', () => {
  const { view } = makeView({ screen: 'local', install: () => new Promise(() => {}) });
  view.update(progressOf({ totalBytes: null, overallTotalBytes: null, receivedBytes: 4096, overallReceivedBytes: 6144 }));

  assert.deepEqual(blockRows(view), ['↓ SDXL Base 1.0 · 6144 B downloaded'], 'bytes only: one line, no bar');
  const { lines } = screen(view);
  assert.equal(lines.join('\n').includes('%'), false, 'nothing that looks like a percentage is invented');
});

test('T36: a multi-component entry states the set total, and the next component replaces the first', () => {
  const { view } = makeView({ screen: 'local', install: () => new Promise(() => {}) });
  view.update(progressOf({ components: 2, receivedBytes: 4096, totalBytes: 4096, overallReceivedBytes: 4096, overallTotalBytes: 12288 }));
  assert.deepEqual(blockRows(view), [
    '↓ SDXL Base 1.0 · 4096 B of 12288 B · 33%',
    `${BAR_FILLED.repeat(8)}${BAR_EMPTY.repeat(16)} 33%`,
  ], 'the set of two files states its own received/total');

  view.update(progressOf({
    label: 'Pixel Art XL (SDXL + LoRA)',
    components: 2,
    receivedBytes: 0,
    totalBytes: 8192,
    overallReceivedBytes: 4096,
    overallTotalBytes: 12288,
  }));
  const block = blockRows(view);
  assert.equal(block.length, 2, 'a second component replaces the block instead of appending one');
  assert.equal(block[0], '↓ Pixel Art XL (SDXL + LoRA) · 4096 B of 12288 B · 33%', 'the component being fetched is named');
  assert.equal(screen(view).lines.join('\n').includes('SDXL Base 1.0'), false, 'the previous component is gone');
  assert.equal(blockRows(view).filter((row) => row.startsWith('↓')).length, 1, 'one block, never two');
});

test('T36: verifying and publishing render their own word and claim only the bytes on disk', () => {
  const { view } = makeView({ screen: 'local', install: () => new Promise(() => {}) });
  view.update(progressOf({ phase: 'verifying', components: 2, receivedBytes: 4096, totalBytes: 4096, overallReceivedBytes: 4096, overallTotalBytes: 12288 }));
  const verifying = blockRows(view);
  assert.equal(verifying[0], 'SDXL Base 1.0 · 4096 B of 12288 B · 33% · verifying');
  assert.equal([...verifying[1]].filter((char) => char === BAR_FILLED).length, 8, 'the bar holds the verified fraction, never a 100% it has not reached');

  view.update(progressOf({ phase: 'publishing', components: 2, receivedBytes: 4096, totalBytes: 4096, overallReceivedBytes: 4096, overallTotalBytes: 12288 }));
  assert.equal(blockRows(view)[0], 'SDXL Base 1.0 · 4096 B of 12288 B · 33% · publishing');

  // A phase the store never enters is never drawn as one.
  view.update(progressOf({ phase: 'extracting', components: 2, receivedBytes: 4096, totalBytes: 4096, overallReceivedBytes: 4096, overallTotalBytes: 12288 }));
  assert.equal(blockRows(view)[0], 'SDXL Base 1.0 · 4096 B of 12288 B · 33% · publishing', 'an invented phase changes nothing');

  // Verifying a component whose source declared no length: no percentage at all.
  view.update(progressOf({ phase: 'verifying', label: 'Tiny Model', totalBytes: null, overallTotalBytes: null, receivedBytes: 4096, overallReceivedBytes: 4096 }));
  assert.deepEqual(blockRows(view), ['Tiny Model · 4096 B downloaded · verifying']);
  assert.equal(screen(view).lines.join('\n').includes('%'), false);
});

test('T36: the block is gone when the install ends, and the view asks for the fresh row', async () => {
  const started = [];
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const { view, effects } = makeView({
    install: (id, onProgress) => {
      started.push({ id, onProgress });
      return gate;
    },
  });
  open(view, 'local');
  view.handleInput('\r');
  assert.equal(view.state.installing, true);
  assert.equal(started.length, 1);
  assert.equal(started[0].id, 'sd-turbo', 'the seam is asked for the focused row');
  assert.equal(typeof started[0].onProgress, 'function', 'and handed the one way to feed the block');

  started[0].onProgress(progressOf({ label: 'SD-Turbo', receivedBytes: 1024, totalBytes: 2048, overallReceivedBytes: 1024, overallTotalBytes: 2048 }));
  assert.equal(blockRows(view).length, 2, 'the block is drawn while the install runs');

  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(blockRows(view), [], 'and it is gone the moment the install ends');
  assert.equal(view.state.progress, null);
  assert.equal(view.state.installing, false);
  assert.deepEqual(effects, [{ kind: 'refresh', screen: 'local' }], 'the caller mounts the panel again on the same screen');
  assert.deepEqual(legendOf(view), '↑↓ move · enter install/remove · d global · s project · esc back', 'with the list legend back');
});

test('T36: escape cancels the running install, and it is the only key that acts', () => {
  const cancelled = [];
  const { view, effects } = makeView({
    install: () => new Promise(() => {}),
    cancelInstall: () => cancelled.push(true),
  });
  open(view, 'local');
  view.handleInput('\r');
  assert.equal(legendOf(view), 'esc cancel', 'the legend offers the one key that works');

  view.handleInput('d');
  view.handleInput('\u001b[B');
  assert.deepEqual(effects, [], 'no other key writes, moves or closes while the bytes arrive');

  view.handleInput('\u001b');
  assert.deepEqual(cancelled, [true], 'escape aborts the download');
  assert.deepEqual(effects, [], 'the panel stays until the install really ends');
});

// --- S1/S7/S8 (image-ux-fixes): the confirmation page, the model's own scope, the root title ---

// The confirmation the command hands the view for one local row: the same facts the host dialog
// showed, one per line, in the order the confirmation states them.
const CONFIRMATION_LINES = [
  'Download: 6.94 GB',
  'File: sd_xl_base_1.0.safetensors (6.94 GB)',
  'Memory: 8 GB of RAM (estimated, not a measured minimum)',
  'Format: safetensors',
  'Family: stable-diffusion-xl',
  'Focus: general',
  'Licence: CreativeML OpenRAIL++-M',
];
const NOT_INSTALLED_ROW = {
  id: 'sdxl-base-1.0',
  label: 'SDXL Base 1.0',
  installed: false,
  line: 'local · general · SDXL Base 1.0 · not installed · 6.94 GB',
  confirmation: CONFIRMATION_LINES,
};

test('S8: the root title is the panel name alone, and each sub-panel keeps its own count', () => {
  const entry = makeView();
  assert.match(screen(entry.view).rows[0], /^╭─ Image generation ─+ esc ─╮$/, 'no section count on the root panel');

  const external = makeView();
  open(external.view, 'external');
  assert.match(screen(external.view).rows[0], /^╭─ Image generation · 4 providers ─+ esc ─╮$/, 'the provider list keeps its count');

  const local = makeView();
  open(local.view, 'local');
  assert.match(screen(local.view).rows[0], /^╭─ Image generation · 2 local models ─+ esc ─╮$/, 'the local list keeps its own');
});

test('S7/S4: the model header names its own scope and its thinking level, like the provider line', () => {
  const codexRow = (extra) => ({ ...EXTERNAL_ROWS[0], ...extra });

  const project = makeView({
    selectedProvider: 'codex',
    selectedScope: 'project',
    externals: [codexRow({ model: 'gpt-6-astra', effort: 'medium', modelScope: 'project' })],
  });
  assert.equal(screen(project.view).rows[1], 'provider: codex · project');
  assert.equal(screen(project.view).rows[2], 'model: gpt-6-astra · medium · project', 'the model line names its own scope');

  // The provider is the project's and the model the global one: each line names the document it
  // comes from, so a project model stays the project's even when it names the global one.
  const globalModel = makeView({
    selectedProvider: 'codex',
    selectedScope: 'project',
    externals: [codexRow({ model: 'gpt-6-astra', effort: 'medium', modelScope: 'global' })],
  });
  assert.equal(screen(globalModel.view).rows[1], 'provider: codex · project');
  assert.equal(screen(globalModel.view).rows[2], 'model: gpt-6-astra · medium · global');

  // A model that reports no thinking level shows none, and a model nothing is stored for carries no
  // scope either: the provider's own default belongs to no document.
  const silent = makeView({
    selectedProvider: 'openai',
    selectedScope: 'project',
    externals: [
      codexRow(),
      { ...EXTERNAL_ROWS[1], model: 'gpt-image-1', effort: '', modelScope: 'project' },
    ],
  });
  assert.equal(screen(silent.view).rows[2], 'model: gpt-image-1 · project', 'no invented level');

  const unstored = makeView({ selectedProvider: 'codex', externals: [codexRow({ model: 'gpt-6-astra', effort: '', modelScope: '' })] });
  assert.equal(screen(unstored.view).rows[2], 'model: gpt-6-astra', 'the default model of a provider belongs to no document');

  // S7: a local selection has one document for both halves, so the model half names it too.
  const local = makeView({ selectedProvider: 'local:sd-turbo', selectedScope: 'project' });
  assert.equal(screen(local.view).rows[2], 'model: SD-Turbo · project', 'a local selection is its own model, in its own document');
});

test('S1: enter on a model that is not installed shows its confirmation as a page of this panel', () => {
  const installs = [];
  const { view, effects } = makeView({
    screen: 'local',
    locals: [NOT_INSTALLED_ROW],
    install: (id, onProgress, options) => {
      installs.push({ id, options });
      return new Promise(() => {});
    },
  });

  view.handleInput('\r');
  assert.equal(view.state.screen, 'confirm', 'the confirmation is a screen of the same panel, not a second one');
  assert.deepEqual(effects, [], 'no effect leaves: the mounted panel stays the one the person sees');
  assert.deepEqual(installs, [], 'nothing is asked to download before the question is answered');

  const confirmed = screen(view);
  assert.match(confirmed.rows[0], /^╭─ Image generation · Install SDXL Base 1\.0\? ─+ esc ─╮$/, 'the title asks the question');
  assert.deepEqual(listRows(view), CONFIRMATION_LINES.map((line) => `  ${line}`), 'every fact the host dialog showed, in order');
  assert.equal(legendOf(view), 'enter install · esc back', 'the two keys this page offers');

  // escape goes back to the list the person came from, and the page opens again from it.
  view.handleInput('\u001b');
  assert.equal(view.state.screen, 'local', 'escape returns to the local list');
  assert.deepEqual(listRows(view), [`▸ ${NOT_INSTALLED_ROW.line}`], 'the list is back, untouched');
  view.handleInput('\r');
  assert.equal(view.state.screen, 'confirm');

  // enter answers the confirmation: the install runs in this panel, already confirmed.
  view.handleInput('\r');
  assert.equal(view.state.screen, 'local', 'the list is back while the bytes arrive');
  assert.equal(view.state.installing, true, 'the install block belongs to the panel');
  assert.deepEqual(installs, [{ id: 'sdxl-base-1.0', options: { confirmed: true } }], 'the question this page drew is the one answered');
});

test('S1: a row that is already installed still installs on its first enter, with no page of its own', () => {
  const installs = [];
  const { view } = makeView({
    screen: 'local',
    install: (id) => {
      installs.push(id);
      return new Promise(() => {});
    },
  });
  view.handleInput('\r');
  assert.equal(view.state.screen, 'local', 'the removal question is not this view\'s');
  assert.deepEqual(installs, ['sd-turbo'], 'the installed row keeps the seam it had');
});

test('T36: the block fits 80 and 120 columns, and a long component label truncates', () => {
  const { view } = makeView({ screen: 'local', install: () => new Promise(() => {}) });
  view.update(progressOf({ label: 'A very long local model label '.repeat(6) }));

  for (const width of [80, 120]) {
    const { lines } = screen(view, width);
    for (const line of lines) {
      assert.ok([...line].length <= width, `${width}: ${JSON.stringify(line)} is not wider than the frame`);
    }
    const block = blockRows(view, width);
    assert.equal(block.length, 2);
    assert.equal(block[0].endsWith('…'), true, `${width}: the label is cut with an ellipsis, never wrapped`);
  }
  assert.equal(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(screen(view).lines.join('\n')), false, 'no emoji in the block');
});
