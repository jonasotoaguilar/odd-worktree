'use strict';
// tasks-board T3 (S1, S2, S4): the `/tasks` registration — command, key and the
// one session hook — through the real extension load.
//
// Contract under test: `/tasks` is a command with no argument, `alt+t` opens the
// same path (`GENTLE_PI_TASKS_KEY` moves it, a blank override does not), a host
// with no overlay or a directory outside a repository gets one line, opening the
// board writes nothing, and a task pasted into a busy agent moves to In progress
// when the agent's next turn starts with exactly that text.

const { test, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadExtension } = require('./fixtures/load-extension.js');
const board = require('../lib/tasks-board.js');
const store = require('../lib/tasks-board-store.js');

const SHELL_SLOT = Symbol.for('odd-worktree/shell-api/v1');
const NO_UI_LINE = 'tasks: the board needs an interactive session with overlay support';

const savedEnv = { ...process.env };
const scratch = [];
after(() => {
  delete globalThis[SHELL_SLOT];
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  for (const [key, value] of Object.entries(savedEnv)) process.env[key] = value;
  for (const dir of scratch) fs.rmSync(dir, { recursive: true, force: true });
});
afterEach(() => {
  delete globalThis[SHELL_SLOT];
  delete process.env.GENTLE_PI_TASKS_KEY;
});

function installShellApi() {
  globalThis[SHELL_SLOT] = {
    schema: 'odd-worktree/shell-api',
    version: 1,
    registerSection: () => () => {},
    registerRows: () => () => {},
    registerToolDesign: () => () => {},
    createStore: () => ({ get: (key) => (key === 'modules' ? { codegraph: true, worktrees: true } : undefined) }),
    requestRepaint: () => {},
    registerKeymap: () => () => {},
    registerCommands: () => () => {},
    resolveKeymap: () => ({ key: 'alt+p' }),
  };
}

function installHost() {
  const shortcuts = [];
  return { pi: { registerShortcut: (key, options) => shortcuts.push({ key, options }) }, shortcuts };
}

function scratchDir(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  scratch.push(dir);
  return dir;
}

function gitCheckout() {
  const dir = scratchDir('tasks-command-repo-');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

const boardFileOf = (dir) => path.join(dir, '.git', store.BOARD_FILE_NAME);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function load() {
  installShellApi();
  const host = installHost();
  const loaded = await loadExtension(host.pi);
  return { host, loaded };
}

test('/tasks is registered, refuses an argument and says what it does', async () => {
  const { loaded } = await load();
  const command = loaded.commands.get('tasks');
  assert.ok(command, 'the command exists');
  assert.match(command.description, /tasks board/i);
  const notices = [];
  await command.handler('now', { cwd: process.cwd(), ui: { notify: (text, level) => notices.push([level, text]) } });
  assert.deepEqual(notices, [['error', 'Unknown option "now". Use /tasks with no argument.']]);
});

test('alt+t is bound after the other two keys, GENTLE_PI_TASKS_KEY moves it and a blank override does not', async () => {
  const first = await load();
  assert.deepEqual(first.host.shortcuts.map((entry) => entry.key), ['alt+p', 'alt+i', 'alt+t']);

  process.env.GENTLE_PI_TASKS_KEY = 'ctrl+shift+t';
  const moved = await load();
  assert.equal(moved.host.shortcuts.at(-1).key, 'ctrl+shift+t');
  assert.equal(moved.host.shortcuts[0].key, 'alt+p', 'and it moves no other key');

  process.env.GENTLE_PI_TASKS_KEY = '   ';
  const blank = await load();
  assert.equal(blank.host.shortcuts.at(-1).key, 'alt+t');
});

test('a host with no overlay gets one line, from the command and from the key alike', async () => {
  const { host, loaded } = await load();
  const direct = [];
  const keyed = [];
  const ctxTo = (sink) => ({ cwd: process.cwd(), ui: { notify: (text, level) => sink.push([level, text]) } });
  await loaded.commands.get('tasks').handler('', ctxTo(direct));
  await host.shortcuts.at(-1).options.handler(ctxTo(keyed));
  await sleep(50);
  assert.deepEqual(direct, [['info', NO_UI_LINE]]);
  assert.deepEqual(keyed, direct, 'the key runs the command\'s own path');
});

test('outside a repository it says so and opens nothing', async () => {
  const { loaded } = await load();
  const cwd = scratchDir('tasks-command-plain-');
  const notices = [];
  let mounted = 0;
  await loaded.commands.get('tasks').handler('', {
    cwd,
    ui: { notify: (text, level) => notices.push([level, text]), custom: async () => { mounted += 1; } },
  });
  assert.deepEqual(notices, [['info', `not a git repository: ${cwd}; run 'git init' first`]]);
  assert.equal(mounted, 0);
});

test('opening the board writes nothing; the file appears with the first task', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  let mounted = 0;
  await loaded.commands.get('tasks').handler('', {
    cwd: dir,
    sessionManager: { getSessionId: () => 'sess-a', getSessionName: () => undefined },
    ui: { notify: () => {}, custom: async () => { mounted += 1; return null; } },
  });
  assert.equal(mounted, 1);
  assert.equal(fs.existsSync(boardFileOf(dir)), false);
});

test('a bash result that opened a PR closes the one task this session has in progress (S5)', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T' }, 1));
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-pr', now: 2 }));
  const notices = [];
  const ctx = {
    cwd: dir,
    sessionManager: { getSessionId: () => 'sess-pr' },
    ui: { notify: (text, level) => notices.push([level, text]) },
  };
  const handlers = loaded.hooks.filter(([name]) => name === 'tool_result').map(([, handler]) => handler);
  const result = (command, text, isError = false) => ({
    type: 'tool_result', toolName: 'bash', input: { command }, content: [{ type: 'text', text }], isError,
  });
  const fire = async (event) => {
    for (const handler of handlers) handler(event, ctx);
    await sleep(200);
  };
  await fire(result('gh pr view 5', 'https://github.com/o/r/pull/5'));
  await fire(result('gh pr create --fill', 'https://github.com/o/r/pull/6', true));
  assert.equal(store.readBoard(file).board.tasks[0].status, 'in_progress', 'a view and a failed create close nothing');
  await fire(result('git push && gh pr create --fill', 'Creating pull request\n\nhttps://github.com/o/r/pull/7\n'));
  const task = store.readBoard(file).board.tasks[0];
  assert.equal(task.status, 'done');
  assert.equal(task.prNumber, 7);
  assert.match(notices.at(-1)[1], /PR #7/);
});

test('a forked session closes the task its parent owned (D5)', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  const parentFile = path.join(dir, 'parent.jsonl');
  fs.writeFileSync(parentFile, `${JSON.stringify({ type: 'session', id: 'sess-parent' })}\n`);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T' }, 1));
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-parent', now: 2 }));
  const ctx = {
    cwd: dir,
    sessionManager: { getSessionId: () => 'sess-child', getHeader: () => ({ type: 'session', id: 'sess-child', parentSession: parentFile }) },
    ui: { notify: () => {} },
  };
  const handlers = loaded.hooks.filter(([name]) => name === 'tool_result').map(([, handler]) => handler);
  for (const handler of handlers) {
    handler({ type: 'tool_result', toolName: 'bash', input: { command: 'gh pr create --fill' }, content: [{ type: 'text', text: 'https://github.com/o/r/pull/8' }], isError: false }, ctx);
  }
  await sleep(200);
  const task = store.readBoard(file).board.tasks[0];
  assert.equal(task.status, 'done');
  assert.equal(task.prNumber, 8);
  assert.equal(task.sessionId, 'sess-child');
});

test('a task sent to a busy agent is in progress under that session before any turn starts', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));

  const editor = { text: '' };
  const ctx = {
    cwd: dir,
    isIdle: () => false,
    sessionManager: { getSessionId: () => 'sess-busy', getSessionName: () => undefined },
    ui: {
      notify: () => {},
      pasteToEditor: (text) => { editor.text = text; },
      getEditorText: () => editor.text,
      setEditorText: (text) => { editor.text = text; },
      custom: (factory) => new Promise((resolve) => {
        const view = factory({ terminal: { rows: 24 }, requestRender: () => {} }, {}, null, resolve);
        view.handleInput('x');
      }),
    },
  };
  await loaded.commands.get('tasks').handler('', ctx);
  await sleep(50);
  assert.equal(editor.text, 'do the thing');
  const claimed = store.readBoard(file).board.tasks[0];
  assert.equal(claimed.status, 'in_progress', 'the claim lands with the paste, not with a turn');
  assert.equal(claimed.sessionId, 'sess-busy');

  // The turn boundary only forgets the pasted text: whatever the person submits, the
  // card already belongs to this session and its column does not change.
  const handlers = loaded.hooks.filter(([name]) => name === 'before_agent_start').map(([, handler]) => handler);
  const fire = async (prompt) => {
    for (const handler of handlers) handler({ type: 'before_agent_start', messageType: 'user', prompt, systemPrompt: '', systemPromptOptions: {} }, ctx);
    await sleep(150);
  };
  await fire('something else');
  assert.equal(store.readBoard(file).board.tasks[0].status, 'in_progress');
  await fire('do the thing');
  const task = store.readBoard(file).board.tasks[0];
  assert.equal(task.status, 'in_progress');
  assert.equal(task.sessionId, 'sess-busy');
  assert.equal(task.startedAt, claimed.startedAt, 'and no second claim is made');
});

test('returning the pasted card with `<` clears exactly that draft from the input', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const editor = { text: '' };
  const ctx = {
    cwd: dir,
    isIdle: () => false,
    sessionManager: { getSessionId: () => 'sess-busy', getSessionName: () => undefined },
    ui: {
      notify: () => {},
      pasteToEditor: (text) => { editor.text = text; },
      getEditorText: () => editor.text,
      setEditorText: (text) => { editor.text = text; },
      custom: (factory) => new Promise((resolve) => {
        const view = factory({ terminal: { rows: 24 }, requestRender: () => {} }, {}, null, resolve);
        if (store.readBoard(file).board.tasks[0].status === 'backlog') view.handleInput('x');
        else {
          view.handleInput('right');
          view.handleInput('<');
        }
        setTimeout(() => resolve(null), 300);
      }),
    },
  };
  await loaded.commands.get('tasks').handler('', ctx);
  await sleep(50);
  assert.equal(editor.text, 'do the thing', 'the busy paste is in the input');
  await loaded.commands.get('tasks').handler('', ctx);
  await sleep(400);
  assert.equal(editor.text, '', 'the returned card took its own draft back');
  assert.equal(store.readBoard(file).board.tasks[0].status, 'backlog');
});

test('a submitted paste for a card this session no longer owns is warned about (L15)', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const editor = { text: '' };
  const notices = [];
  const ctx = {
    cwd: dir,
    isIdle: () => false,
    sessionManager: { getSessionId: () => 'sess-busy', getSessionName: () => undefined },
    ui: {
      notify: (text, level) => notices.push([level, text]),
      pasteToEditor: (text) => { editor.text = text; },
      getEditorText: () => editor.text,
      setEditorText: (text) => { editor.text = text; },
      custom: (factory) => new Promise((resolve) => {
        const view = factory({ terminal: { rows: 24 }, requestRender: () => {} }, {}, null, resolve);
        view.handleInput('x');
      }),
    },
  };
  await loaded.commands.get('tasks').handler('', ctx);
  await sleep(50);
  assert.equal(editor.text, 'do the thing');
  // The card closes by another hand while the paste stays unsent: this process's
  // slot knows nothing, so the turn boundary is the only warning left.
  await store.updateBoard(file, (current) => board.linkPr(current, 1, 9, 2, { sessionId: 'sess-busy' }));
  const before = fs.readFileSync(file, 'utf8');
  const handlers = loaded.hooks.filter(([name]) => name === 'before_agent_start').map(([, handler]) => handler);
  for (const handler of handlers) handler({ type: 'before_agent_start', messageType: 'user', prompt: 'do the thing', systemPrompt: '', systemPromptOptions: {} }, ctx);
  await sleep(300);
  assert.match(notices.at(-1)[1], /"T"/);
  assert.equal(notices.at(-1)[0], 'warning');
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'the hook changes no card');
});
