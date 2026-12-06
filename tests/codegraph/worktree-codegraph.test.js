'use strict';
// T1 (S1, S2, S3, S4): the CodeGraph preparation of a created checkout, through the two exports of
// lib/codegraph/codegraph-worktree.ts only. Nothing here runs a real codegraph, git, lock or daemon: the CLI probe,
// the command, the lock, the status verdict, the warm-up and the notify are all injected, and every
// scratch directory lives under the system temp directory and is removed here.

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { prepareWorktreeCodegraph, startWorktreeCodegraph } = require('../../lib/codegraph/codegraph-worktree.ts');

let sequence = 0;
const scratch = [];
after(() => {
  for (const dir of scratch) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

function temp(prefix) {
  sequence += 1;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}${sequence}-`)));
  scratch.push(dir);
  return dir;
}

/** A main checkout with a linked worktree of it: `.git` is a file pointing into the main `.git/worktrees`. */
function linkedWorktree(base) {
  const repo = path.join(base, 'repo');
  const worktree = path.join(base, 'wt');
  fs.mkdirSync(path.join(repo, '.git', 'worktrees', 'wt'), { recursive: true });
  fs.mkdirSync(worktree);
  fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'wt')}\n`);
  return { repo, worktree };
}

/** A plain git checkout: `.git` is a directory, so it is not a linked worktree. */
function checkout(base) {
  const dir = path.join(base, 'plain');
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  return dir;
}

/** Every SQLite database, and so every real CodeGraph index, starts with these 16 bytes. */
const INDEX_MAGIC = 'SQLite format 3\u0000';
const fakeIndex = (payload = 'payload') => INDEX_MAGIC + payload;

function writeIndex(root, payload) {
  fs.mkdirSync(path.join(root, '.codegraph'), { recursive: true });
  fs.writeFileSync(path.join(root, '.codegraph', 'codegraph.db'), fakeIndex(payload));
}

/** The CLI probe as an injected seam: one function per answer, which is also its cache key. */
const probe = (present) => () => present;

/** A command seam that records the fixed argv it was given and answers the test's own verdict. */
function recordings(answer) {
  const calls = [];
  const run = async (args, cwd) => {
    calls.push({ args: [...args], cwd });
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { calls, run };
}

/** The one index lock this test needs: it is never held, and it adopts the pid it was given. */
function fakeLock(log = []) {
  return {
    acquire: (project, options) => {
      log.push(`acquire:${(options && options.kind) || 'init'}:${project}`);
      return { status: 'acquired', adopt: () => {}, release: () => log.push('release') };
    },
    isHeld: () => false,
    isInitRunning: () => false,
  };
}

/** A warm-up seam: it records the root it was asked for and answers the outcome the test wants. */
function warming(answer = true) {
  const roots = [];
  return { roots, warm: async (root) => { roots.push(root); return answer; } };
}

// ---- S3: a created worktree is seeded from the main index, warmed, and said so ----

test('S3: a created worktree with no index is seeded from the main checkout and warmed', async () => {
  const base = temp('wtcg-seed-');
  const { repo, worktree } = linkedWorktree(base);
  writeIndex(repo, 'main');
  const { calls, run } = recordings(true);
  const warm = warming(true);
  const started = startWorktreeCodegraph({
    cwd: worktree,
    env: {},
    hasBinary: probe(true),
    lock: fakeLock(),
    sync: null,
    codegraphBusy: () => false,
    run,
    warm: warm.warm,
  });

  // The create is answered at once: the background work is handed back, never awaited.
  assert.equal(started.started, true);
  const result = await started.settled;
  assert.deepEqual(result.index, { action: 'seed', ok: true });
  assert.equal(result.warm, 'ok');
  assert.deepEqual(result.notice, { text: 'CodeGraph ready: seed', level: 'info' });
  assert.deepEqual(calls.map((call) => call.args), [['sync', '-q']], 'a seed is reconciled by one sync');
  assert.equal(calls[0].cwd, worktree, 'the sync runs in the created checkout');
  assert.equal(fs.readFileSync(path.join(worktree, '.codegraph', 'codegraph.db'), 'utf8'), fakeIndex('main'), 'the copy is the main index');
  assert.deepEqual(warm.roots, [worktree], 'the checkout that got the index is warmed once');
});

// ---- S3: a claimed worktree with its own current index is synced ----

test('S3: a claimed worktree that has its own current index is synced', async () => {
  const base = temp('wtcg-sync-');
  const { worktree } = linkedWorktree(base);
  writeIndex(worktree, 'own');
  const { calls, run } = recordings(true);
  const warm = warming(true);
  const started = startWorktreeCodegraph({
    cwd: worktree,
    env: {},
    hasBinary: probe(true),
    lock: fakeLock(),
    sync: null,
    codegraphBusy: () => false,
    status: () => ({ action: 'sync', engine: {} }),
    run,
    warm: warm.warm,
  });

  const result = await started.settled;
  assert.deepEqual(result.index, { action: 'sync', ok: true });
  assert.equal(result.warm, 'ok');
  assert.deepEqual(result.notice, { text: 'CodeGraph ready: sync', level: 'info' });
  assert.deepEqual(calls.map((call) => call.args), [['sync', '-q']], 'a current index is only synced');
  assert.deepEqual(warm.roots, [worktree]);
});

// ---- S3: a verdict that asks for a rebuild runs `codegraph index` ----

test('S3: a status verdict that asks for a rebuild runs codegraph index and says so', async () => {
  const base = temp('wtcg-rebuild-');
  const { worktree } = linkedWorktree(base);
  writeIndex(worktree, 'stale');
  const { calls, run } = recordings(true);
  const warm = warming(true);
  const started = startWorktreeCodegraph({
    cwd: worktree,
    env: {},
    hasBinary: probe(true),
    lock: fakeLock(),
    sync: null,
    codegraphBusy: () => false,
    status: () => ({ action: 'rebuild', engine: { engineVersion: '0.9.0' } }),
    run,
    warm: warm.warm,
  });

  const result = await started.settled;
  assert.deepEqual(result.index, { action: 'index', ok: true, engine: { engineVersion: '0.9.0' } });
  assert.equal(result.warm, 'ok');
  assert.deepEqual(result.notice, { text: 'CodeGraph ready: index', level: 'info' });
  assert.deepEqual(calls.map((call) => call.args), [['index', '-q']], 'a rebuild replaces the index instead of syncing it');
  assert.equal(fs.existsSync(path.join(worktree, '.codegraph', '.rebuild-backup')), false, 'a rebuild that worked keeps no copy');
  assert.deepEqual(warm.roots, [worktree]);
});

// ---- S4: nothing to seed from means an init ----

test('S4: a checkout with no index and no main index to seed from is initialised', async () => {
  const base = temp('wtcg-init-');
  const dir = checkout(base);
  const { calls, run } = recordings(true);
  const warm = warming(true);
  const started = startWorktreeCodegraph({
    cwd: dir,
    env: {},
    hasBinary: probe(true),
    lock: fakeLock(),
    sync: null,
    codegraphBusy: () => false,
    run,
    warm: warm.warm,
  });

  const result = await started.settled;
  assert.deepEqual(result.index, { action: 'init', ok: true });
  assert.equal(result.warm, 'ok');
  assert.deepEqual(result.notice, { text: 'CodeGraph ready: init', level: 'info' });
  assert.deepEqual(calls.map((call) => call.args), [['init', '-y']]);
  assert.equal(calls[0].cwd, dir);
  assert.deepEqual(warm.roots, [dir]);
});

// ---- S2: the CLI alone refuses, and nothing is started or left behind ----

test('S2: without the CLI nothing starts and no command runs', async () => {
  const base = temp('wtcg-nocli-');
  const { worktree } = linkedWorktree(base);
  const { calls, run } = recordings(true);
  const warm = warming(true);
  const started = startWorktreeCodegraph({
    cwd: worktree,
    env: {},
    hasBinary: probe(false),
    run,
    warm: warm.warm,
  });

  assert.equal(started.started, false, 'the create is told it started nothing');
  assert.equal(await started.settled, undefined, 'and the promise it holds answers nothing');
  assert.deepEqual(calls, [], 'no command ran');
  assert.deepEqual(warm.roots, [], 'no daemon was warmed');
  assert.equal(fs.existsSync(path.join(worktree, '.codegraph')), false, 'no directory was left behind');
});

test('S2: the opt-out and a read-only role start nothing', async () => {
  const base = temp('wtcg-skip-');
  const { worktree } = linkedWorktree(base);
  const { calls, run } = recordings(true);
  const warm = warming(true);

  const optedOut = startWorktreeCodegraph({
    cwd: worktree,
    env: { ODD_WORKTREE_CODEGRAPH_INDEX: '0' },
    hasBinary: probe(true),
    run,
    warm: warm.warm,
  });
  assert.equal(optedOut.started, false, 'the documented opt-out starts nothing');
  assert.equal(await optedOut.settled, undefined);
  assert.equal(optedOut.started, false);

  // A child whose tools write no file (verify, the judges) reads the index and never writes it.
  const readOnly = startWorktreeCodegraph({
    cwd: worktree,
    env: { GENTLE_PI_AGENTS_CHILD: '1', GENTLE_PI_AGENTS_REQUESTED_TOOLS: 'bash,read' },
    hasBinary: probe(true),
    run,
    warm: warm.warm,
  });
  assert.equal(readOnly.started, false, 'a read-only role starts nothing');
  assert.equal(await readOnly.settled, undefined);

  // The same rule inside the preparation itself, and a skip carries no notice at all.
  const prepared = await prepareWorktreeCodegraph({
    cwd: worktree,
    env: { GENTLE_PI_AGENTS_CHILD: '1', GENTLE_PI_AGENTS_REQUESTED_TOOLS: 'bash,read' },
    hasBinary: probe(true),
    lock: fakeLock(),
    sync: null,
    run,
    warm: warm.warm,
  });
  assert.deepEqual(prepared.index, { action: 'none', ok: true, skipped: 'read-only' });
  assert.equal(prepared.warm, 'skipped');
  assert.equal(prepared.notice, undefined, 'a skip is never announced as ready');

  assert.deepEqual(calls, [], 'no command ran for any of the three');
  assert.deepEqual(warm.roots, []);
  assert.equal(fs.existsSync(path.join(worktree, '.codegraph')), false, 'nothing was created');
});

test('S2: a directory with nothing to index starts, settles and notifies nothing', async () => {
  const base = temp('wtcg-none-');
  const dir = path.join(base, 'loose');
  fs.mkdirSync(dir);
  const { calls, run } = recordings(true);
  const started = startWorktreeCodegraph({
    cwd: dir,
    env: {},
    hasBinary: probe(true),
    run,
    warm: warming(true).warm,
  });

  assert.equal(started.started, true, 'the decision was started');
  const result = await started.settled;
  assert.deepEqual(result.index, { action: 'none', ok: true });
  assert.equal(result.warm, 'skipped');
  assert.equal(result.notice, undefined, 'an action nobody took is announced as nothing');
  assert.deepEqual(calls, []);
  assert.equal(fs.existsSync(path.join(dir, '.codegraph')), false);
});

// ---- S2: a failing preparation never rejects ----

test('S2: a failing command never rejects and is reported as not ok', async () => {
  const base = temp('wtcg-fail-');
  const dir = checkout(base);
  const warm = warming(true);
  const started = startWorktreeCodegraph({
    cwd: dir,
    env: {},
    hasBinary: probe(true),
    lock: fakeLock(),
    sync: null,
    codegraphBusy: () => false,
    run: recordings(false).run,
    warm: warm.warm,
  });

  assert.equal(started.started, true);
  const result = await started.settled;
  assert.deepEqual(result.index, { action: 'init', ok: false });
  assert.equal(result.warm, 'skipped', 'a failed init leaves nothing to warm');
  assert.equal(result.notice.level, 'warning');
  assert.match(result.notice.text, /codegraph init failed/);
  assert.deepEqual(warm.roots, []);
  assert.equal(fs.existsSync(path.join(dir, '.codegraph')), false, 'a failed run leaves no index behind');
});

test('S2: a command that throws never rejects the preparation either', async () => {
  const base = temp('wtcg-throw-');
  const dir = checkout(base);
  const started = startWorktreeCodegraph({
    cwd: dir,
    env: {},
    hasBinary: probe(true),
    lock: fakeLock(),
    sync: null,
    codegraphBusy: () => false,
    run: recordings(new Error('boom')).run,
    warm: warming(true).warm,
  });

  assert.equal(started.started, true);
  const result = await started.settled;
  assert.equal(result.index.ok, false);
  assert.equal(result.warm, 'skipped');
  assert.equal(fs.existsSync(path.join(dir, '.codegraph')), false);
});

// ---- S2: the notice belongs to the caller that asked for one ----

test('S2: the caller gets exactly one notice, and a throwing notify never escapes', async () => {
  const base = temp('wtcg-notify-');
  const dir = checkout(base);
  const notices = [];
  const started = startWorktreeCodegraph({
    cwd: dir,
    env: {},
    hasBinary: probe(true),
    lock: fakeLock(),
    sync: null,
    codegraphBusy: () => false,
    run: recordings(true).run,
    warm: warming(true).warm,
    notify: (notice) => notices.push(notice),
  });

  await started.settled;
  assert.deepEqual(notices, [{ text: 'CodeGraph ready: init', level: 'info' }], 'one notice, the action and its level');

  const other = checkout(temp('wtcg-notify-throw-'));
  const throwing = startWorktreeCodegraph({
    cwd: other,
    env: {},
    hasBinary: probe(true),
    lock: fakeLock(),
    sync: null,
    codegraphBusy: () => false,
    run: recordings(true).run,
    warm: warming(true).warm,
    notify: () => { throw new Error('no ui here'); },
  });
  const result = await throwing.settled;
  assert.deepEqual(result.index, { action: 'init', ok: true }, 'the work still happened');
  assert.deepEqual(result.notice, { text: 'CodeGraph ready: init', level: 'info' });
});

// ---- S2: the work is behind the answer, never in front of it ----

test('S2: the answer comes before the preparation finishes', async () => {
  const base = temp('wtcg-async-');
  const dir = checkout(base);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const started = startWorktreeCodegraph({
    cwd: dir,
    env: {},
    hasBinary: probe(true),
    lock: fakeLock(),
    sync: null,
    codegraphBusy: () => false,
    run: async (args, cwd) => {
      calls.push({ args: [...args], cwd });
      return gate;
    },
    warm: warming(true).warm,
  });

  // The command is already running, so the preparation is in flight while the answer stands finished.
  assert.equal(started.started, true);
  assert.deepEqual(calls.map((call) => call.args), [['init', '-y']]);
  let answered = false;
  started.settled.then(() => { answered = true; }, () => { answered = true; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(answered, false, 'the preparation had not settled when the create answered');

  release(true);
  const result = await started.settled;
  assert.equal(answered, true);
  assert.deepEqual(result.index, { action: 'init', ok: true });
  assert.deepEqual(result.notice, { text: 'CodeGraph ready: init', level: 'info' });
});
