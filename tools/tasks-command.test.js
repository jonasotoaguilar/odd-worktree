'use strict';
// tasks-board T3 (S1, S2, S4), T10 (D19, D20, D21): the `/tasks` registration — command,
// key, PR capture — the `input` hook that verifies a claim when the text is CONSUMED, and
// the queue markers that guard the in-queue window, all through the real extension load.
//
// Contract under test: `/tasks` is a command with no argument, `alt+t` opens the
// same path (`GENTLE_PI_TASKS_KEY` moves it, a blank override does not), a host
// with no overlay or a directory outside a repository gets one line, opening the
// board writes nothing, and a task sent to a busy agent is claimed at once and
// QUEUED as the host's follow-up (never pasted into the input) carrying its claim
// tag. The `input` hook decides a CONSUMED tagged text block by block: it lets a
// valid block through, drops a refused one, and passes the person's own prose on in
// order; the host giving the same text back (a dequeued follow-up restored into the
// editor) is swallowed with one notice, and untagged text is never touched. The hook
// never appends. The markers cover the window the hook cannot see — a follow-up the
// host drains with no `input` event — so `<` is refused while it waits, the marker goes
// only when THAT card's prompt is delivered, and a stalled one is released by the
// staleness grace rather than by any instant reading of the queue (D21).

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
      // The host chains transforms: a `transform` replaces the text for the handlers after
      // it and for the message itself, and only `handled` stops it (`_preparePrompt`).
      let body = text;
      for (const [name, handler] of surface.inputHooks) {
        if (name !== 'input') continue;
        let verdict;
        try {
          verdict = await handler({ type: 'input', text: body, source: 'extension', streamingBehavior: options && options.deliverAs }, ctx);
        } catch {
          verdict = undefined; // the host's runner reports a throwing handler and passes it through
        }
        if (verdict && verdict.action === 'handled') {
          surface.swallowed.push({ text: body, options });
          return;
        }
        if (verdict && verdict.action === 'transform' && typeof verdict.text === 'string') body = verdict.text;
      }
      surface.delivered.push({ text: body, options });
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

// What the host does with text a person submits: every `input` handler runs, in order, a
// `transform` replaces the text for the ones after it, and the first `handled` stops it.
// `source`/`streamingBehavior` are the host's own readings ("interactive", undefined when
// idle).
async function deliverInput(loaded, ctx, text, extra = {}) {
  let current = { action: 'continue', text };
  for (const [name, handler] of loaded.hooks) {
    if (name !== 'input') continue;
    const verdict = await handler({ type: 'input', text: current.text, source: 'interactive', streamingBehavior: undefined, ...extra }, ctx);
    if (verdict && verdict.action === 'handled') return { action: 'handled', text: current.text };
    if (verdict && verdict.action === 'transform' && typeof verdict.text === 'string') current = { action: 'transform', text: verdict.text };
  }
  return current;
}

async function submit(loaded, ctx, text, extra = {}) {
  const result = await deliverInput(loaded, ctx, text, extra);
  return result.action === 'handled' ? 'handled' : 'continue';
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

  // The host delivers A's follow-up: a user message that starts with that card's own claim
  // tag is the positive proof that THIS message left the queue (D21).
  await fire(loaded, 'message_start', { type: 'message_start', message: { role: 'user', content: host.delivered[0].text } }, a.ctx);
  const told = a.notices.length;
  await press(loaded, host, a.ctx, ['right', '<'], () => tasksOf(file)[0].status === 'backlog');
  assert.equal(tasksOf(file)[0].status, 'backlog');
  assert.equal(a.notices.length, told, 'the delivery boundary cleared the marker');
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
  // `app.message.dequeue`): the text is an editable draft and the queue is empty. The
  // marker cannot tell that from a message still on its way, so it is released by the
  // staleness grace instead of by the instant reading (D21).
  a.state.pending = false;
  const realNow = Date.now;
  Date.now = () => realNow() + 10_000;
  try {
    await fire(loaded, 'agent_end', { type: 'agent_end' }, a.ctx);
  } finally {
    Date.now = realNow;
  }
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

test('interplay 3: an unrelated user message never clears a marker, delivery does (D20, D21)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const { ctx, notices, state } = sessionOf(dir, 'sess-a', host, () => false);
  await press(loaded, host, ctx, ['x']);
  // The run the follow-up belonged to ends with nothing pending — but the marker is a
  // moment old and the host enqueues asynchronously, so that proves nothing yet (D21).
  await fire(loaded, 'agent_end', { type: 'agent_end', messages: [] }, ctx);
  // Nor does an assistant message, or the person's own message: neither says anything
  // about this session's queued prompt.
  state.pending = false;
  await fire(loaded, 'message_start', { type: 'message_start', message: { role: 'assistant', content: [] } }, ctx);
  await fire(loaded, 'message_start', { type: 'message_start', message: { role: 'user', content: 'a message of my own' } }, ctx);
  const refused = notices.length;
  await press(loaded, host, ctx, ['right', '<'], () => notices.length > refused);
  assert.equal(tasksOf(file)[0].status, 'in_progress', 'nothing proved the queue empty, so the card stays');
  assert.match(notices.at(-1)[1], /queued for the agent: it will run when the current work finishes/);
  // Delivery of THAT card's prompt is the positive reading: the marker goes and the owner
  // returns the card with no refusal at all.
  await fire(loaded, 'message_start', { type: 'message_start', message: { role: 'user', content: host.delivered[0].text } }, ctx);
  const told = notices.length;
  await press(loaded, host, ctx, ['right', '<'], () => tasksOf(file)[0].status === 'backlog');
  assert.equal(tasksOf(file)[0].status, 'backlog');
  assert.equal(notices.length, told, 'the delivery boundary cleared the marker');
});

test('interplay 4: a marker never stays stuck — the staleness grace releases it after ten seconds (D21)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const busy = sessionOf(dir, 'sess-a', host, () => false);
  await press(loaded, host, busy.ctx, ['x']);
  // The same session, idle with nothing pending, opens the board right away: still inside
  // the grace, because the message may be on its way INTO the host's queue.
  const early = sessionOf(dir, 'sess-a', host, () => true, false);
  const told = early.notices.length;
  await press(loaded, host, early.ctx, ['right', '<'], () => early.notices.length > told);
  assert.equal(tasksOf(file)[0].status, 'in_progress', 'the grace has not elapsed');
  // Ten seconds later the same positive reading releases it, so no card can stay unable
  // to go back.
  const realNow = Date.now;
  Date.now = () => realNow() + 10_000;
  let late;
  try {
    late = sessionOf(dir, 'sess-a', host, () => true, false);
    await press(loaded, host, late.ctx, ['right', '<'], () => tasksOf(file)[0].status === 'backlog');
  } finally {
    Date.now = realNow;
  }
  assert.equal(tasksOf(file)[0].status, 'backlog');
  assert.equal(tasksOf(file)[0].sessionId, null);
  assert.equal(late.notices.length, 0, 'no refusal: the stale marker went');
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

// D21: the marker is tied to MESSAGE IDENTITY, never to an instant reading of the host's
// queue. The host enqueues asynchronously, so "nothing pending" is true while a prompt that
// was just produced is still on its way; only delivery of THAT card's prompt, the card
// leaving in progress or being deleted, or the staleness grace releases it.
test('round 15: a boundary that lands before the host enqueues cannot clear the marker (D21)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const a = sessionOf(dir, 'sess-a', host, () => false, false);
  // The host holds the message between the board's call and its own input handlers: the
  // enqueue has not happened, so the host reads an empty queue at both boundaries.
  host.beforeSend = async () => {
    host.beforeSend = null;
    await fire(loaded, 'agent_end', { type: 'agent_end' }, a.ctx);
    await fire(loaded, 'message_start', { type: 'message_start', message: { role: 'user', content: 'a message of my own' } }, a.ctx);
  };
  await press(loaded, host, a.ctx, ['x']);
  a.state.pending = true;
  assert.equal(host.delivered.length, 1, 'the follow-up is queued once the host gets to it');
  // `<` is still refused: the marker belongs to the message that is on its way, and the
  // journal proves the refusal appended nothing.
  const before = fs.readFileSync(file, 'utf8');
  const seen = a.notices.length;
  await press(loaded, host, a.ctx, ['right', '<'], () => a.notices.length > seen);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'the refusal appends nothing');
  assert.deepEqual(a.notices.at(-1), ['info', 'tasks: "T" is queued for the agent: it will run when the current work finishes']);
  assert.equal(tasksOf(file)[0].status, 'in_progress');
  assert.equal(tasksOf(file)[0].sessionId, 'sess-a');
});

test('round 15: delivery clears only the marker of the card whose prompt it is (D21)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'One', description: 'do one' }, 1));
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'Two', description: 'do two' }, 2));
  const a = sessionOf(dir, 'sess-a', host, () => false, false);
  await press(loaded, host, a.ctx, ['x']);
  await press(loaded, host, a.ctx, ['x'], () => host.delivered.length === 2);
  assert.deepEqual(host.delivered.map((entry) => claimLine(entry.text).match(/#(\d+)/)[1]), ['1', '2'], 'both cards are queued');
  // The host delivers the FIRST follow-up while the session still reports pending work:
  // only that card's marker goes.
  a.state.pending = true;
  await fire(loaded, 'message_start', { type: 'message_start', message: { role: 'user', content: host.delivered[0].text } }, a.ctx);
  await press(loaded, host, a.ctx, ['right', '<'], () => tasksOf(file).some((task) => task.status === 'backlog'));
  assert.equal(tasksOf(file).find((task) => task.id === 1).status, 'backlog', 'the delivered card is returnable');
  // The second card's follow-up still waits, so its marker holds: `<` is refused.
  const refused = a.notices.length;
  await press(loaded, host, a.ctx, ['right', '<'], () => a.notices.length > refused);
  assert.equal(tasksOf(file).find((task) => task.id === 2).status, 'in_progress');
  assert.deepEqual(a.notices.at(-1), ['info', 'tasks: "Two" is queued for the agent: it will run when the current work finishes']);
});

test('round 15: the staleness clear waits ten seconds and then releases the card (D21)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const a = sessionOf(dir, 'sess-a', host, () => false, false);
  await press(loaded, host, a.ctx, ['x']);
  // Right after the queue, a run ending with nothing pending is not proof: the message may
  // still be on its way into the queue, so the marker holds.
  await fire(loaded, 'agent_end', { type: 'agent_end' }, a.ctx);
  const seen = a.notices.length;
  await press(loaded, host, a.ctx, ['right', '<'], () => a.notices.length > seen);
  assert.equal(tasksOf(file)[0].status, 'in_progress', 'the grace has not elapsed');
  assert.deepEqual(a.notices.at(-1), ['info', 'tasks: "T" is queued for the agent: it will run when the current work finishes']);
  // Ten seconds later the same positive reading releases a marker the host never proved.
  const realNow = Date.now;
  Date.now = () => realNow() + 10_000;
  try {
    await fire(loaded, 'agent_end', { type: 'agent_end' }, a.ctx);
  } finally {
    Date.now = realNow;
  }
  const told = a.notices.length;
  await press(loaded, host, a.ctx, ['right', '<'], () => tasksOf(file)[0].status === 'backlog');
  assert.equal(tasksOf(file)[0].status, 'backlog');
  assert.equal(a.notices.length, told, 'no refusal once the marker is past the grace');
});

test('round 15: a restored text keeps its prose and its valid claim and drops only the stale one (D19, D21)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'One', description: 'do one' }, 1));
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'Two', description: 'do two' }, 2));
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-a', now: 1_700_000_000_002 }));
  const { ctx, notices } = sessionOf(dir, 'sess-a', host, () => true);
  const before = fs.readFileSync(file, 'utf8');
  const current = '[tasks #1 - claim 1700000000002-sess-a]\n\ndo one';
  const stale = '[tasks #2 - claim 1700000000001-sess-a]\n\nold body';
  const result = await deliverInput(loaded, ctx, `my own notes\n\n${stale}\n\n${current}\n\nand a tail`);
  assert.equal(result.action, 'transform', 'something was dropped, but not everything');
  assert.equal(result.text, `my own notes\n${current}\n\nand a tail`, 'prose, the valid claim and the tail keep their order');
  assert.deepEqual(notices.at(-1), ['warning', 'tasks: #2 is no longer in progress under this session, so the text was not sent']);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'the hook appends nothing');
});

test('round 15: prose placed first cannot smuggle an invalid tagged body through (D19, D21)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'Two', description: 'do two' }, 2));
  const { ctx, notices } = sessionOf(dir, 'sess-a', host, () => true);
  const stale = '[tasks #2 - claim 1700000000001-sess-a]\n\nold body';
  const result = await deliverInput(loaded, ctx, `my own notes\n\n${stale}`);
  assert.equal(result.action, 'transform');
  assert.equal(result.text, 'my own notes', 'the person\'s prose stays, the stale block goes');
  assert.deepEqual(notices.at(-1), ['warning', 'tasks: #2 is no longer in progress under this session, so the text was not sent']);
});

test('round 15: all-valid blocks pass, and a text of refused blocks is handled with one notice (D19, D21)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'One', description: 'do one' }, 1));
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'Two', description: 'do two' }, 2));
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-a', now: 1_700_000_000_002 }));
  await store.updateBoard(file, (current) => board.moveTask(current, 2, 'in_progress', { sessionId: 'sess-a', now: 1_700_000_000_003 }));
  const { ctx, notices } = sessionOf(dir, 'sess-a', host, () => true);
  const one = '[tasks #1 - claim 1700000000002-sess-a]\n\ndo one';
  const two = '[tasks #2 - claim 1700000000003-sess-a]\n\ndo two';
  const both = `my notes\n\n${one}\n\n${two}`;
  assert.equal(await submit(loaded, ctx, both), 'continue', 'every block is current: the text passes untouched');
  assert.deepEqual(notices, [], 'and nothing is reported');
  // The same text again is the host handing it back: every block was already sent, so the
  // prose is all that is left and ONE warning names both cards.
  const again = await deliverInput(loaded, ctx, both);
  assert.equal(again.action, 'transform');
  assert.equal(again.text, 'my notes');
  assert.deepEqual(notices.at(-1), ['warning', 'tasks: #1 was already sent to the agent, so it was not sent again; #2 was already sent to the agent, so it was not sent again']);
});

test('round 15: a tab-expanded body is delivered as it is, even next to a dropped block (D19, D21)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'One', description: 'do one' }, 1));
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'Two', description: 'do two' }, 2));
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'Three', description: 'do three' }, 3));
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-a', now: 1_700_000_000_002 }));
  await store.updateBoard(file, (current) => board.moveTask(current, 2, 'in_progress', { sessionId: 'sess-a', now: 1_700_000_000_003 }));
  const { ctx, notices } = sessionOf(dir, 'sess-a', host, () => true);
  const current = '[tasks #2 - claim 1700000000003-sess-a]\n\nIt passes\t\teverywhere.';
  // A stale block from card 3 is dropped, and the kept block keeps its tabs exactly,
  // whatever the person's editor did to them.
  const stale = '[tasks #3 - claim 1700000000001-sess-a]\n\nold\t\tbody';
  const result = await deliverInput(loaded, ctx, `prose\n\n${stale}\n\n${current}`);
  assert.equal(result.action, 'transform');
  assert.equal(result.text, `prose\n${current}`, 'the kept block keeps its tabs exactly');
  assert.deepEqual(notices.at(-1), ['warning', 'tasks: #3 is no longer in progress under this session, so the text was not sent']);
  // A text of only a current, tab-expanded claim passes untouched (card 1's own claim).
  assert.equal(await submit(loaded, ctx, '[tasks #1 - claim 1700000000002-sess-a]\n\nIt fails\t\ton Safari.'), 'continue');
});

test('round 15: a stale older tag never erases the current claim, so the current tag arrives once (D19)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do it' }, 1));
  const { ctx, notices } = sessionOf(dir, 'sess-a', host, () => true);
  // Send #1: the card is claimed at start 2 and its text reaches the agent.
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-a', now: 2 }));
  const first = '[tasks #1 - claim 2-sess-a]\n\ndo it';
  assert.equal(await submit(loaded, ctx, first), 'continue', 'the first claim reaches the agent');
  // The owner returns the card and sends it again: a NEW claim, a new tag.
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'backlog', { sessionId: 'sess-a', now: 3 }));
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-a', now: 4 }));
  const current = '[tasks #1 - claim 4-sess-a]\n\ndo it';
  assert.equal(await submit(loaded, ctx, current), 'continue', 'the current claim reaches the agent once');
  // The OLD text comes back through the editor: swallowed, and it leaves the CURRENT
  // claim's delivery record alone.
  assert.equal(await submit(loaded, ctx, first), 'handled');
  assert.deepEqual(notices.at(-1), ['warning', 'tasks: #1 is no longer in progress under this session, so the text was not sent']);
  // So the current text cannot reach the agent a second time either.
  assert.equal(await submit(loaded, ctx, current), 'handled');
  assert.deepEqual(notices.at(-1), ['warning', 'tasks: #1 was already sent to the agent, so it was not sent again']);
});
