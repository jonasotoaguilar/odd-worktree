'use strict';
// tasks-board T4 (S5): `lib/tasks/tasks-pr-capture.ts` — did this bash result create a
// pull request, and which number?
//
// Contract under test: only a SUCCESSFUL `gh pr create` in command position
// counts; a mention in an argument, a failed call, another `gh` verb and output
// without a pull request URL name nothing; the number is the last pull request
// URL the output prints. The capture reads ONE line the shell would read as one
// command: a `#` that starts a word is a comment and a heredoc or a second line
// is not that command, so a create the shell never ran never closes a card (L25).

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const board = require('../../lib/tasks/tasks-board.ts');
const store = require('../../lib/tasks/tasks-board-store.ts');
const { loadExtension } = require('../fixtures/load-extension.ts');
const { bashCreatesPullRequest } = require('../../lib/issues/issues-bash-mutation.ts');
const { pullRequestNumberFromResult } = require('../../lib/tasks/tasks-pr-capture.ts');

const URL12 = 'Creating pull request for feat/x into main in o/r\n\nhttps://github.com/o/r/pull/12\n';

describe('bashCreatesPullRequest', () => {
  test('recognises gh pr create in command position, whatever surrounds it', () => {
    for (const command of [
      'gh pr create --title t --body b',
      '  gh pr create',
      'cd x && gh pr create --fill',
      'git push -u origin HEAD && gh pr create --fill',
      '/usr/bin/gh pr create',
      'GH_TOKEN=x gh pr create',
      'env FOO=1 gh pr create --draft',
      'gh pr create --title "a && b"',
    ]) assert.equal(bashCreatesPullRequest(command), true, command);
  });

  test('ignores a mention, another verb and non-commands', () => {
    for (const command of [
      'echo "gh pr create"',
      'git commit -m "gh pr create later"',
      'gh pr view 12',
      'gh pr merge 12',
      'gh issue create',
      'ggh pr create',
      '',
      undefined,
      42,
    ]) assert.equal(bashCreatesPullRequest(command), false, String(command));
  });
});

describe('pullRequestNumberFromResult', () => {
  test('answers the number of a successful create', () => {
    assert.equal(pullRequestNumberFromResult({ command: 'gh pr create --fill', text: URL12, isError: false }), 12);
  });

  test('takes the last pull request URL the output prints', () => {
    const text = 'see https://github.com/o/r/pull/3 for context\nhttps://github.com/o/r/pull/41';
    assert.equal(pullRequestNumberFromResult({ command: 'gh pr create', text, isError: false }), 41);
  });

  test('a failed call, another command or output without a URL answers null', () => {
    assert.equal(pullRequestNumberFromResult({ command: 'gh pr create', text: URL12, isError: true }), null);
    assert.equal(pullRequestNumberFromResult({ command: 'gh pr view 12', text: URL12, isError: false }), null);
    assert.equal(pullRequestNumberFromResult({ command: 'gh pr create', text: 'a pull request already exists', isError: false }), null);
    assert.equal(pullRequestNumberFromResult({ command: 'gh pr create', text: undefined, isError: false }), null);
    assert.equal(pullRequestNumberFromResult(null), null);
  });
});

// L25 (round 18): in real Bash a `#` at the start of a word begins a comment to the
// end of the line, so `printf … # existing PR; gh pr create --fill` creates nothing.
// The capture answers null for a command carrying an unquoted comment, a heredoc or a
// newline outside quotes: a missed capture is recoverable with `p`, a false one closes
// a card Done for a PR nobody opened.
describe('pullRequestNumberFromResult refuses a command it cannot read as one line', () => {
  const created = (command) => pullRequestNumberFromResult({ command, text: URL12, isError: false });

  test('the verifier command runs only printf, so it closes nothing', () => {
    const command = "printf '%s\n' 'https://github.com/acme/widget/pull/71' # existing PR; gh pr create --fill";
    const run = spawnSync('bash', ['-x', '-c', command], { encoding: 'utf8' });
    assert.equal(run.status, 0);
    assert.match(run.stdout, /https:\/\/github\.com\/acme\/widget\/pull\/71/, 'printf printed the old URL');
    assert.doesNotMatch(run.stderr, /gh/, 'the trace proves no gh ran');
    assert.equal(created(command), null);
  });

  test('a comment anywhere in the command is refused, conservatively', () => {
    // The shell would create the pull request here and only then reach the comment, and
    // the capture still refuses: proving the create is the LAST thing the call did is
    // more than reading one line back, so the person links it with `p`.
    assert.equal(created('gh pr create --fill # open it'), null);
    assert.equal(created('gh pr create --fill #open it'), null);
    assert.equal(created('# note\ngh pr create --fill'), null);
    assert.equal(created('gh pr create --fill; # note'), null);
  });

  test('a heredoc and a second command line are refused', () => {
    assert.equal(created('cat <<EOF && gh pr create --fill'), null, 'a heredoc');
    assert.equal(created('git push\ngh pr create --fill'), null, 'two commands on separate lines');
    assert.equal(created('printf x\n\ngh pr create --fill\n'), null, 'a blank line between them changes nothing');
  });

  test('a `#` inside a word, quoted, parameter or escaped is not a comment', () => {
    for (const command of [
      'gh pr create --fill --body foo#bar',
      'gh pr create --fill --head a#b',
      'gh pr create --fill --body https://x/y#z',
      'gh pr create --fill --body "https://x/y#z"',
      "gh pr create --fill --body '#'",
      'gh pr create --fill --body "#"',
      "gh pr create --fill --body 'a b # c'",
      'gh pr create --fill --body $#',
      'gh pr create --fill --title x${#var}',
      'gh pr create --fill --body \\#',
      "gh pr create --fill --body 'a << b'",
    ]) assert.equal(created(command), 12, command);
  });

  test('a continued line and blank lines around one command are still one command', () => {
    assert.equal(created('gh pr \\\ncreate --fill'), 12, 'a backslash-newline continues the command');
    assert.equal(created('\ngh pr create --fill\n\n'), 12, 'blank lines add no command');
  });

  test('the earlier accepted forms are still accepted', () => {
    for (const command of [
      'gh pr create --fill',
      'gh pr create --fill 2>&1',
      'git push && gh pr create --fill',
      'cd x && gh pr create --title t --body b',
    ]) assert.equal(created(command), 12, command);
  });
});

// S8 verification round: the same seam and the same wrong-number risk as the issue capture, so
// the pull-request capture refuses a result that does not name the checkout's own repository.
// The bug is in the shared cause, not in a behaviour the request named.
describe('pullRequestNumberFromResult refuses a pull request of another repository', () => {
  const repository = 'o/local';

  test('a create in another repository is refused', () => {
    assert.equal(pullRequestNumberFromResult({
      command: 'gh pr create -R o/other --fill',
      text: 'https://github.com/o/other/pull/71\n', isError: false, repository,
    }), null, 'a command that targets another repository');
    assert.equal(pullRequestNumberFromResult({
      command: 'gh pr create --repo=o/other --fill',
      text: 'https://github.com/o/other/pull/71\n', isError: false, repository,
    }), null, 'the long spelling of the same flag');
    assert.equal(pullRequestNumberFromResult({
      command: 'gh pr create --fill',
      text: 'https://github.com/o/other/pull/71\n', isError: false, repository,
    }), null, 'the created URL alone names another repository');
    assert.equal(pullRequestNumberFromResult({
      command: 'gh pr create -R o/other --fill',
      text: 'https://github.com/o/local/pull/71\n', isError: false, repository,
    }), null, 'the flag wins over a URL the same call printed');
  });

  test('a pull request of the checkout\'s own repository is kept', () => {
    for (const text of [
      'https://github.com/o/local/pull/71',
      'https://github.com/O/Local/pull/71',
      'https://github.com/o/local/pull/71/',
    ]) assert.equal(pullRequestNumberFromResult({ command: 'gh pr create --fill', text, isError: false, repository }), 71, text);
    assert.equal(pullRequestNumberFromResult({
      command: 'gh pr create -R o/local --fill',
      text: 'https://github.com/o/local/pull/71', isError: false, repository,
    }), 71);
  });

  test('a checkout that names no repository keeps today\'s behaviour', () => {
    for (const value of [undefined, null, '']) {
      assert.equal(pullRequestNumberFromResult({
        command: 'gh pr create --fill',
        text: 'https://github.com/o/other/pull/71',
        isError: false,
        repository: value,
      }), 71, String(value));
    }
  });

  // L13(b): with a local origin, `gh pr create --title '--repo=owner/other' --body details`
  // created a LOCAL pull request and the capture refused it, so a real PR was never recorded
  // and the card stayed in progress. The override is read from the ARGUMENTS: a `--repo=`
  // inside a quoted title is the title's text, and only a whole token is a flag.
  test('a `--repo=` inside a quoted title is not a repository override', () => {
    const text = 'https://github.com/o/local/pull/71\n';
    for (const command of [
      "gh pr create --title '--repo=o/other' --body details",
      'gh pr create --title "--repo=o/other" --body details',
      "gh pr create --title '--repo o/other' --body details",
      "gh pr create --body '--repo=o/other' --fill",
    ]) assert.equal(pullRequestNumberFromResult({ command, text, isError: false, repository }), 71, command);
    // The same title beside a real override still names the other repository.
    assert.equal(pullRequestNumberFromResult({
      command: "gh pr create --title '--repo=o/local' -R o/other --fill", text, isError: false, repository,
    }), null, 'a real override beside the text is still read');
  });

  // L13(a): the host is part of the repository. With origin `github.com/owner/local`, a create
  // naming `github.example/owner/local` is another repository, even though the owner and name
  // read the same. A bare `owner/repo` carries no host, so it matches on owner and name alone.
  test('the same owner and name on another host is not local', () => {
    const command = 'gh pr create --fill';
    assert.equal(pullRequestNumberFromResult({
      command, text: 'https://github.example/o/local/pull/71\n', isError: false, repository: 'github.com/o/local',
    }), null, 'the created URL names another host');
    assert.equal(pullRequestNumberFromResult({
      command: 'gh pr create -R github.example/o/local --fill',
      text: 'https://github.example/o/local/pull/71\n', isError: false, repository: 'github.com/o/local',
    }), null, 'the flag names another host');
    assert.equal(pullRequestNumberFromResult({
      command: 'gh pr create -R o/local --fill',
      text: 'https://github.example/o/local/pull/71\n', isError: false, repository: 'https://github.com/o/local',
    }), null, 'a bare flag matches the name, the created URL still names another host');
    assert.equal(pullRequestNumberFromResult({
      command, text: 'https://github.com/o/local/pull/71\n', isError: false, repository: 'o/local',
    }), 71, 'a checkout that names no host matches on owner and name');
    assert.equal(pullRequestNumberFromResult({
      command: 'gh pr create -R github.com/o/local --fill',
      text: 'https://github.com/o/local/pull/71\n', isError: false, repository: 'git@github.com:o/local.git',
    }), 71, 'the same host, spelled differently');
  });
});

// ---------------------------------------------------------------------------
// The extension's `tool_result` observation, through the real extension load: a pull request
// opened in ANOTHER repository is no capture here, exactly like the issue capture.
// ---------------------------------------------------------------------------
const scratch = [];
after(() => {
  for (const entry of scratch) fs.rmSync(entry, { recursive: true, force: true });
});

function scratchDir(prefix) {
  const entry = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  scratch.push(entry);
  return entry;
}

function gitCheckout(origin?) {
  const entry = scratchDir('tasks-pr-repo-');
  execFileSync('git', ['init', '-q'], { cwd: entry });
  if (origin !== undefined) execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: entry });
  return entry;
}

const boardFileOf = (entry) => path.join(entry, '.git', store.BOARD_FILE_NAME);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('the extension observation refuses another repository\'s pull request', () => {
  let capture = null;

  before(async () => {
    const loaded = await loadExtension({});
    capture = loaded.hooks.find(([name, handler]) => name === 'tool_result'
      && handler.toString().includes('runTasksPieces("tool_result"'))?.[1] ?? null;
    assert.equal(typeof capture, 'function', 'the core keeps one tool_result observation that runs the board\'s pull-request capture');
  });

  const claimedCard = async (file, owner) => {
    const made = await store.updateBoard(file, (current) => board.createTask(current, { title: 'Work in flight' }, 100));
    assert.equal(made.ok, true);
    const moved = await store.updateBoard(file, (current) => board.moveTask(current, made.task.id, 'in_progress', { sessionId: owner, now: 101 }));
    assert.equal(moved.ok, true);
    return made.task.id;
  };

  const result = (command, text) => ({
    type: 'tool_result', toolName: 'bash', input: { command },
    content: [{ type: 'text', text }], isError: false,
  });

  const ctxOf = (cwd, owner, notices) => ({
    cwd,
    sessionManager: { getSessionId: () => owner },
    ui: { notify: (text, level) => notices.push([level, text]) },
  });

  const taskOf = (file, id) => store.readBoard(file).board.tasks.find((entry) => entry.id === id);

  test('a pull request opened in another repository closes nothing and says nothing', async () => {
    const dir = gitCheckout('https://github.com/owner/local');
    const file = boardFileOf(dir);
    const id = await claimedCard(file, 'sess-pr');
    const before = fs.readFileSync(file);
    const notices = [];
    capture(result('gh pr create -R owner/other --fill', 'https://github.com/owner/other/pull/71'), ctxOf(dir, 'sess-pr', notices));
    await sleep(250);
    assert.deepEqual(notices, [], 'a pull request of another repository is never announced');
    assert.deepEqual(fs.readFileSync(file), before, 'the local journal is byte-identical');
    const task = taskOf(file, id);
    assert.deepEqual([task.status, task.prNumber], ['in_progress', null], 'the card keeps working');
  });

  test('a pull request URL naming another repository is refused though the command names none', async () => {
    const dir = gitCheckout('git@github.com:owner/local.git');
    const file = boardFileOf(dir);
    const id = await claimedCard(file, 'sess-pr');
    const before = fs.readFileSync(file);
    const notices = [];
    capture(result('gh pr create --fill', 'https://github.com/owner/other/pull/71'), ctxOf(dir, 'sess-pr', notices));
    await sleep(250);
    assert.deepEqual(notices, []);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.deepEqual([taskOf(file, id).status, taskOf(file, id).prNumber], ['in_progress', null]);
  });

  test('a pull request of the checkout\'s own repository still closes the card', async () => {
    const dir = gitCheckout('https://github.com/owner/local');
    const file = boardFileOf(dir);
    const id = await claimedCard(file, 'sess-pr');
    const notices = [];
    capture(result('gh pr create -R owner/local --fill', 'https://github.com/owner/local/pull/71'), ctxOf(dir, 'sess-pr', notices));
    await sleep(250);
    const task = taskOf(file, id);
    assert.deepEqual([task.status, task.prNumber], ['done', 71]);
    assert.deepEqual(notices, [['info', 'Task "Work in flight" is done: PR #71']]);
  });

  test('a checkout with no origin still closes the card its create printed', async () => {
    const dir = gitCheckout();
    const file = boardFileOf(dir);
    const id = await claimedCard(file, 'sess-pr');
    const notices = [];
    capture(result('gh pr create -R owner/other --fill', 'https://github.com/owner/other/pull/71'), ctxOf(dir, 'sess-pr', notices));
    await sleep(250);
    const task = taskOf(file, id);
    assert.deepEqual([task.status, task.prNumber], ['done', 71]);
    assert.deepEqual(notices, [['info', 'Task "Work in flight" is done: PR #71']]);
  });

  // L13(a), end to end: the origin's HOST must reach the capture, so a create naming the same
  // owner and name on another host is not this checkout's. Before the fix the origin was folded
  // to `owner/local`, so `github.example/owner/local` looked local and closed the card.
  test('the same owner and name on another host closes nothing', async () => {
    const dir = gitCheckout('https://github.com/owner/local');
    const file = boardFileOf(dir);
    const id = await claimedCard(file, 'sess-pr');
    const before = fs.readFileSync(file);
    const notices = [];
    capture(result('gh pr create -R github.example/owner/local --fill', 'https://github.example/owner/local/pull/71'), ctxOf(dir, 'sess-pr', notices));
    await sleep(250);
    assert.deepEqual(notices, [], 'another host\'s pull request is never announced');
    assert.deepEqual(fs.readFileSync(file), before, 'the local journal is byte-identical');
    const task = taskOf(file, id);
    assert.deepEqual([task.status, task.prNumber], ['in_progress', null], 'the card keeps working');
  });
});
