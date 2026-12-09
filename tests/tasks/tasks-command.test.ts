'use strict';
// tasks-board T3 (S1, S2, S4), T10 (D19, D22): the `/tasks` registration — command, key,
// PR capture — and the `input` hook that verifies a claim when the text is CONSUMED, all
// through the real extension load.
//
// Contract under test: `/tasks` has two forms (S9) — alone it opens the board, and with text it
// dispatches that text plus the brief with no card, no claim tag and no journal write; `alt+t`
// opens the same panel path (`GENTLE_PI_TASKS_KEY` moves it, a blank override does not), a host
// with no overlay or a directory outside a repository gets one line, and opening the board
// writes nothing. A
// task sent to an idle agent is claimed and dispatched with its claim tag; a task sent to a
// BUSY agent does nothing but say so (D22) — no claim, no journal write, no queue, no
// editor. The `input` hook acts ONLY on text that STARTS with a claim tag: it lets a
// current claim through once, swallows a stale or repeated one with one notice, and passes
// every other text byte for byte. It never returns `transform`, never splits a message and
// never removes a line, so a tag quoted in prose or in a code fence cannot lose the
// person's text. The hook never appends to the journal.

const { test, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadExtension } = require('../fixtures/load-extension.ts');
const board = require('../../lib/tasks/tasks-board.ts');
const store = require('../../lib/tasks/tasks-board-store.ts');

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

// `documents` is what the one published store holds beside `modules`, so a test can state the
// stored language the panel header and a dispatch both read (`lib/tasks/tasks-language.ts`).
function installShellApi(documents = {}) {
  const stored = { modules: { codegraph: true, worktrees: true }, ...documents };
  globalThis[SHELL_SLOT] = {
    schema: 'odd-worktree/shell-api',
    version: 1,
    registerSection: () => () => {},
    registerRows: () => () => {},
    registerToolDesign: () => () => {},
    createStore: () => ({ get: (key) => stored[key] }),
    requestRepaint: () => {},
    registerKeymap: () => () => {},
    registerCommands: () => () => {},
    resolveKeymap: () => ({ key: 'alt+p' }),
  };
}

// The host double: as many shortcuts as the extension binds, the messages whose turn
// actually started, and the two arrays the `input` hook's veto leaves behind.
function installHost() {
  const surface: any = { shortcuts: [], delivered: [], swallowed: [], inputHooks: [], sessionCtx: null, beforeSend: null };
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

// S9: the command has TWO forms, and its own legend says so — the refusal sentence is gone with
// the branch that produced it. Nothing but whitespace is the first form: it opens the panel
// exactly as it always did.
test('/tasks states its two forms, and nothing but whitespace opens the board', async () => {
  const { loaded } = await load();
  const command = loaded.commands.get('tasks');
  assert.ok(command, 'the command exists');
  assert.match(command.description, /tasks board/i);
  assert.match(command.description, /with text/i, 'the legend names the second form');
  assert.match(command.description, /without creating a task/i, 'and says what it does');
  assert.doesNotMatch(command.description, /with no argument/i, 'the refusal sentence is gone');

  const dir = gitCheckout();
  for (const args of ['', '   ', '\n\t ']) {
    let mounted = 0;
    const notices = [];
    await command.handler(args, {
      cwd: dir,
      ui: { notify: (text, level) => notices.push([level, text]), custom: async () => { mounted += 1; return null; } },
    });
    assert.equal(mounted, 1, `${JSON.stringify(args)}: the board opens`);
    assert.deepEqual(notices, [], `${JSON.stringify(args)}: nothing is refused`);
  }
  assert.equal(fs.existsSync(boardFileOf(dir)), false, 'opening the board writes nothing');
});

// S9/L4: `/tasks <text>` is the plain prompt the person asked for — their own text plus the
// optimized brief, «texto plano optimizado en ese caso, directo». It reaches the agent through
// the panel's own send seam, and NOTHING of the board's bookkeeping travels with it: no task is
// created, no claim tag, number or issue mark is added, and the journal is never written.
test('/tasks <text> dispatches the text and the brief, with no card, tag, number or issue mark', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  // A board that already holds a task: the text form must leave it byte-identical.
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do it' }, 1));
  const before = fs.readFileSync(file);
  const { ctx, notices } = sessionOf(dir, 'sess-plain', host, () => true);
  await loaded.commands.get('tasks').handler('hola', ctx);
  assert.deepEqual(notices, [], 'nothing is refused or told');
  assert.equal(host.delivered.length, 1, 'the agent gets one message');
  assert.equal(host.delivered[0].options, undefined, 'an ordinary message, on the panel\'s own seam');
  const text = host.delivered[0].text;
  assert.ok(text.startsWith('hola\n\n---\n\n'), text.slice(0, 40));
  assert.equal(text.split('\n\n---\n\n').length, 2, 'one separator, then the brief');
  assert.match(text, /Tu primera acción es delegar la exploración/, 'the brief is the default, es');
  assert.doesNotMatch(text, /\[tasks #/, 'no claim tag');
  assert.doesNotMatch(text, /^#/m, 'no heading');
  assert.doesNotMatch(text, /ISSUE #|\b#1\b/, 'no card number and no issue mark');
  assert.doesNotMatch(text, /creá el issue relacionado|create the related issue/, 'and no create-issue clause');
  // The argument's edges are trimmed once — the same read that decided it is not blank — and the
  // person's own interior bytes are kept.
  await loaded.commands.get('tasks').handler('  hola\nsegunda línea  \n', ctx);
  assert.equal(host.delivered.length, 2, 'a second dispatch is a second message');
  assert.ok(host.delivered[1].text.startsWith('hola\nsegunda línea\n\n---\n\n'),
    JSON.stringify(host.delivered[1].text.slice(0, 40)));
  assert.deepEqual(fs.readFileSync(file), before, 'the journal is byte-identical');
});

// S9/S10: the text form follows the same stored language the panel header shows, so `/tasks text`
// and the panel's own send can never speak different languages.
test('/tasks <text> carries the brief in the language in effect', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  installShellApi({ language: { schema: 1, language: 'en' } });
  const { ctx } = sessionOf(dir, 'sess-en', host, () => true);
  await loaded.commands.get('tasks').handler('hola', ctx);
  assert.equal(host.delivered.length, 1);
  const text = host.delivered[0].text;
  assert.ok(text.startsWith('hola\n\n---\n\n'), text.slice(0, 40));
  assert.match(text, /^Your first action is to delegate the exploration/m);
  assert.doesNotMatch(text, /Tu primera acción/, 'and never both languages at once');
  assert.equal(fs.existsSync(boardFileOf(dir)), false, 'the text form creates no board and no task');
});

// The other half of the same branch: a host that cannot dispatch is one line, never a throw into
// the host's command dispatch.
test('/tasks <text> reports a host that cannot dispatch, and never throws', async () => {
  const dir = gitCheckout();
  const failing = await load();
  // `loaded.host` is the `pi` object this extension load holds (the fixture spreads it), so this
  // is the seam the command really calls.
  failing.loaded.host.sendUserMessage = () => { throw new Error('no dispatch here'); };
  const thrown = sessionOf(dir, 'sess-host', failing.host, () => true);
  await failing.loaded.commands.get('tasks').handler('hola', thrown.ctx);
  assert.deepEqual(thrown.notices, [['error', 'tasks: the text could not be sent: no dispatch here']]);

  const missing = await load();
  missing.loaded.host.sendUserMessage = undefined;
  const absent = sessionOf(dir, 'sess-host', missing.host, () => true);
  await missing.loaded.commands.get('tasks').handler('hola', absent.ctx);
  assert.equal(absent.notices.length, 1);
  assert.equal(absent.notices[0][0], 'error');
  assert.match(absent.notices[0][1], /^tasks: the text could not be sent: /);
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

// L25 (round 18): the verifier's command runs only `printf` in real Bash — a `#` at the
// start of a word begins a comment to the end of the line — so no pull request was
// created. The capture refuses the whole command, closes nothing and says nothing.
test('a create hidden in a shell comment leaves the journal byte-identical (round 18)', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T' }, 1));
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-pr', now: 2 }));
  const before = fs.readFileSync(file);
  const notices = [];
  const ctx = {
    cwd: dir,
    sessionManager: { getSessionId: () => 'sess-pr' },
    ui: { notify: (text, level) => notices.push([level, text]) },
  };
  const command = "printf '%s\\n' 'https://github.com/acme/widget/pull/71' # existing PR; gh pr create --fill";
  for (const [, handler] of loaded.hooks.filter(([name]) => name === 'tool_result')) {
    handler({
      type: 'tool_result', toolName: 'bash', input: { command },
      content: [{ type: 'text', text: 'https://github.com/acme/widget/pull/71\n' }], isError: false,
    }, ctx);
  }
  await sleep(200);
  assert.deepEqual(fs.readFileSync(file), before, 'the journal is byte-identical');
  const task = store.readBoard(file).board.tasks[0];
  assert.deepEqual([task.status, task.prNumber], ['in_progress', null], 'the card stays in progress');
  assert.deepEqual(notices, [], 'an unprovable create is silent');
});

// D22/L23: the capture reads the board SYNCHRONOUSLY when the command's result arrives, before
// any await, and decides from that snapshot. The lookup below is held open by a slow `git` (the
// fixture's own lever), so the card swap happens INSIDE it; a snapshot taken after the await
// would see the next card alone and close it, which is the reproduced blocker.
function withSlowGit(run) {
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const dir = scratchDir('tasks-command-slow-git-');
  fs.writeFileSync(path.join(dir, 'git'), `#!/bin/sh\nsleep 0.3\nexec "${realGit}" "$@"\n`);
  fs.chmodSync(path.join(dir, 'git'), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${saved === undefined ? '' : saved}`;
  return (async () => run())().finally(() => {
    if (saved === undefined) delete process.env.PATH;
    else process.env.PATH = saved;
  });
}

// The real `tool_result` observation that captures a PR, as this extension load holds it, and the
// `gh pr create` result it reads. The board's two captures are PIECES of the core's one observation —
// `extensions/tasks.ts` registers them, the core keeps the position — so what a suite drives is that
// observation.
function captureOf(loaded) {
  return loaded.hooks.find(([name, fn]) => name === 'tool_result' && fn.toString().includes('runTasksPieces("tool_result"'))[1];
}

const prResult = (number) => ({
  type: 'tool_result', toolName: 'bash', input: { command: 'gh pr create --fill' },
  content: [{ type: 'text', text: `https://github.com/o/r/pull/${number}` }], isError: false,
});

test('a delayed PR result never completes the next card', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  const owner = 'sess-owner';
  const parent = path.join(dir, 'parent.jsonl');
  fs.writeFileSync(parent, `${JSON.stringify({ type: 'session', id: owner })}\n`);
  const update = (fn) => store.updateBoard(file, fn);
  const move = (id, status) => update((b) => board.moveTask(b, id, status, { sessionId: owner, now: Date.now() }));
  for (const title of ['Original work', 'Unrelated next work']) {
    assert.equal((await update((b) => board.createTask(b, { title }, Date.now()))).ok, true);
  }
  assert.equal((await move(1, 'in_progress')).ok, true);
  const notices = [];
  await withSlowGit(async () => {
    const [, capture] = loaded.hooks.find(([name, fn]) => name === 'tool_result' && fn.toString().includes('runTasksPieces("tool_result"'));
    capture({ type: 'tool_result', toolName: 'bash', input: { command: 'gh pr create --fill' },
      content: [{ type: 'text', text: 'https://github.com/o/r/pull/17' }], isError: false },
    { cwd: dir, ui: { notify: (text, level) => notices.push([level, text]) },
      sessionManager: { getSessionId: () => 'sess-fork', getHeader: () => ({ parentSession: parent }) } });
    // The card swap happens AFTER the result arrived and before the lookup answers: #1 goes
    // back to Backlog and the owner takes the unrelated #2. `sleep` also keeps the later
    // start strictly greater than the instant, which an equal millisecond would not (an equal
    // timestamp counts as already in progress).
    await sleep(60);
    assert.equal((await move(1, 'backlog')).ok, true);
    assert.equal((await move(2, 'in_progress')).ok, true);
    await sleep(900);
  });
  const [first, next] = store.readBoard(file).board.tasks;
  assert.deepEqual([next.status, next.prNumber], ['in_progress', null], 'the next card is untouched');
  assert.deepEqual([first.status, first.prNumber], ['backlog', null], 'and the PR closed nothing');
  assert.match(notices.at(-1)[1], /PR #17 opened, but .*open \/tasks and press p on the right one/);
});

// The same hook on the board's own clock: `startedAt` is milliseconds and the snapshot is
// read with the same `Date.now()`, so a card sent in the arrival millisecond is the claim.
test('a card started in the arrival millisecond is the claim that closes', async () => {
  const { loaded } = await load();
  const capture = captureOf(loaded);
  const result = prResult(21);
  const fire = async (dir, notices) => {
    capture(result, {
      cwd: dir,
      sessionManager: { getSessionId: () => 'sess-ms' },
      ui: { notify: (text, level) => notices.push([level, text]) },
    });
    await sleep(200);
  };
  const start = (file, startedAt) => store.updateBoard(file, (current) => {
    const made = board.createTask(current, { title: 'T' }, startedAt);
    return made.ok ? board.moveTask(made.board, made.task.id, 'in_progress', { sessionId: 'sess-ms', now: startedAt }) : made;
  });

  // A card started at this very millisecond IS the claim the snapshot names: a seconds
  // reading of either side would not match it and would close nothing.
  const nowDir = gitCheckout();
  await start(boardFileOf(nowDir), Date.now());
  const nowNotices = [];
  await fire(nowDir, nowNotices);
  const closed = store.readBoard(boardFileOf(nowDir)).board.tasks[0];
  assert.equal(closed.status, 'done');
  assert.equal(closed.prNumber, 21);
});

// L23, verification round 16: ambiguity is judged from the board AT ARRIVAL. Both cards are in
// progress when the result lands, and the owner returns the card the PR belongs to while the
// lookup runs; the surviving unrelated card is NOT closed, and the existing guidance says so.
// A snapshot taken after the await would see only the survivor and close it, so this fails then.
test('two cards in progress at arrival are ambiguous, and the survivor is never closed (round 16)', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  const owner = 'sess-owner';
  for (const title of ['Original', 'Next']) {
    assert.equal((await store.updateBoard(file, (b) => board.createTask(b, { title }, Date.now()))).ok, true);
  }
  for (const id of [1, 2]) {
    assert.equal((await store.updateBoard(file, (b) => board.moveTask(b, id, 'in_progress', { sessionId: owner, now: Date.now() }))).ok, true);
  }
  const notices = [];
  const ctx = { cwd: dir, sessionManager: { getSessionId: () => owner }, ui: { notify: (text, level) => notices.push([level, text]) } };
  let afterReturn = '';
  await withSlowGit(async () => {
    captureOf(loaded)(prResult(17), ctx);
    await sleep(60);
    assert.equal((await store.updateBoard(file, (b) => board.moveTask(b, 1, 'backlog', { sessionId: owner, now: Date.now() }))).ok, true);
    afterReturn = fs.readFileSync(file, 'utf8');
    await sleep(900);
  });
  assert.deepEqual(notices, [['info', 'PR #17 opened, but this session has several tasks in progress: open /tasks and press p on the right one']]);
  assert.deepEqual(tasksOf(file).map((task) => [task.status, task.prNumber]), [['backlog', null], ['in_progress', null]]);
  assert.equal(fs.readFileSync(file, 'utf8'), afterReturn, 'the capture appended nothing');
});

// L23: one card at arrival names a CLAIM (`{ id, startedAt }`), and the result closes only that
// claim. Returning and re-sending it inside the lookup makes a new claim, so the old result
// closes nothing and the guidance is shown.
test('a card returned and re-sent while the lookup runs is not closed by the old result', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  const owner = 'sess-owner';
  const startedAt = Date.now();
  const made = await store.updateBoard(file, (b) => board.createTask(b, { title: 'Original' }, startedAt));
  assert.equal((await store.updateBoard(file, (b) => board.moveTask(b, made.task.id, 'in_progress', { sessionId: owner, now: startedAt }))).ok, true);
  const notices = [];
  const ctx = { cwd: dir, sessionManager: { getSessionId: () => owner }, ui: { notify: (text, level) => notices.push([level, text]) } };
  let afterResend = '';
  await withSlowGit(async () => {
    captureOf(loaded)(prResult(18), ctx);
    await sleep(60);
    assert.equal((await store.updateBoard(file, (b) => board.moveTask(b, 1, 'backlog', { sessionId: owner, now: startedAt + 10 }))).ok, true);
    assert.equal((await store.updateBoard(file, (b) => board.moveTask(b, 1, 'in_progress', { sessionId: owner, now: startedAt + 20 }))).ok, true);
    afterResend = fs.readFileSync(file, 'utf8');
    await sleep(900);
  });
  const task = tasksOf(file)[0];
  assert.equal(task.status, 'in_progress', 'the re-sent card is not closed');
  assert.equal(task.prNumber, null);
  assert.equal(task.startedAt, startedAt + 20);
  assert.equal(fs.readFileSync(file, 'utf8'), afterResend, 'and the capture appended nothing');
  assert.deepEqual(notices, [['info', 'PR #18 opened, but no task was in progress for this session when its result arrived: open /tasks and press p on the right one']]);
});

// L23: a card started LATER, while the lookup runs, is never touched: the snapshot named the
// card that was in progress at arrival, and that card is still the same claim.
test('a card started while the lookup runs is never touched, and the arrival card closes', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  const owner = 'sess-owner';
  const startedAt = Date.now();
  for (const title of ['Arrival work', 'Later work']) {
    assert.equal((await store.updateBoard(file, (b) => board.createTask(b, { title }, startedAt))).ok, true);
  }
  assert.equal((await store.updateBoard(file, (b) => board.moveTask(b, 1, 'in_progress', { sessionId: owner, now: startedAt }))).ok, true);
  const notices = [];
  const ctx = { cwd: dir, sessionManager: { getSessionId: () => owner }, ui: { notify: (text, level) => notices.push([level, text]) } };
  await withSlowGit(async () => {
    captureOf(loaded)(prResult(19), ctx);
    await sleep(60);
    assert.equal((await store.updateBoard(file, (b) => board.moveTask(b, 2, 'in_progress', { sessionId: owner, now: startedAt + 10 }))).ok, true);
    await sleep(900);
  });
  const [first, later] = tasksOf(file);
  assert.deepEqual([first.status, first.prNumber], ['done', 19]);
  assert.deepEqual([later.status, later.prNumber, later.startedAt], ['in_progress', null, startedAt + 10]);
  assert.deepEqual(notices, [['info', 'Task "Arrival work" is done: PR #19']]);
});

// L23: a board this session cannot read is never guessed around. The capture is skipped, once,
// with one line; the damaged journal is left byte for byte. A directory outside every
// repository cannot even be located, and gets the same line.
test('a board this session cannot read skips the capture and says so once', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  fs.writeFileSync(file, '{not a record}\n');
  const capture = captureOf(loaded);
  const notices = [];
  const ctx = { cwd: dir, sessionManager: { getSessionId: () => 'sess-unreadable' }, ui: { notify: (text, level) => notices.push([level, text]) } };
  capture(prResult(20), ctx);
  await sleep(200);
  assert.deepEqual(notices, [['info', 'PR #20 opened, but this session could not read the tasks board: open /tasks and press p on the right one']]);
  assert.equal(fs.readFileSync(file, 'utf8'), '{not a record}\n', 'the damaged journal is never written');

  const outside = scratchDir('tasks-command-outside-');
  const outsideNotices = [];
  capture(prResult(21), { ...ctx, cwd: outside, ui: { notify: (text, level) => outsideNotices.push([level, text]) } });
  await sleep(200);
  assert.deepEqual(outsideNotices, [['info', 'PR #21 opened, but this session could not read the tasks board: open /tasks and press p on the right one']]);
});

// S5/L24: the arrival snapshot only decides WHAT the target is. The repository itself must be
// CONFIRMED by git before anything is written, so a directory git rejects — here a real checkout
// whose `.git/HEAD` was moved aside, which a pure `fs` walk still reads as a repository — is a
// skip with the guidance line, and the journal is left byte for byte.
const unreadableLine = (number) => ['info', `PR #${number} opened, but this session could not read the tasks board: open /tasks and press p on the right one`];

async function claimedCard(file, owner) {
  const made = await store.updateBoard(file, (current) => board.createTask(current, { title: 'Work in flight' }, 100));
  assert.equal(made.ok, true);
  const moved = await store.updateBoard(file, (current) => board.moveTask(current, made.task.id, 'in_progress', { sessionId: owner, now: 101 }));
  assert.equal(moved.ok, true);
  return made.task.id;
}

function captureCtx(dir, owner, notices) {
  return { cwd: dir, sessionManager: { getSessionId: () => owner }, ui: { notify: (text, level) => notices.push([level, text]) } };
}

test('a directory git rejects closes nothing and says the board is unreadable (S5/L24)', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  const owner = 'sess-owner';
  await claimedCard(file, owner);
  const before = fs.readFileSync(file);
  fs.renameSync(path.join(dir, '.git', 'HEAD'), path.join(dir, 'HEAD.saved'));
  assert.throws(
    () => execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, stdio: 'pipe' }),
    (err) => err.status === 128,
    'git itself rejects this directory as a repository',
  );
  const notices = [];
  captureOf(loaded)(prResult(17), captureCtx(dir, owner, notices));
  await sleep(200);
  assert.deepEqual(notices, [unreadableLine(17)]);
  assert.deepEqual(fs.readFileSync(file), before, 'the journal is untouched');
  assert.deepEqual([tasksOf(file)[0].status, tasksOf(file)[0].prNumber], ['in_progress', null], 'the card did not close');
});

// S5/L24(b): git CONFIRMS a repository but names a common dir that is not the snapshot's — the
// person's own `GIT_DIR` points at another checkout. The realpaths differ, so it is not this
// session's board: the capture is skipped instead of writing into the snapshot's journal.
test('a confirmed repository whose common dir differs from the snapshot closes nothing (L24)', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const other = gitCheckout();
  const file = boardFileOf(dir);
  const owner = 'sess-owner';
  await claimedCard(file, owner);
  const before = fs.readFileSync(file);
  const notices = [];
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = path.join(other, '.git');
  try {
    captureOf(loaded)(prResult(18), captureCtx(dir, owner, notices));
    await sleep(200);
  } finally {
    if (saved === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = saved;
  }
  assert.deepEqual(notices, [unreadableLine(18)]);
  assert.deepEqual(fs.readFileSync(file), before, 'the snapshot\'s journal is untouched');
  assert.deepEqual([tasksOf(file)[0].status, tasksOf(file)[0].prNumber], ['in_progress', null], 'the card did not close');
});

// S5/L24(b): the other half — two spellings of ONE repository still agree after realpath
// normalisation, so a symlinked cwd closes the card exactly as a plain one does.
test('a symlinked cwd that resolves to the same repository still closes the card (L24)', async () => {
  const { loaded } = await load();
  const real = gitCheckout();
  const link = path.join(scratchDir('tasks-command-link-'), 'linked-checkout');
  fs.symlinkSync(real, link);
  const file = boardFileOf(real);
  const owner = 'sess-owner';
  const id = await claimedCard(file, owner);
  const notices = [];
  captureOf(loaded)(prResult(19), captureCtx(link, owner, notices));
  await sleep(200);
  assert.deepEqual(notices, [['info', 'Task "Work in flight" is done: PR #19']]);
  const task = tasksOf(file).find((entry) => entry.id === id);
  assert.deepEqual([task.status, task.prNumber], ['done', 19]);
});

// S5/L24(d): with no card in progress at arrival there is nothing to decide and nothing to say,
// so a directory git rejects stays SILENT — the skip line is for a capture that had a target.
test('a directory git rejects stays silent when no card was in progress at arrival (L24)', async () => {
  const { loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  assert.equal((await store.updateBoard(file, (current) => board.createTask(current, { title: 'Backlog only' }, 100))).ok, true);
  const before = fs.readFileSync(file);
  fs.renameSync(path.join(dir, '.git', 'HEAD'), path.join(dir, 'HEAD.saved'));
  const notices = [];
  captureOf(loaded)(prResult(20), captureCtx(dir, 'sess-owner', notices));
  await sleep(200);
  assert.deepEqual(notices, []);
  assert.deepEqual(fs.readFileSync(file), before, 'the journal is untouched');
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

// D19: one session's panel, as the host hands it to `/tasks`. `keys` are pressed on the
// card it mounts, in order, which is how a person sends, moves or returns a task.
function sessionOf(dir, sessionId, host, isIdle) {
  const notices = [];
  const ctx: any = {
    cwd: dir,
    isIdle,
    sessionManager: { getSessionId: () => sessionId, getSessionName: () => undefined },
    ui: { notify: (text, level) => notices.push([level, text]) },
  };
  host.sessionCtx = ctx;
  return { ctx, notices };
}

// Press `keys` on the mounted card, wait for the effect the key promises (a send closes
// the board by itself; a manual move only asks first, so the keys that complete one include
// its `enter` confirmation), and then close the board the way `esc` does, so the panel returns.
// A key whose effect never lands fails here instead of hanging.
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

const claimLine = (text) => String(text).split('\n')[0];
const tasksOf = (file) => store.readBoard(file).board.tasks;

test('a task sent to an idle agent is claimed and dispatched once, with its claim tag (D19)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));

  const pasted = [];
  const { ctx } = sessionOf(dir, 'sess-idle', host, () => true);
  ctx.ui.pasteToEditor = (text) => pasted.push(text);
  await press(loaded, host, ctx, ['x']);
  assert.equal(host.delivered.length, 1, 'the hook lets the board\'s own text through');
  assert.equal(host.delivered[0].options, undefined, 'an idle agent gets an ordinary message');
  assert.match(claimLine(host.delivered[0].text), /^\[tasks #1 - claim \d+-sess-idl\]$/);
  assert.equal(host.delivered[0].text.split('\n')[1], '');
  // S6 and tasks-brief S3/S11: the prompt carries the title AND the description — the card's own
  // text, with no heading in front of it — inside the deep brief the send dispatches.
  assert.match(host.delivered[0].text, /\n\nT\n\ndo the thing\n\n---\n\n/);
  assert.doesNotMatch(host.delivered[0].text, /# Proposal|#1 ·|ISSUE #/, 'the task is stated once, under the tag');
  assert.match(host.delivered[0].text, /---\n\n\S/, 'and the brief follows it');
  assert.deepEqual(pasted, [], 'nothing is written to the input');
  const claimed = tasksOf(file)[0];
  assert.equal(claimed.status, 'in_progress');
  assert.equal(claimed.sessionId, 'sess-idle');
});

test('a task sent to a busy agent does nothing but say so (D22)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));

  const pasted = [];
  const editors = [];
  const { ctx, notices } = sessionOf(dir, 'sess-busy', host, () => false);
  ctx.ui.pasteToEditor = (text) => pasted.push(text);
  ctx.ui.setEditorText = (text) => pasted.push(text);
  ctx.ui.editor = async (title) => { editors.push(title); return undefined; };
  const before = fs.readFileSync(file, 'utf8');
  await press(loaded, host, ctx, ['x'], () => notices.length > 0);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'the journal is byte-identical');
  assert.deepEqual(notices, [['info', 'tasks: the agent is busy; press x again when it finishes']]);
  assert.equal(host.delivered.length, 0, 'nothing is queued and nothing is dispatched');
  assert.equal(host.swallowed.length, 0);
  assert.deepEqual(pasted, [], 'the editor is never touched');
  assert.deepEqual(editors, [], 'and no editor is opened');
  const untouched = tasksOf(file)[0];
  assert.equal(untouched.status, 'backlog', 'the card stays in Backlog');
  assert.equal(untouched.sessionId, null, 'with no owner');
  assert.equal(untouched.startedAt, null);
});

test('once the agent is idle the same card is claimed and dispatched (D22)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const busy = sessionOf(dir, 'sess-retry', host, () => false);
  await press(loaded, host, busy.ctx, ['x'], () => busy.notices.length > 0);
  assert.equal(host.delivered.length, 0);
  const idle = sessionOf(dir, 'sess-retry', host, () => true);
  await press(loaded, host, idle.ctx, ['x'], () => host.delivered.length === 1);
  assert.equal(host.delivered.length, 1, 'the retry is the one dispatch');
  assert.match(claimLine(host.delivered[0].text), /^\[tasks #1 - claim \d+-sess-ret\]$/);
  assert.equal(tasksOf(file)[0].sessionId, 'sess-retry');
  assert.equal(tasksOf(file)[0].status, 'in_progress');
});

test('the idle path still tags its prompt, the hook allows it once and swallows a second delivery (D19)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const { ctx, notices } = sessionOf(dir, 'sess-again', host, () => true);
  await press(loaded, host, ctx, ['x']);
  assert.equal(host.delivered.length, 1);
  const text = host.delivered[0].text;
  // The host gives the same text back (a restored draft, a resumed sender): the claim is
  // current but it already reached the agent, so it is swallowed whole, once.
  assert.equal(await submit(loaded, ctx, text), 'handled');
  assert.deepEqual(notices.at(-1), ['warning', 'tasks: #1 was already sent to the agent, so it was not sent again']);
  assert.equal(host.delivered.length, 1);
  assert.equal(tasksOf(file)[0].status, 'in_progress', 'and the card is untouched');
});

test('the delivered record survives a fresh extension load: the replayed claim starts no second turn (verification round 16)', async () => {
  const first = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const { ctx, notices } = sessionOf(dir, 'sess-reload', first.host, () => true);
  await press(first.loaded, first.host, ctx, ['x']);
  assert.equal(first.host.delivered.length, 1, 'the claim reaches the agent once');
  const text = first.host.delivered[0].text;
  const before = fs.readFileSync(file, 'utf8');
  // `/reload`: the host loads this extension AGAIN in the same process, and one load reads
  // this package's lib/ from disk fresh (it drops that subtree from the require cache), so
  // the hook now runs a NEW module instance for the claim record too.
  const second = await load();
  assert.notEqual(second.loaded, first.loaded, 'the test needs a second extension load');
  assert.equal(await submit(second.loaded, ctx, text), 'handled', 'the replayed claim does not start a second turn');
  assert.equal(second.host.delivered.length, 0);
  assert.deepEqual(notices.at(-1), ['warning', 'tasks: #1 was already sent to the agent, so it was not sent again']);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'and the journal is untouched');
  assert.equal(tasksOf(file)[0].status, 'in_progress');
});

test('a padded id or startedAt is the same claim, delivered once (verification round 16)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const { ctx, notices } = sessionOf(dir, 'sess-alias', host, () => true);
  const aliasOf = (startedAt) => `[tasks #01 - claim 0${startedAt}-sess-ali]\n\ndo the thing`;
  await press(loaded, host, ctx, ['x']);
  assert.equal(host.delivered.length, 1);
  const first = tasksOf(file)[0];
  assert.equal(await submit(loaded, ctx, aliasOf(first.startedAt)), 'handled', 'the alias is the same claim');
  assert.deepEqual(notices.at(-1), ['warning', 'tasks: #1 was already sent to the agent, so it was not sent again']);
  assert.equal(host.delivered.length, 1);
  // The other order: the alias reaches the agent first, then the canonical spelling repeats.
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'backlog', { sessionId: 'sess-alias', now: first.startedAt + 5 }));
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-alias', now: first.startedAt + 6 }));
  const again = tasksOf(file)[0];
  assert.equal(await submit(loaded, ctx, aliasOf(again.startedAt)), 'continue', 'the alias of the new claim reaches the agent');
  const canonical = `[tasks #1 - claim ${again.startedAt}-sess-ali]\n\ndo the thing`;
  assert.equal(await submit(loaded, ctx, canonical), 'handled', 'the canonical spelling of it repeats');
});

test('a re-sent card is a different claim: still delivered once after a reload and a repeat (verification round 16)', async () => {
  const first = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do the thing' }, 1));
  const { ctx } = sessionOf(dir, 'sess-new-claim', first.host, () => true);
  await press(first.loaded, first.host, ctx, ['x']);
  assert.equal(first.host.delivered.length, 1);
  const delivered = first.host.delivered[0].text;
  const second = await load();
  assert.equal(await submit(second.loaded, ctx, delivered), 'handled', 'the replayed claim is swallowed');
  // The owner returns the card and sends it again: a NEW claim, and therefore a new tag.
  // S15/S3: that return is a manual move, so it asks first — `enter` is the confirmation the
  // footer offers, and the card is back in backlog only once it is pressed.
  second.host.sessionCtx = ctx;
  await press(second.loaded, second.host, ctx, ['right', '<', 'enter'], () => tasksOf(file)[0].status === 'backlog');
  await press(second.loaded, second.host, ctx, ['x']);
  assert.equal(second.host.delivered.length, 1, 'the new claim reaches the agent');
  const resent = second.host.delivered[0].text;
  assert.notEqual(claimLine(resent), claimLine(delivered), 'a re-send takes a new startedAt');
  assert.equal(await submit(second.loaded, ctx, resent), 'handled', 'and it reaches the agent exactly once');
  assert.equal(second.host.delivered.length, 1);
});

test('a delete or a re-own landing in the gap between the last check and the send is swallowed (D19)', async () => {
  for (const kind of ['delete', 're-own']) {
    const { host, loaded } = await load();
    const dir = gitCheckout();
    const file = boardFileOf(dir);
    await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do it' }, 1));
    const { ctx, notices } = sessionOf(dir, 'sess-frozen', host, () => true);
    // The sender is paused right after its final ownership check and before the host
    // consumes the text: another session's write lands in exactly that window.
    host.beforeSend = async () => {
      host.beforeSend = null;
      if (kind === 'delete') {
        await store.updateBoard(file, (current) => board.deleteTask(current, 1));
        return;
      }
      await store.updateBoard(file, (current) => board.moveTask(current, 1, 'backlog', { sessionId: 'sess-frozen', now: 5 }));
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
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-quiet', now: 2 }));
  const { ctx, notices } = sessionOf(dir, 'sess-quiet', host, () => true);
  const before = fs.readFileSync(file, 'utf8');
  for (const text of [
    'a message of my own',
    '[tasks #1] Fix login',
    '[tasks #1 - claim]',
    'look: [tasks #1 - claim 2-sess-qui]',
    '\n[tasks #1 - claim 2-sess-qui]',
  ]) {
    assert.equal(await submit(loaded, ctx, text), 'continue', JSON.stringify(text));
  }
  assert.deepEqual(notices, [], 'silence: the person\'s own text is none of the board\'s business');
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'and the hook appends nothing');
});

test('a claim tag anywhere but the first characters leaves the text byte for byte (D22)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do it' }, 1));
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-loss', now: 2 }));
  const { ctx, notices } = sessionOf(dir, 'sess-loss', host, () => true);
  const stale = '[tasks #1 - claim 1-sess-los]';
  const texts = [
    // The verifier's data loss, verbatim: a stale tag quoted inside a fence used to be a
    // block delimiter, so the closing fence and the instruction after it disappeared.
    `\`\`\`\n${stale}\n\`\`\`\nDo not run it.`,
    // Prose first: it used to be dropped, or it let an invalid tagged body through.
    `My own notes.\n\n${stale}\n\nDo not run it.`,
    `Do not run it. ${stale}`,
    `look at ${stale} and nothing else`,
    `a message\nwith trailing blank lines\n\n\n`,
  ];
  for (const text of texts) {
    const result = await deliverInput(loaded, ctx, text);
    assert.equal(result.action, 'continue', JSON.stringify(text));
    assert.equal(result.text, text, `untouched: ${JSON.stringify(text)}`);
  }
  assert.deepEqual(notices, [], 'and nothing is reported');
});

test('a tag-prefixed text is never split, trimmed or transformed (D22)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do it' }, 1));
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-whole', now: 2 }));
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'U', description: 'other' }, 2));
  const { ctx, notices } = sessionOf(dir, 'sess-whole', host, () => true);
  // A current leading tag, with a fenced look-alike and blank lines below it: the whole
  // text is the board's, and the whole text passes with every line and blank intact.
  const text = `[tasks #1 - claim 2-sess-who]\n\nsee this:\n\n\`\`\`\n[tasks #2 - claim 1-sess-who]\n\`\`\`\nDo not run it.\n\n\n`;
  const result = await deliverInput(loaded, ctx, text);
  assert.equal(result.action, 'continue');
  assert.equal(result.text, text);
  assert.deepEqual(notices, []);
  // And a stale leading tag is swallowed WHOLE: no leftover prose, no transform.
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'backlog', { sessionId: 'sess-whole', now: 9 }));
  const swallowed = await deliverInput(loaded, ctx, text);
  assert.equal(swallowed.action, 'handled', 'the stale claim is swallowed whole');
  assert.notEqual(swallowed.action, 'transform', 'nothing is ever rewritten');
  assert.equal(host.delivered.length, 0, 'and nothing reaches the agent');
  assert.deepEqual(notices.at(-1), ['warning', 'tasks: #1 is no longer in progress under this session, so the text was not sent']);
});

test('an unreadable journal swallows only tag-prefixed text, with its cause (D19)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  fs.writeFileSync(file, '{not a record}\n');
  const cause = store.readBoard(file).error;
  assert.equal(typeof cause, 'string', 'the test needs the journal to be damaged');
  const { ctx, notices } = sessionOf(dir, 'sess-bad', host, () => true);
  assert.equal(await submit(loaded, ctx, '[tasks #1 - claim 2-sess-bad]\n\ndo it'), 'handled', 'fail CLOSED');
  assert.deepEqual(notices.at(-1), ['warning', `tasks: ${cause}, so the text was not sent`], 'and it names the cause');
  const told = notices.length;
  assert.equal(await submit(loaded, ctx, 'my own message'), 'continue');
  assert.equal(await submit(loaded, ctx, 'my notes: [tasks #1 - claim 2-sess-bad]'), 'continue');
  assert.equal(notices.length, told, 'untagged text is untouched even then');
  assert.equal(fs.readFileSync(file, 'utf8'), '{not a record}\n', 'the damaged journal is never written');
});

test('the hook writes nothing to the journal, whichever way it decides (D19)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do it' }, 1));
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-write', now: 2 }));
  const { ctx } = sessionOf(dir, 'sess-write', host, () => true);
  const before = fs.readFileSync(file, 'utf8');
  const current = tasksOf(file)[0];
  const tagged = `[tasks #1 - claim ${current.startedAt}-sess-wri]\n\ndo it`;
  assert.equal(await submit(loaded, ctx, tagged), 'continue', 'the current claim is delivered');
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'and no record is appended');
  await store.updateBoard(file, (current2) => board.moveTask(current2, 1, 'backlog', { sessionId: 'sess-write', now: 9 }));
  const afterRelease = fs.readFileSync(file, 'utf8');
  assert.equal(await submit(loaded, ctx, tagged), 'handled', 'the stale claim is swallowed');
  assert.equal(fs.readFileSync(file, 'utf8'), afterRelease, 'still nothing appended');
});

test('a stale tag is swallowed while the current tag stays deduplicated: current, stale, current (D19)', async () => {
  const { host, loaded } = await load();
  const dir = gitCheckout();
  const file = boardFileOf(dir);
  await store.updateBoard(file, (current) => board.createTask(current, { title: 'T', description: 'do it' }, 1));
  const { ctx, notices } = sessionOf(dir, 'sess-stale', host, () => true);
  const first = '[tasks #1 - claim 2-sess-sta]\n\ndo it';
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-stale', now: 2 }));
  assert.equal(await submit(loaded, ctx, first), 'continue', 'the first claim reaches the agent once');
  // The owner returns the card and sends it again: a NEW claim, a new tag.
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'backlog', { sessionId: 'sess-stale', now: 3 }));
  await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-stale', now: 4 }));
  const current = '[tasks #1 - claim 4-sess-sta]\n\ndo it';
  assert.equal(await submit(loaded, ctx, current), 'continue', 'the current claim reaches the agent once');
  // The OLD text comes back: swallowed, and it leaves the CURRENT claim's record alone.
  assert.equal(await submit(loaded, ctx, first), 'handled');
  assert.deepEqual(notices.at(-1), ['warning', 'tasks: #1 is no longer in progress under this session, so the text was not sent']);
  assert.equal(await submit(loaded, ctx, current), 'handled');
  assert.deepEqual(notices.at(-1), ['warning', 'tasks: #1 was already sent to the agent, so it was not sent again']);
});
