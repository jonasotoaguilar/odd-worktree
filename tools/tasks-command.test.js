'use strict';
// tasks-board T3 (S1, S2, S4): the `/tasks` registration — command, key and the
// one session hook — through the real extension load.
//
// Contract under test: `/tasks` is a command with no argument, `alt+t` opens the
// same path (`GENTLE_PI_TASKS_KEY` moves it, a blank override does not), a host
// with no overlay or a directory outside a repository gets one line, opening the
// board writes nothing, and a task sent to a busy agent is claimed at once and
// QUEUED as the host's follow-up (never pasted into the input), with the marker
// that keeps the card from going back cleared by the host boundary that proves the
// queue is empty.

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
  const delivered = [];
  return {
    pi: {
      registerShortcut: (key, options) => shortcuts.push({ key, options }),
      sendUserMessage: (text, options) => delivered.push({ text, options }),
    },
    shortcuts,
    delivered,
  };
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

test('a task sent to a busy agent is claimed and queued as a follow-up, never pasted (D18)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));

  const pasted = [];
  const ctx = {
    cwd: dir,
    isIdle: () => false,
    sessionManager: { getSessionId: () => 'sess-busy', getSessionName: () => undefined },
    ui: {
      notify: () => {},
      pasteToEditor: (text) => pasted.push(text),
      custom: (factory) => new Promise((resolve) => {
        const view = factory({ terminal: { rows: 24 }, requestRender: () => {} }, {}, null, resolve);
        view.handleInput('x');
      }),
    },
  };
  await loaded.commands.get('tasks').handler('', ctx);
  await sleep(50);
  const controller = require('../lib/tasks-controller.js');
  assert.deepEqual(host.delivered, [{ text: 'do the thing', options: { deliverAs: 'followUp' } }], 'the description waits for the current work to finish');
  assert.deepEqual(pasted, [], 'nothing is ever written to the input');
  const claimed = store.readBoard(file).board.tasks[0];
  assert.equal(claimed.status, 'in_progress', 'the claim lands with the queue, not with a turn');
  assert.equal(claimed.sessionId, 'sess-busy');
  assert.equal(controller.isQueued(1), true);
});

test('the queued card becomes returnable when the delivered message starts with nothing pending (D18)', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  const controller = require('../lib/tasks-controller.js');
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const ctx = {
    cwd: dir,
    isIdle: () => false,
    hasPendingMessages: () => true,
    sessionManager: { getSessionId: () => 'sess-busy', getSessionName: () => undefined },
    ui: {
      notify: () => {},
      custom: (factory) => new Promise((resolve) => {
        const view = factory({ terminal: { rows: 24 }, requestRender: () => {} }, {}, null, resolve);
        view.handleInput('x');
      }),
    },
  };
  await loaded.commands.get('tasks').handler('', ctx);
  await sleep(50);
  assert.equal(controller.isQueued(1), true);
  const handlers = loaded.hooks.filter(([name]) => name === 'message_start').map(([, handler]) => handler);
  // A user message while the follow-up is still queued proves nothing: another message
  // may have started the run and ours is still waiting.
  const userMessage = { type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'anything' }] } };
  for (const handler of handlers) handler(userMessage, ctx);
  await sleep(50);
  assert.equal(controller.isQueued(1), true, 'still queued, so still not returnable');
  // The follow-up itself starts and nothing else is pending: the queue is empty.
  const drained = { ...ctx, hasPendingMessages: () => false };
  for (const handler of handlers) handler(userMessage, drained);
  await sleep(50);
  assert.equal(controller.isQueued(1), false);
  assert.equal(store.readBoard(file).board.tasks[0].status, 'in_progress', 'the card keeps its owner');
});

test('a run that ends with nothing pending clears every queued marker, so no card can stay stuck (D18)', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  const controller = require('../lib/tasks-controller.js');
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const ctx = {
    cwd: dir,
    isIdle: () => false,
    sessionManager: { getSessionId: () => 'sess-busy', getSessionName: () => undefined },
    ui: {
      notify: () => {},
      custom: (factory) => new Promise((resolve) => {
        const view = factory({ terminal: { rows: 24 }, requestRender: () => {} }, {}, null, resolve);
        view.handleInput('x');
      }),
    },
  };
  await loaded.commands.get('tasks').handler('', ctx);
  await sleep(50);
  assert.equal(controller.isQueued(1), true);
  const handlers = loaded.hooks.filter(([name]) => name === 'agent_end').map(([, handler]) => handler);
  for (const handler of handlers) handler({ type: 'agent_end', messages: [] }, { ...ctx, isIdle: () => true, hasPendingMessages: () => false });
  await sleep(50);
  assert.equal(controller.isQueued(1), false, 'a session that settled has no queue left to protect');
  assert.equal(store.readBoard(file).board.tasks[0].status, 'in_progress');
});

