'use strict';
// tasks-board T3 (S1, S2, S4, S11, S12): `lib/tasks-panel.js` — the `/tasks`
// command's body: resolve the clone, mount the overlay, hold the form loop.
//
// Contract under test, through a fake `ctx.ui`: no overlay UI or no repository is
// one line and nothing else; `n` and `e` close the card, ask one editor for the
// title and description, save, and reopen on the saved board; `x` sends and
// closes; a change another session writes shows up while the card is open.

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const board = require('../lib/tasks-board.js');
const store = require('../lib/tasks-board-store.js');
const controller = require('../lib/tasks-controller.js');
const { openTasksPanel, NO_UI_LINE } = require('../lib/tasks-panel.js');

const strip = (value) => String(value).replace(/\x1b\[[0-9;]*m/g, '');
const helpers = {
  visibleWidth: (text) => [...strip(text)].length,
  truncateToWidth: (text, width, ellipsis = '…') => {
    const chars = [...String(text)];
    return chars.length > width ? `${chars.slice(0, Math.max(0, width - 1)).join('')}${ellipsis}` : String(text);
  },
  matchesKey: (data, name) => data === name,
  isKeyRelease: () => false,
};

let dir;
let file;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-panel-'));
  file = path.join(dir, 'pi-tasks-board.json');
  controller.clearPendingSend();
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// `scripts` is one function per overlay the panel opens; each receives the mounted
// view and its `done`, and may press keys or settle it.
function harness({ scripts = [], editorAnswers = [], idle = true, identity } = {}) {
  const log = { notices: [], editors: [], sent: [], pasted: [], mounts: 0, screens: [] };
  const queue = scripts.slice();
  const answers = editorAnswers.slice();
  const ctx = {
    cwd: dir,
    isIdle: () => idle,
    sessionManager: { getSessionId: () => 'sess-current', getSessionName: () => 'Current name' },
    ui: {
      notify: (text, level) => log.notices.push({ text, level }),
      editor: async (title, prefill) => {
        log.editors.push({ title, prefill });
        return answers.shift();
      },
      pasteToEditor: (text) => log.pasted.push(text),
      custom: (factory) => new Promise((resolve) => {
        log.mounts += 1;
        const tui = { terminal: { rows: 24 }, requestRender: () => {} };
        const view = factory(tui, { fg: (_r, t) => String(t), bold: (t) => String(t) }, null, resolve);
        const script = queue.shift();
        if (script) {
          log.screens.push(() => view.render(110).map(strip).join('\n'));
          script(view, resolve);
        } else resolve(null);
      }),
    },
  };
  const pi = { sendUserMessage: (text) => log.sent.push(text) };
  const seams = {
    helpers,
    pollMs: 10,
    repoIdentity: async () => {
      if (identity === 'none') throw new Error('not a git repository');
      return { root: dir, commonDir: dir };
    },
    notGitLine: (cwd) => `not a git repository: ${cwd}`,
    terminalRows: () => 24,
    repaint: () => {},
    closeOverlay: (_tui, done) => (value) => done(value),
  };
  return { ctx, pi, seams, log };
}

async function seed(...inputs) {
  for (const input of inputs) await store.updateBoard(file, (current) => board.createTask(current, input, 1));
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tasks = () => store.readBoard(file).board.tasks;

describe('opening', () => {
  test('a host without overlay support gets one line and nothing else', async () => {
    const { ctx, pi, seams, log } = harness();
    delete ctx.ui.custom;
    await openTasksPanel({ ctx, pi, seams });
    assert.deepEqual(log.notices, [{ text: NO_UI_LINE, level: 'info' }]);
  });

  test('outside a git repository it says so and mounts nothing', async () => {
    const { ctx, pi, seams, log } = harness({ identity: 'none' });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.notices[0].text, /not a git repository/);
    assert.equal(log.mounts, 0);
  });

  test('a damaged board is refused with its own line and the file is untouched', async () => {
    fs.writeFileSync(file, '{nope');
    const { ctx, pi, seams, log } = harness();
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(log.notices[0].level, 'error');
    assert.equal(fs.readFileSync(file, 'utf8'), '{nope');
    assert.equal(log.mounts, 0);
  });

  test('esc closes and the panel returns', async () => {
    const { ctx, pi, seams, log } = harness({ scripts: [(view) => view.handleInput('escape')] });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(log.mounts, 1);
  });
});

describe('the form loop', () => {
  test('n asks one editor, saves the task and reopens the card on it', async () => {
    const { ctx, pi, seams, log } = harness({
      editorAnswers: ['Fix login\n\nIt fails on Safari.'],
      scripts: [(view) => view.handleInput('n'), (view) => view.handleInput('escape')],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(log.mounts, 2);
    assert.equal(log.editors.length, 1);
    assert.equal(log.editors[0].prefill, '');
    assert.equal(tasks()[0].title, 'Fix login');
    assert.equal(tasks()[0].description, 'It fails on Safari.');
    assert.match(log.screens[1](), /Fix login/);
  });

  test('cancelling the editor saves nothing and reopens', async () => {
    const { ctx, pi, seams, log } = harness({
      editorAnswers: [undefined],
      scripts: [(view) => view.handleInput('n'), (view) => view.handleInput('escape')],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(tasks().length, 0);
    assert.equal(log.mounts, 2);
  });

  test('e edits the focused backlog task with its text as prefill', async () => {
    await seed({ title: 'Old', description: 'body' });
    const { ctx, pi, seams, log } = harness({
      editorAnswers: ['New title\n\nnew body'],
      scripts: [(view) => view.handleInput('e'), (view) => view.handleInput('escape')],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(log.editors[0].prefill, 'Old\n\nbody');
    assert.equal(tasks()[0].title, 'New title');
  });
});

describe('sending and live changes', () => {
  test('x sends the description to an idle agent, moves the task and closes the card', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const { ctx, pi, seams, log } = harness({ scripts: [(view) => view.handleInput('x')] });
    await openTasksPanel({ ctx, pi, seams });
    assert.deepEqual(log.sent, ['do the thing']);
    assert.equal(log.mounts, 1);
    assert.equal(tasks()[0].status, 'in_progress');
    assert.equal(tasks()[0].sessionId, 'sess-current');
  });

  test('x on a busy agent pastes the text instead', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const { ctx, pi, seams, log } = harness({ idle: false, scripts: [(view) => view.handleInput('x')] });
    await openTasksPanel({ ctx, pi, seams });
    assert.deepEqual(log.pasted, ['do the thing']);
    assert.deepEqual(log.sent, []);
    assert.equal(tasks()[0].status, 'backlog');
  });

  test('a manual move repaints the card from the saved board and keeps it open', async () => {
    await seed({ title: 'T' });
    const { ctx, pi, seams, log } = harness({
      scripts: [async (view, done) => {
        view.handleInput('>');
        await sleep(40);
        log.after = view.render(110).map(strip).join('\n');
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(tasks()[0].status, 'in_progress');
    assert.match(log.after, /In progress \(1\)/);
  });

  test('a change another session writes shows up while the card is open', async () => {
    await seed({ title: 'First' });
    const { ctx, pi, seams, log } = harness({
      scripts: [async (view, done) => {
        await store.updateBoard(file, (current) => board.createTask(current, { title: 'From elsewhere' }, 2));
        await sleep(80);
        log.after = view.render(110).map(strip).join('\n');
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.after, /From elsewhere/);
  });
});
