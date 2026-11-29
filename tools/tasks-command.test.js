'use strict';
// tasks-board T3 (S1, S2, S4), T10 (D19, D20): the `/tasks` registration — command, key,
// PR capture — the `input` hook that verifies a claim when the text is CONSUMED, and the
// queue markers that guard the in-queue window, all through the real extension load.
//
// Contract under test: `/tasks` is a command with no argument, `alt+t` opens the
// same path (`GENTLE_PI_TASKS_KEY` moves it, a blank override does not), a host
// with no overlay or a directory outside a repository gets one line, opening the
// board writes nothing, and a task sent to a busy agent is claimed at once and
// QUEUED as the host's follow-up (never pasted into the input) carrying its claim
// tag. The `input` hook decides a CONSUMED tagged text: it starts a turn only
// while the journal still holds that claim under this exact session, the host giving
// the same text back (a dequeued follow-up restored into the editor) is swallowed
// with one notice, and untagged text is never touched. The hook never appends. The
// markers cover the window the hook cannot see — a follow-up the host drains with no
// `input` event — so `<` is refused while it waits and offered again at the boundaries
// that prove the queue empty.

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

// The host double: as many shortcuts as the extension binds, the messages whose turn
// actually started, and the two arrays the `input` hook's veto leaves behind.
function installHost() {
  const surface = { shortcuts: [], delivered: [], swallowed: [], inputHooks: [], sessionCtx: null, beforeSend: null };
  surface.pi = {
    registerShortcut: (key, options) => surface.shortcuts.push({ key, options }),
    // The host's own order (`AgentSession._preparePrompt`): the `input` handlers run
    // BEFORE the message is queued or starts a turn, they are awaited, and a `handled`
    // result swallows it — so a test sees the real veto, not a stub. `beforeSend` is the
    // gap between the board's last check and this call, where another session writes.
    sendUserMessage: async (text, options) => {
      if (typeof surface.beforeSend === 'function') await surface.beforeSend(text, options);
      const ctx = surface.sessionCtx || { cwd: process.cwd(), ui: { notify: () => {} } };
      for (const [name, handler] of surface.inputHooks) {
        if (name !== 'input') continue;
        let verdict;
        try {
          verdict = await handler({ type: 'input', text, source: 'extension', streamingBehavior: options && options.deliverAs }, ctx);
        } catch {
          verdict = undefined; // the host's runner reports a throwing handler and passes it through
        }
        if (verdict && verdict.action === 'handled') {
          surface.swallowed.push({ text, options });
          return;
        }
      }
      surface.delivered.push({ text, options });
    },
  };
  return surface;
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
  host.inputHooks = loaded.hooks;
  return { host, loaded };
}

// What the host does with text a person submits: every `input` handler runs, in order,
// and the first `handled` stops it. `source`/`streamingBehavior` are the host's own
// readings ("interactive", undefined when idle).
async function submit(loaded, ctx, text, extra = {}) {
  for (const [name, handler] of loaded.hooks) {
    if (name !== 'input') continue;
    const verdict = await handler({ type: 'input', text, source: 'interactive', streamingBehavior: undefined, ...extra }, ctx);
    if (verdict && verdict.action === 'handled') return 'handled';
  }
  return 'continue';
}

const until = async (check) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return;
    await sleep(10);
  }
  throw new Error('the condition never held');
};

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

// D19/D20: one session's panel, as the host hands it to `/tasks`. `keys` are pressed on
// the card it mounts, in order, which is how a person sends, moves or returns a task.
// `pending` is the host's own reading of its queue, mutated by a test that drains it.
function sessionOf(dir, sessionId, host, isIdle, pending = false) {
  const notices = [];
  const state = { pending };
  const ctx = {
    cwd: dir,
    isIdle,
    hasPendingMessages: () => state.pending,
    sessionManager: { getSessionId: () => sessionId, getSessionName: () => undefined },
    ui: { notify: (text, level) => notices.push([level, text]) },
  };
  host.sessionCtx = ctx;
  return { ctx, notices, state };
}

// The lifecycle boundaries the extension itself registers: a user message starting with
// nothing pending and a run ending with nothing pending are the host's positive reading
// that its queue is EMPTY (D20).
async function fire(loaded, name, event, ctx) {
  let ran = 0;
  for (const [hook, handler] of loaded.hooks) {
    if (hook !== name) continue;
    ran += 1;
    await handler(event, ctx);
  }
  assert.ok(ran > 0, `the extension registers ${name}`);
}

// Press `keys` on the mounted card, wait for the effect the key promises (a send closes
// the board by itself; a move does not), and then close the board the way `esc` does, so
// the panel returns. A key whose effect never lands fails here instead of hanging.
async function press(loaded, host, ctx, keys, landed = () => host.delivered.length + host.swallowed.length > 0) {
  let settle = null;
  ctx.ui.custom = (factory) => new Promise((resolve) => {
    settle = resolve;
    const view = factory({ terminal: { rows: 24 }, requestRender: () => {} }, {}, null, resolve);
    for (const key of keys) view.handleInput(key);
  });
  host.sessionCtx = ctx;
  const running = Promise.resolve(loaded.commands.get('tasks').handler('', ctx));
  for (let attempt = 0; landed() !== true; attempt += 1) {
    if (attempt > 200) throw new Error(`the key ${JSON.stringify(keys)} never landed`);
    await sleep(10);
  }
  if (settle !== null) settle(null);
  await running;
}

// Mount one session's board WITHOUT pressing anything, so a test can hold two boards open
// on the same card and let them race on the journal.
async function mount(loaded, host, ctx) {
  let factory = null;
  let settle = null;
  ctx.ui.custom = (build) => new Promise((resolve) => {
    settle = resolve;
    factory = build;
  });
  host.sessionCtx = ctx;
  const running = Promise.resolve(loaded.commands.get('tasks').handler('', ctx));
  for (let attempt = 0; factory === null; attempt += 1) {
    if (attempt > 200) throw new Error('the board never mounted');
    await sleep(5);
  }
  const view = factory({ terminal: { rows: 24 }, requestRender: () => {} }, {}, null, settle);
  return { view, settle: (value) => settle(value), running };
}

const claimLine = (text) => String(text).split('\n')[0];
const tasksOf = (file) => store.readBoard(file).board.tasks;

test('a task sent to a busy agent is claimed and queued with its claim tag, never pasted (D18, D19)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));

  const pasted = [];
  const { ctx } = sessionOf(dir, 'sess-busy', host, () => false);
  ctx.ui.pasteToEditor = (text) => pasted.push(text);
  await press(loaded, host, ctx, ['x']);
  assert.equal(host.delivered.length, 1, 'the hook lets the board\'s own text through');
  assert.deepEqual(host.delivered[0].options, { deliverAs: 'followUp' }, 'the description waits for the current work to finish');
  // The claim the text was produced for, on its own first line: that is what lets the
  // board verify the text again wherever the host puts it (D19).
  assert.match(claimLine(host.delivered[0].text), /^\[tasks #1 - claim \d+-sess-bus\]$/);
  assert.equal(host.delivered[0].text.split('\n')[1], '');
  assert.deepEqual(host.delivered[0].text.split('\n').slice(2), ['do the thing']);
  assert.deepEqual(pasted, [], 'nothing is ever written to the input');
  const claimed = tasksOf(file)[0];
  assert.equal(claimed.status, 'in_progress', 'the claim lands with the queue, not with a turn');
  assert.equal(claimed.sessionId, 'sess-busy');
});

test('interplay 1: `<` is refused while the follow-up waits, B is refused at the claim, and only A\'s agent receives it (D20)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  // B's board is open on the card while it is still Backlog: that stale snapshot is the
  // race the journal has to decide.
  const b = sessionOf(dir, 'sess-b', host, () => true);
  const bBoard = await mount(loaded, host, b.ctx);

  const a = sessionOf(dir, 'sess-a', host, () => false);
  await press(loaded, host, a.ctx, ['x']);
  assert.equal(host.delivered.length, 1, 'A queued its follow-up');
  // `<`: the message already sits in the host queue and cannot be withdrawn, so the card
  // may not go back while it waits.
  const before = fs.readFileSync(file, 'utf8');
  const seen = a.notices.length;
  await press(loaded, host, a.ctx, ['right', '<'], () => a.notices.length > seen);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'the refusal appends nothing');
  assert.equal(tasksOf(file)[0].status, 'in_progress');
  assert.deepEqual(a.notices.at(-1), ['info', 'tasks: "T" is queued for the agent: it will run when the current work finishes']);

  // B sends from that stale board: the journal refuses it because A owns the card now.
  host.sessionCtx = b.ctx;
  bBoard.view.handleInput('x');
  await until(() => b.notices.length > 0);
  bBoard.settle(null);
  await bBoard.running;
  assert.equal(host.delivered.length, 1, 'B never reaches an agent');
  assert.equal(host.swallowed.length, 0, 'and there was nothing for the hook to swallow');
  assert.equal(b.notices.at(-1)[0], 'error');
  assert.equal(tasksOf(file)[0].sessionId, 'sess-a', 'A\'s agent is the one the task reached');

  // The queue drains: the run ends with nothing pending, which is the host's own proof.
  // The card is returnable again, with no refusal the second time.
  await fire(loaded, 'agent_end', { type: 'agent_end' }, a.ctx);
  const told = a.notices.length;
  await press(loaded, host, a.ctx, ['right', '<'], () => tasksOf(file)[0].status === 'backlog');
  assert.equal(tasksOf(file)[0].status, 'backlog');
  assert.equal(a.notices.length, told, 'the queue is empty, so the return is the owner\'s');
});

test('interplay 2: a dequeued follow-up clears the marker, and A\'s restored text is swallowed once B took the card (D19, D20)', async () => {
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));

  // A is busy and queues the card: the queue holds A's text, nothing has been dispatched.
  const { host, loaded } = await load();
  const a = sessionOf(dir, 'sess-a', host, () => false);
  await press(loaded, host, a.ctx, ['x']);
  assert.equal(host.delivered.length, 1);
  const restored = host.delivered[0].text;
  // The host gives the queued follow-up back to the person (Escape while streaming, or
  // `app.message.dequeue`): the queue is empty and the text is an editable draft. The
  // marker still holds until a boundary reports that, and then it goes.
  a.state.pending = false;
  await fire(loaded, 'agent_end', { type: 'agent_end' }, a.ctx);
  // A returns the card with `<`: the queue is proven empty, so the return is the owner's.
  const told = a.notices.length;
  await press(loaded, host, a.ctx, ['right', '<'], () => tasksOf(file)[0].status === 'backlog');
  assert.equal(tasksOf(file)[0].status, 'backlog', 'the owner returned the card');
  assert.equal(tasksOf(file)[0].sessionId, null);
  assert.equal(a.notices.length, told, 'the return is not a refusal');

  // B, idle, sends the card it now sees in Backlog.
  const b = sessionOf(dir, 'sess-b', host, () => true);
  await press(loaded, host, b.ctx, ['x'], () => host.delivered.length === 2);
  assert.equal(host.delivered.length, 2);
  assert.notEqual(host.delivered[1].text, restored);

  // A submits the restored text: the claim it names is not the card's any more, so the
  // turn never starts — and only B's agent receives the task.
  assert.equal(await submit(loaded, a.ctx, restored), 'handled');
  assert.deepEqual(a.notices.at(-1), ['warning', 'tasks: #1 is no longer in progress under this session, so the text was not sent']);
  assert.equal(host.delivered.length, 2, 'A\'s agent never received the restored text');
  assert.equal(tasksOf(file)[0].sessionId, 'sess-b', 'B\'s agent is the one the task reached');
});

test('interplay 3: a user message starting with nothing pending clears the marker and `<` works (D20)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const { ctx, notices, state } = sessionOf(dir, 'sess-a', host, () => false);
  await press(loaded, host, ctx, ['x']);
  // The run the follow-up belonged to ends with nothing pending: that is one of the two
  // positive readings of an empty queue, so `<` is accepted again.
  await fire(loaded, 'agent_end', { type: 'agent_end', messages: [] }, ctx);
  const told = notices.length;
  await press(loaded, host, ctx, ['right', '<'], () => tasksOf(file)[0].status === 'backlog');
  assert.equal(tasksOf(file)[0].status, 'backlog');
  assert.equal(notices.length, told, 'the run-ending boundary cleared the marker');

  // Queued again: the OTHER boundary is a user message starting while nothing pending,
  // which is what a delivered follow-up produces. An assistant message says nothing
  // about the host's queue and never clears it.
  await press(loaded, host, ctx, ['x'], () => host.delivered.length === 2);
  state.pending = false;
  await fire(loaded, 'message_start', { type: 'message_start', message: { role: 'assistant' } }, ctx);
  const refused = notices.length;
  await press(loaded, host, ctx, ['right', '<'], () => notices.length > refused);
  assert.equal(tasksOf(file)[0].status, 'in_progress', 'an assistant message clears nothing');
  assert.match(notices.at(-1)[1], /queued for the agent: it will run when the current work finishes/);
  await fire(loaded, 'message_start', { type: 'message_start', message: { role: 'user' } }, ctx);
  const cleared = notices.length;
  await press(loaded, host, ctx, ['right', '<'], () => tasksOf(file)[0].status === 'backlog');
  assert.equal(tasksOf(file)[0].status, 'backlog');
  assert.equal(notices.length, cleared, 'the user-message boundary cleared the marker');
});

test('interplay 4: a marker never stays stuck — an idle board with nothing pending clears it (D20)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const busy = sessionOf(dir, 'sess-a', host, () => false);
  await press(loaded, host, busy.ctx, ['x']);
  // A boundary the host never reported: the same session, idle with nothing pending,
  // opens the board — the same positive proof, so the marker goes and `<` works.
  const idle = sessionOf(dir, 'sess-a', host, () => true, false);
  const told = idle.notices.length;
  await press(loaded, host, idle.ctx, ['right', '<'], () => tasksOf(file)[0].status === 'backlog');
  assert.equal(tasksOf(file)[0].status, 'backlog');
  assert.equal(tasksOf(file)[0].sessionId, null);
  assert.equal(idle.notices.length, told, 'no refusal: nothing is stuck');
});

test('interplay 5: delete and `>` work on a queued card, and the queued message stays the only dispatch (D20)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'Forward', description: 'do this' }, 1));
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'Gone', description: 'do that' }, 2));
  const { ctx, notices } = sessionOf(dir, 'sess-a', host, () => false);
  await press(loaded, host, ctx, ['x']);
  await press(loaded, host, ctx, ['x'], () => host.delivered.length === 2);
  assert.equal(host.delivered.length, 2, 'both cards are queued - the only dispatches');
  const goneText = host.delivered[1].text;

  // `>` on a queued card: the forward move is not the way back.
  await press(loaded, host, ctx, ['right', '>'], () => tasksOf(file).find((task) => task.id === 1).status === 'done');
  assert.equal(tasksOf(file).find((task) => task.id === 1).status, 'done');
  assert.equal(host.delivered.length, 2, 'and it dispatches nothing');

  // `d` deletes a queued card; the id is never reused, so the marker goes with it.
  await press(loaded, host, ctx, ['right', 'd', 'y'], () => tasksOf(file).length === 1);
  assert.equal(tasksOf(file).some((task) => task.id === 2), false);
  assert.equal(host.delivered.length, 2);

  // The documented limit: a message already inside the host queue cannot be withdrawn,
  // so it can still reach A's agent. What the tag hook guarantees is that the same text
  // coming back through the editor is swallowed, because the card is gone.
  assert.equal(await submit(loaded, ctx, goneText), 'handled');
  assert.deepEqual(notices.at(-1), ['warning', 'tasks: #2 is no longer in progress under this session, so the text was not sent']);
  assert.equal(host.delivered.length, 2, 'and the queue itself is still the one dispatch');
});

test('the same text submitted again while the card is still ours is swallowed as already sent (D19)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const { ctx, notices } = sessionOf(dir, 'sess-a', host, () => false);
  await press(loaded, host, ctx, ['x']);
  assert.equal(host.delivered.length, 1);
  const text = host.delivered[0].text;
  // The host gives the queue back and A submits it without returning the card. The
  // claim is current, but this claim already reached the agent: one claim, one turn.
  assert.equal(await submit(loaded, ctx, text), 'handled');
  assert.deepEqual(notices.at(-1), ['warning', 'tasks: #1 was already sent to the agent, so it was not sent again']);
  assert.equal(host.delivered.length, 1);
  assert.equal(tasksOf(file)[0].status, 'in_progress', 'and the card is untouched');
  assert.equal(tasksOf(file)[0].sessionId, 'sess-a');
});

test('a delete or a re-own landing in the gap between the last check and the send is swallowed (D19)', async () => {
  for (const kind of ['delete', 're-own']) {
    const { host, loaded } = await load();
    const dir = gitCheckout();
    const file = boardFileOf(dir);
    await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do it' }, 1));
    const { ctx, notices } = sessionOf(dir, 'sess-a', host, () => true);
    // The foreign write lands after the board's last ownership check and before the
    // host consumes the text: exactly the window that used to deliver a ghost prompt.
    host.beforeSend = async () => {
      host.beforeSend = null;
      if (kind === 'delete') {
        await store.updateBoard(file, (current) => board.deleteTask(current, 1));
        return;
      }
      await store.updateBoard(file, (current) => board.moveTask(current, 1, 'backlog', { sessionId: 'sess-a', now: 5 }));
      await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-other', now: 6 }));
    };
    await press(loaded, host, ctx, ['x']);
    const saved = tasksOf(file);
    if (kind === 'delete') assert.equal(saved.length, 0, kind);
    else assert.equal(saved[0].sessionId, 'sess-other', kind);
    assert.equal(host.delivered.length, 0, `${kind}: the turn never starts`);
    assert.equal(host.swallowed.length, 1, kind);
    assert.deepEqual(notices.at(-1), ['warning', 'tasks: #1 is no longer in progress under this session, so the text was not sent']);
  }
});

test('untagged text, an unparsable tag and a tag in the middle are never touched (D19)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do it' }, 1));
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-a', now: 2 }));
  const { ctx, notices } = sessionOf(dir, 'sess-a', host, () => true);
  const before = fs.readFileSync(file, 'utf8');
  for (const text of [
    'a message of my own',
    '[tasks #1] Fix login',
    '[tasks #1 - claim]',
    'look: [tasks #1 - claim 2-sess-a]',
    '\n[tasks #1 - claim 2-sess-a]',
  ]) {
    assert.equal(await submit(loaded, ctx, text), 'continue', JSON.stringify(text));
  }
  assert.deepEqual(notices, [], 'silence: the person\'s own text is none of the board\'s business');
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'and the hook appends nothing');
});

test('an unreadable journal swallows the tagged text with its cause and leaves untagged text alone (D19)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  fs.writeFileSync(file, '{not a record}\n');
  const cause = store.readBoard(file).error;
  assert.equal(typeof cause, 'string', 'the test needs the journal to be damaged');
  const { ctx, notices } = sessionOf(dir, 'sess-a', host, () => true);
  assert.equal(await submit(loaded, ctx, '[tasks #1 - claim 2-sess-a]\n\ndo it'), 'handled', 'fail CLOSED');
  assert.deepEqual(notices.at(-1), ['warning', `tasks: ${cause}, so the text was not sent`], 'and it names the cause');
  const told = notices.length;
  assert.equal(await submit(loaded, ctx, 'my own message'), 'continue');
  assert.equal(notices.length, told, 'untagged text is untouched even then');
  assert.equal(fs.readFileSync(file, 'utf8'), '{not a record}\n', 'the damaged journal is never written');
});

test('the hook writes nothing to the journal, whichever way it decides (D19)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do it' }, 1));
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-a', now: 2 }));
  const { ctx } = sessionOf(dir, 'sess-a', host, () => true);
  const before = fs.readFileSync(file, 'utf8');
  const current = tasksOf(file)[0];
  const tagged = `[tasks #1 - claim ${current.startedAt}-sess-a]\n\ndo it`;
  assert.equal(await submit(loaded, ctx, tagged), 'continue', 'the current claim is delivered');
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'and no record is appended');
  await store.updateBoard(file, (current2) => board.moveTask(current2, 1, 'backlog', { sessionId: 'sess-a', now: 9 }));
  const afterRelease = fs.readFileSync(file, 'utf8');
  assert.equal(await submit(loaded, ctx, tagged), 'handled', 'the stale claim is swallowed');
  assert.equal(fs.readFileSync(file, 'utf8'), afterRelease, 'still nothing appended');
});

test('two busy sessions on one card: one queued message, the other refused at the claim (D19)', async () => {
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do it' }, 1));
  const a = await load();
  const b = await load();
  const { ctx: aCtx, notices: aNotices } = sessionOf(dir, 'sess-a', a.host, () => false);
  const { ctx: bCtx, notices: bNotices } = sessionOf(dir, 'sess-b', b.host, () => false);
  // Both boards are open on the same Backlog card before either sends: that is the race.
  const boardA = await mount(a.loaded, a.host, aCtx);
  const boardB = await mount(b.loaded, b.host, bCtx);
  boardA.view.handleInput('x');
  boardB.view.handleInput('x');
  await until(() => a.host.delivered.length + b.host.delivered.length === 1);
  await until(() => aNotices.length + bNotices.length > 0);
  for (const board of [boardA, boardB]) board.settle(null);
  await Promise.all([boardA.running, boardB.running]);
  assert.equal(a.host.delivered.length + b.host.delivered.length, 1, 'one task, one queued message');
  // Which session won is the journal's to say; the other one is refused at the claim,
  // queues nothing and never reaches an agent.
  const winner = a.host.delivered.length === 1 ? a : b;
  const loser = winner === a ? b : a;
  const loserNotices = winner === a ? bNotices : aNotices;
  assert.equal(loser.host.delivered.length, 0, 'the refused session never reaches the agent');
  assert.equal(loser.host.swallowed.length, 0, 'and there was nothing for the hook to swallow');
  assert.equal(loserNotices.at(-1)[0], 'error');
  assert.equal(tasksOf(file)[0].sessionId, winner === a ? 'sess-a' : 'sess-b');
});

test('nothing is ever written to the editor on a busy send, and the marker holds only a task id (D18, D20)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do it' }, 1));
  const pasted = [];
  const { ctx } = sessionOf(dir, 'sess-a', host, () => false);
  ctx.ui.pasteToEditor = (text) => pasted.push(text);
  ctx.ui.setEditorText = (text) => pasted.push(text);
  await press(loaded, host, ctx, ['x']);
  assert.deepEqual(pasted, [], 'the busy path never touches the input');
  // The marker that now guards the in-queue window holds one task id and no text, so the
  // only thing this path writes is the description the host queues.
  assert.equal(host.delivered.length, 1);
});

