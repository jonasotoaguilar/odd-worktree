'use strict';
// The package's own settings panel: ONE in-TUI view over the rows this package's providers
// contribute, so every page it registers can be drawn with or without a host.
//
// The panel is a pure view. Rows go in; lines come out; a key applies a value through the ROW'S OWN
// action, which is exactly what the host's customize menu does with the same row object. Nothing here
// writes a store of its own, and `esc` closes through `done`.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createSettingsPanel } = require('../../lib/settings/settings-panel.ts');

// The raw bytes the host's component contract delivers, so no injected matcher is needed.
const KEY = {
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  tab: '\t',
  shiftTab: '\x1b[Z',
  enter: '\r',
  escape: '\x1b',
  ctrlC: '\x03',
};

function visibleWidth(text) {
  return [...String(text).replace(/\x1b\[[0-9;]*m/g, '')].length;
}

/** The rendered lines, each asserted to be exactly the requested width. */
function lines(view, width = 60) {
  const rendered = view.render(width);
  assert.ok(rendered.length > 0, 'the panel draws something');
  for (const line of rendered) {
    assert.equal(visibleWidth(line), width, `line is not ${width} wide: ${JSON.stringify(line)}`);
  }
  return rendered.map((line) => String(line).replace(/\x1b\[[0-9;]*m/g, ''));
}

function text(view, width = 60) {
  return lines(view, width).join('\n');
}

/** One toggle line: consecutive rows sharing `choice.setting`, exactly what a provider returns. */
function toggle({ category, setting, label, values, read, write, defer = true, action }: any) {
  return values.map((value) => ({
    category,
    label,
    choice: {
      setting,
      value,
      ...(defer ? { applyOnMove: false } : {}),
      current: () => read() === value,
    },
    preview: () => ({ title: `${setting} ${value}`, sample: `preview of ${setting} ${value}` }),
    action: action === undefined ? () => write(value) : () => action(value),
  }));
}

/** A button row: a label and an action, no choice. */
function button({ category, label, action, sample = 'nothing to choose' }) {
  return {
    category,
    label,
    preview: () => ({ title: label, sample }),
    action,
  };
}

/** The package's own pages, shaped like the providers' rows: Tools, Alert and Cards. */
function packageRows(store) {
  return [
    ...toggle({
      category: 'Tools',
      setting: 'Codegraph+',
      label: 'Codegraph+',
      values: ['Off', 'On'],
      read: () => store.modules['Codegraph+'],
      write: (value) => {
        store.modules['Codegraph+'] = value;
      },
    }),
    ...toggle({
      category: 'Tools',
      setting: 'Worktrees+',
      label: 'Worktrees+',
      values: ['Off', 'On'],
      read: () => store.modules['Worktrees+'],
      write: (value) => {
        store.modules['Worktrees+'] = value;
      },
    }),
    button({
      category: 'Alert',
      label: 'Refresh alerts',
      action: () => store.refreshed.push('alerts'),
    }),
    ...toggle({
      category: 'Cards',
      setting: 'Card style',
      label: 'Card style',
      values: ['float', 'neon'],
      read: () => store.style,
      write: (value) => {
        store.style = value;
      },
    }),
  ];
}

function freshStore() {
  return { modules: { 'Codegraph+': 'Off', 'Worktrees+': 'Off' }, style: 'float', refreshed: [] };
}

// ---------------------------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------------------------

test('the pages are the rows’ categories, in their own order, and one page is drawn at a time', () => {
  const store = freshStore();
  const view = createSettingsPanel({ rows: () => packageRows(store) });

  const tools = text(view);
  assert.match(tools, /\[Tools\] · Alert · Cards/, 'the strip names every page and marks the active one');
  assert.match(tools, /❯ Codegraph\+/, 'the active page draws its own rows, the first one focused');
  assert.match(tools, /  Worktrees\+/);
  assert.doesNotMatch(tools, /Refresh alerts/, 'another page’s rows are not drawn');

  view.handleInput(KEY.tab);
  assert.match(text(view), /\[Alert\]/, 'tab moves to the next page');
  assert.match(text(view), /❯ Refresh alerts/);

  view.handleInput(KEY.tab);
  assert.match(text(view), /\[Cards\]/);
  assert.match(text(view), /❯ Card style/);

  view.handleInput(KEY.tab);
  assert.match(text(view), /\[Cards\]/, 'the last page is the end of the strip: tab does not wrap around');

  view.handleInput(KEY.shiftTab);
  view.handleInput(KEY.shiftTab);
  assert.match(text(view), /\[Tools\]/, 'shift+tab walks back');
  view.handleInput(KEY.shiftTab);
  assert.match(text(view), /\[Tools\]/, 'and the first page is the other end');
});

test('a row that is hidden, or whose visible() throws, is not drawn', () => {
  const store = freshStore();
  const rows = packageRows(store);
  rows[1] = { ...rows[1], visible: () => false };
  const withoutSibling = createSettingsPanel({ rows: () => rows });
  assert.match(text(withoutSibling), /❯ Codegraph\+  ›● Off/, 'the value that is visible still draws its line');
  assert.doesNotMatch(
    lines(withoutSibling).find((line) => line.includes('❯ Codegraph+')),
    /On/,
    'and the hidden value adds nothing to it',
  );

  // A line whose every value fails closed is not a line at all: hidden rows and throwing ones alike.
  const allHidden = packageRows(store);
  allHidden[2] = { ...allHidden[2], visible: () => false };
  allHidden[3] = { ...allHidden[3], visible: () => {
    throw new Error('hostile');
  } };
  assert.doesNotMatch(text(createSettingsPanel({ rows: () => allHidden })), /Worktrees\+/, 'no line and no page of its own');
});

// ---------------------------------------------------------------------------------------------
// Movement
// ---------------------------------------------------------------------------------------------

test('↓/↑ move the row cursor and ←/→ the value cursor, and moving applies nothing', () => {
  const store = freshStore();
  const applied = [];
  const rows = packageRows(store).map((row) => ({
    ...row,
    action: row.choice === undefined ? row.action : () => applied.push(row.choice.value),
  }));
  const view = createSettingsPanel({ rows: () => rows });

  assert.match(text(view), /❯ Codegraph\+/, 'the first row of the page starts focused');
  view.handleInput(KEY.down);
  assert.match(text(view), /❯ Worktrees\+/);
  assert.doesNotMatch(text(view), /❯ Codegraph\+/);
  view.handleInput(KEY.down);
  assert.match(text(view), /❯ Worktrees\+/, 'the last row is the end of the page');
  view.handleInput(KEY.up);
  view.handleInput(KEY.up);
  assert.match(text(view), /❯ Codegraph\+/, 'and the first row is the other end');

  assert.match(text(view), /● Off/, 'the current value is drawn as the current one');
  view.handleInput(KEY.right);
  assert.match(text(view), /›○ On/, '←/→ moves the cursor inside the line');
  assert.deepEqual(applied, [], 'and no value is applied by moving: every row defers to Enter');
  assert.equal(store.modules['Codegraph+'], 'Off', 'the store is untouched');
});

test('a value the row does not defer on is applied by the move itself, like the host', () => {
  const applied = [];
  const rows = toggle({
    category: 'Layout',
    setting: 'Layout',
    label: 'Layout',
    values: ['left', 'right'],
    read: () => 'left',
    write: (value) => applied.push(value),
    defer: false,
  });
  const view = createSettingsPanel({ rows: () => rows });
  view.handleInput(KEY.right);
  assert.deepEqual(applied, ['right'], 'the host applies on the move unless the row sets applyOnMove: false');
  assert.match(text(view), /›○ right/);
});

// ---------------------------------------------------------------------------------------------
// Applying
// ---------------------------------------------------------------------------------------------

test('enter applies the focused value through the row’s own action, and the next render shows it', () => {
  const store = freshStore();
  const view = createSettingsPanel({ rows: () => packageRows(store) });

  view.handleInput(KEY.right);
  view.handleInput(KEY.enter);
  assert.equal(store.modules['Codegraph+'], 'On', 'the row’s action did the write');

  const after = text(view);
  assert.match(after, /● On/, 'the next render reads current() again');
  assert.match(after, /○ Off/);
  // The action ran ONCE, so a repaint cannot apply a value twice.
  assert.equal(store.modules['Codegraph+'], 'On');
});

test('a throwing action is contained and reported in one line, and the panel keeps working', () => {
  const store = freshStore();
  const rows = packageRows(store);
  rows[1] = {
    ...rows[1],
    action: () => {
      throw new Error('boom');
    },
  };
  const view = createSettingsPanel({ rows: () => rows });

  view.handleInput(KEY.right);
  view.handleInput(KEY.enter);
  const failed = lines(view).filter((line) => line.includes('boom'));
  assert.equal(failed.length, 1, `one line reports the failure:\n${text(view)}`);
  assert.match(failed[0], /Codegraph\+/, 'and the line names the row it came from');

  view.handleInput(KEY.down);
  view.handleInput(KEY.right);
  view.handleInput(KEY.enter);
  assert.equal(store.modules['Worktrees+'], 'On', 'the next row still applies');
  assert.equal(lines(view).filter((line) => line.includes('boom')).length, 0, 'and the report is gone');
});

test('an action that only returns a rejected promise is contained too', async () => {
  const store = freshStore();
  const rows = packageRows(store);
  rows[1] = { ...rows[1], action: () => Promise.reject(new Error('refused')) };
  const view = createSettingsPanel({ rows: () => rows });

  view.handleInput(KEY.right);
  view.handleInput(KEY.enter);
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  assert.equal(lines(view).filter((line) => line.includes('refused')).length, 1, text(view));
});

test('the focused row’s preview is drawn in one line, so a read-only value says what it does', () => {
  const store = freshStore();
  const rows = packageRows(store);
  rows[0] = { ...rows[0], preview: () => ({ title: 'Codegraph+ Off', sample: 'changed in the host’s Customize' }) };
  const view = createSettingsPanel({ rows: () => rows });
  assert.match(text(view), /changed in the host’s Customize/);
});

// ---------------------------------------------------------------------------------------------
// Closing and robustness
// ---------------------------------------------------------------------------------------------

test('esc and ctrl+c close through done(null), exactly once', () => {
  for (const key of [KEY.escape, KEY.ctrlC]) {
    const closed = [];
    const view = createSettingsPanel({ rows: () => packageRows(freshStore()), done: (value) => closed.push(value) });
    view.handleInput(key);
    assert.deepEqual(closed, [null], `${JSON.stringify(key)} closes the panel`);
    view.handleInput(key);
    view.handleInput(KEY.enter);
    assert.deepEqual(closed, [null], 'a closed panel answers nothing else');
  }
});

test('a row source that throws draws an empty panel instead of failing the command', () => {
  const view = createSettingsPanel({
    rows: () => {
      throw new Error('no rows today');
    },
  });
  const drawn = text(view);
  assert.match(drawn, /no pages/, 'the panel says it has no page to draw');
  view.handleInput(KEY.enter);
  view.handleInput(KEY.down);
  assert.match(text(view), /no pages/, 'and every key is harmless');
});

test('the rows are built once, when the panel opens, and never again per frame', () => {
  const store = freshStore();
  let builds = 0;
  const view = createSettingsPanel({
    rows: () => {
      builds += 1;
      return packageRows(store);
    },
  });
  view.render(60);
  view.handleInput(KEY.down);
  view.render(60);
  assert.equal(builds, 1, 'a repaint reads the rows it already has');
});

test('every line stays inside the width it is given, however long the labels are', () => {
  const store = freshStore();
  const rows = packageRows(store);
  rows[0] = { ...rows[0], label: 'A row name that is far longer than the panel is wide' };
  const view = createSettingsPanel({ rows: () => rows });
  for (const width of [12, 24, 40]) {
    const rendered = view.render(width);
    assert.ok(rendered.length > 0);
    for (const line of rendered) {
      assert.equal(visibleWidth(line), width);
    }
  }
});
