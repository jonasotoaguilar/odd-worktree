'use strict';
// T4 (S4/S6): the `read` pane of the FILE CARD is painted by the host's own highlighter on a live
// session. The highlighter crosses a process-wide slot filled by this package's own wiring, so every
// case here starts from the EMPTY slot, loads the extension the way Pi loads it (each entry as its own
// module instance, through the shared fixture), and reads the rows the registered card actually draws
// for a `read` of a `.ts` file. No seam is injected: the slot has to fill itself, from an empty
// process, with the host package the running host is launching from.
//
// Why the launcher: a plugin's install carries no Pi packages, so `import("@earendil-works/pi-coding-agent")`
// from it fails and every pane is drawn in the theme's plain `text` role. The host package is installed
// where Pi runs from, so `fixtures/fake-host` installs it there and points `process.argv[1]` at it.
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { afterEach, test } = require('node:test');

const fixture = require('../fixtures/load-extension.ts');
const { installFakeHost } = require('./fixtures/fake-host.ts');
const { setCardMetricsOverride } = require('../../lib/extension-support/card-metrics.ts');

const SHELL_API_SLOT = Symbol.for('odd-worktree/shell-api/v1');
const DESIGN_SEAM_SLOT = Symbol.for('odd-worktree/diff-design-seam/v1');
const API = require.resolve('../../lib/shell-api/api.ts');

const ANSI = /\x1b\[[0-9;]*m/g;
const stripAnsi = (value) => String(value).replace(ANSI, '');
const chars = (value) => [...stripAnsi(value)];

// The text seam a host supplies (plain ASCII, one column per character), injected through the same
// process-wide slot every card reads: the host's own TUI package is not installed here.
const metrics = {
  visibleWidth: (value) => chars(value).length,
  truncateToWidth(value, width, ellipsis = '') {
    if (width <= 0) return '';
    if (chars(value).length <= width) return value;
    const tail = ellipsis ?? '';
    return chars(value).slice(0, Math.max(0, width - [...tail].length)).join('') + tail;
  },
  wrapTextWithAnsi(value) {
    return String(value).split('\n');
  },
};

// The theme a real session paints with is the host's live one; here every role is the text itself, so
// the only colour in a row is what the highlighter put there.
const plainTheme = { fg: (_role, value) => value };

// The rest of the resolver chain for these tools: Pi's own read rows, which the card forwards when it
// does not draw. A `default` shell, because that is where a live `read` gets its body.
const CHAIN = {
  renderShell: 'default',
  renderCall: () => ({ render: () => ['≡ read src/app.ts'], invalidate() {} }),
  renderResult: () => ({ render: () => ['native read body'], invalidate() {} }),
};

const SOURCE = ['const a: number = 1;', 'const b: number = 2;', 'export const c = b;'].join('\n');
// A file whose language the host's own mapper does not know: the pane is the same, drawn plain.
const SOURCE_MIXED = ['def main():', '    return 1', 'main()'].join('\n');
const ARGS = { path: 'src/app.ts', offset: 4, limit: 3 };

const drain = () => new Promise((resolve) => setTimeout(resolve, 5));

/** The seam the extension filled, waited for: the wiring resolves it asynchronously at registration. */
async function filledSeam() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const slot = globalThis[DESIGN_SEAM_SLOT];
    if (slot && typeof slot.current?.highlight === 'function' && typeof slot.current?.languageForPath === 'function') {
      return slot.current;
    }
    await drain();
  }
  return globalThis[DESIGN_SEAM_SLOT]?.current;
}

/** Every row every registered card drew for one `read`, through the host's own render arguments. */
function readRows(registered) {
  const rows = [];
  for (const resolver of registered) {
    let slots;
    try {
      slots = resolver('read', () => CHAIN);
    } catch {
      continue;
    }
    if (!slots || typeof slots.renderResult !== 'function') continue;
    const drawn = slots.renderResult(
      { content: [{ type: 'text', text: SOURCE }] },
      { expanded: true },
      plainTheme,
      { args: ARGS, expanded: true, isPartial: false, state: {}, durationMs: 7 },
    );
    const rendered = typeof drawn?.render === 'function' ? drawn.render(60) : [];
    for (const row of rendered) if (typeof row === 'string') rows.push(row);
  }
  return rows;
}

const gutterRows = (rows) => rows.filter((row) => / \d+ │ /u.test(stripAnsi(row)));

afterEach(() => {
  delete globalThis[DESIGN_SEAM_SLOT];
  delete globalThis[SHELL_API_SLOT];
  setCardMetricsOverride(undefined);
});

test('S4/S6: a read pane from an EMPTY slot wears the host highlighter, escapes and all', async () => {
  const host = installFakeHost();
  delete globalThis[DESIGN_SEAM_SLOT];
  setCardMetricsOverride(metrics);
  // The shell API this package publishes itself, with a release that can take the `file` line: the
  // FILE CARD's selection for a plain read comes from that line, so a live session needs it too.
  const api = await import(pathToFileURL(API).href);
  const published = api.publishShellApi();
  assert.equal(globalThis[SHELL_API_SLOT], published, 'the published shell API is on its slot');
  published.createStore('bridge-tool-designs').set('selections', { $lines: { file: 'odd-worktree.file' } });
  try {
    const registered = [];
    await fixture.loadExtension({ registerToolRenderer: (resolver) => registered.push(resolver) });

    const seam = await filledSeam();
    assert.equal(typeof seam?.highlight, 'function', 'the extension filled the highlighter slot on its own');
    assert.deepEqual(
      seam.languageForPath('src/app.ts'),
      'typescript',
      'and the language mapper is the host package\'s, not a second copy',
    );
    assert.deepEqual(seam.highlight('const a = 1;', 'typescript'), ['\u001b[36mconst a = 1;\u001b[39m'], 'which paints');
    assert.equal(seam.highlight('const a = 1;', undefined), undefined, 'and refuses a uniform tone as syntax colour');

    const rows = readRows(registered);
    const pane = gutterRows(rows);
    assert.equal(pane.length, 3, `exactly one card drew the numbered pane: ${JSON.stringify(rows.map(stripAnsi))}`);
    assert.equal(pane[0].includes('\u001b[36mconst a: number = 1;\u001b[39m'), true, `the first line is painted: ${JSON.stringify(pane[0])}`);
    assert.equal(pane[1].includes('\u001b[36mconst b: number = 2;\u001b[39m'), true, `the second line is painted: ${JSON.stringify(pane[1])}`);
    assert.equal(pane[2].includes('\u001b[36mexport const c = b;\u001b[39m'), true, `the third line is painted: ${JSON.stringify(pane[2])}`);
    // The pane is still the card's own drawing: the gutter is numbered from the call's `offset`, and
    // the rows are as wide as the host asked for.
    assert.match(stripAnsi(pane[0]), /^│ +4 │ /u, `the gutter numbers from the read's offset: ${stripAnsi(pane[0])}`);
    for (const row of pane) assert.equal(metrics.visibleWidth(row), 60, `"${stripAnsi(row)}" overflows the host's width`);
  } finally {
    host.restore();
  }
});

test('S4: a path the host names no language for keeps the same pane, drawn plain', async () => {
  // The seam answers `undefined` for a language Pi has no grammar for — its own highlighter paints that
  // exactly like no language at all, and a uniform tone is not syntax colour. The card then draws the
  // SAME rows in the theme's `text` role: nothing is lost and no colour is invented.
  const host = installFakeHost();
  delete globalThis[DESIGN_SEAM_SLOT];
  setCardMetricsOverride(metrics);
  const api = await import(pathToFileURL(API).href);
  api.publishShellApi().createStore('bridge-tool-designs').set('selections', { $lines: { file: 'odd-worktree.file' } });
  try {
    const registered = [];
    await fixture.loadExtension({ registerToolRenderer: (resolver) => registered.push(resolver) });
    const seam = await filledSeam();
    assert.equal(typeof seam?.highlight, 'function', 'the host highlighter did resolve');
    assert.equal(seam.languageForPath('src/app.py'), undefined, 'and this path names no language it knows');

    const rows = [];
    for (const resolver of registered) {
      const slots = resolver('read', () => CHAIN);
      if (!slots || typeof slots.renderResult !== 'function') continue;
      const drawn = slots.renderResult(
        { content: [{ type: 'text', text: SOURCE_MIXED }] },
        { expanded: true },
        plainTheme,
        { args: { path: 'src/app.py' }, expanded: true, isPartial: false, state: {}, durationMs: 7 },
      );
      for (const row of typeof drawn?.render === 'function' ? drawn.render(60) : []) if (typeof row === 'string') rows.push(row);
    }
    const pane = gutterRows(rows);
    assert.equal(pane.length, 3, `the pane is still drawn: ${JSON.stringify(rows.map(stripAnsi))}`);
    assert.equal(pane[0].includes('\u001b['), false, `and it is plain: ${JSON.stringify(pane[0])}`);
    assert.match(stripAnsi(pane[0]), /^│ +1 │ def main\(\):/u, 'with the same gutter and the same code');
  } finally {
    host.restore();
  }
});
