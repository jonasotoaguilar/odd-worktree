'use strict';
// S1 (odd-auto-identity): a session with NO identity takes the name of the ODD it writes
// to — once — and an identity that already exists is never replaced. Replaces
// `session-name-ownership.test.js`, whose contract ("ODD activity does not own the Pi
// session name") this feature deliberately reverses: the name is still the session's, and
// this package now seeds it when nobody else has.

const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { SHELL_SLOT, loadExtension } = require('../fixtures/load-extension.js');

const scratch = [];
after(() => {
  for (const dir of scratch) fs.rmSync(dir, { recursive: true, force: true });
  delete globalThis[SHELL_SLOT];
});

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

// A principal checkout whose own `odd/tasks/` is where the documents land.
function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-identity-repo-'));
  scratch.push(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  fs.mkdirSync(path.join(dir, 'odd', 'tasks'), { recursive: true });
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '--allow-empty', '-m', 'init']);
  return dir;
}

function makeHost(name = '') {
  const state = { name, writes: [] };
  return {
    state,
    getSessionName: () => state.name,
    setSessionName(next) {
      state.writes.push(next);
      state.name = next;
    },
  };
}

function contextFor(cwd) {
  return { cwd, sessionManager: { getSessionId: () => 'session-identity', getEntries: () => [] } };
}

// Every `tool_result` handler, in registration order, exactly as the host runs them. The
// touch record — and the name it seeds — rides this event, not `tool_call`: only a write
// that LANDED is a document this session wrote.
function fireToolResult(extension, event, ctx) {
  for (const [name, handler] of extension.hooks) {
    if (name !== 'tool_result') continue;
    handler(event, ctx);
  }
}

function writeOf(repo, relative) {
  return { toolName: 'write', arguments: { path: path.join(repo, relative) }, isError: false };
}

let repo;
beforeEach(() => {
  repo = makeRepo();
});

test('an unnamed session takes the name of the ODD it writes to', async () => {
  const host = makeHost();
  const extension = await loadExtension(host);
  fs.writeFileSync(path.join(repo, 'odd', 'tasks', 'file-card-heading.md'), 'x\n');
  fireToolResult(extension, writeOf(repo, 'odd/tasks/file-card-heading.md'), contextFor(repo));
  assert.deepEqual(host.state.writes, ['File card heading']);
  assert.equal(host.state.name, 'File card heading');
});

test('the name it set is the latch: a second ODD write never renames the session', async () => {
  const host = makeHost();
  const extension = await loadExtension(host);
  fs.writeFileSync(path.join(repo, 'odd', 'tasks', 'file-card-heading.md'), 'x\n');
  fs.writeFileSync(path.join(repo, 'odd', 'tasks', 'other-odd.md'), 'x\n');
  const ctx = contextFor(repo);
  fireToolResult(extension, writeOf(repo, 'odd/tasks/file-card-heading.md'), ctx);
  fireToolResult(extension, writeOf(repo, 'odd/tasks/other-odd.md'), ctx);
  assert.deepEqual(host.state.writes, ['File card heading']);
});

test('an identity that already exists is never replaced', async () => {
  // What the identity tool's declaration, a human rename and this module's own earlier
  // write all leave behind: a name that is somebody's answer.
  const host = makeHost('CodeGraph prompt routing release');
  const extension = await loadExtension(host);
  fs.writeFileSync(path.join(repo, 'odd', 'tasks', 'file-card-heading.md'), 'x\n');
  fireToolResult(extension, writeOf(repo, 'odd/tasks/file-card-heading.md'), contextFor(repo));
  assert.deepEqual(host.state.writes, []);
  assert.equal(host.state.name, 'CodeGraph prompt routing release');
});

test('reading an ODD document names nothing, and a failed write names nothing', async () => {
  const host = makeHost();
  const extension = await loadExtension(host);
  fs.writeFileSync(path.join(repo, 'odd', 'tasks', 'file-card-heading.md'), 'x\n');
  const ctx = contextFor(repo);
  fireToolResult(extension, { toolName: 'read', arguments: { path: path.join(repo, 'odd/tasks/file-card-heading.md') } }, ctx);
  const failed = writeOf(repo, 'odd/tasks/file-card-heading.md');
  failed.isError = true;
  fireToolResult(extension, failed, ctx);
  assert.deepEqual(host.state.writes, []);
});

test('a host without the session-name accessors still records the touch', async () => {
  // The naming rides bookkeeping that must never fail: a host that cannot name a session
  // costs the name, not the ODD record.
  const extension = await loadExtension({});
  fs.writeFileSync(path.join(repo, 'odd', 'tasks', 'file-card-heading.md'), 'x\n');
  fireToolResult(extension, writeOf(repo, 'odd/tasks/file-card-heading.md'), contextFor(repo));
  const touches = extension.entries.filter((entry) => entry.customType === 'odd-worktree.odd-touch');
  assert.equal(touches.length, 1);
});

test('a setter without a getter never names, because it cannot know a name exists', async () => {
  // Fail closed: with no way to read the name the seed cannot be one-shot, so it must not
  // happen at all — otherwise a mistyped host replaces a real identity on every touch.
  const host = makeHost('Declared subject');
  delete host.getSessionName;
  const extension = await loadExtension(host);
  const ctx = contextFor(repo);
  for (const slug of ['first-odd', 'second-odd']) {
    fs.writeFileSync(path.join(repo, 'odd', 'tasks', `${slug}.md`), 'x\n');
    fireToolResult(extension, writeOf(repo, `odd/tasks/${slug}.md`), ctx);
  }
  assert.deepEqual(host.state.writes, []);
  assert.equal(host.state.name, 'Declared subject');
});

test('a throwing setter costs the name and never the touch record', async () => {
  const host = makeHost('');
  host.setSessionName = () => {
    throw new Error('name persistence failed');
  };
  const extension = await loadExtension(host);
  fs.writeFileSync(path.join(repo, 'odd', 'tasks', 'file-card-heading.md'), 'x\n');
  fireToolResult(extension, writeOf(repo, 'odd/tasks/file-card-heading.md'), contextFor(repo));
  const touches = extension.entries.filter((entry) => entry.customType === 'odd-worktree.odd-touch');
  assert.equal(touches.length, 1);
});
