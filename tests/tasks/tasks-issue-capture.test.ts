'use strict';
// S8 (T6): the issue capture — the pure detector (`lib/tasks/tasks-issue-capture.ts`), its
// controller half (`onIssueCreated`) and the `tool_result` observation that feeds them.
//
// Contract under test: only a SUCCESSFUL `gh issue create` that the call ENDED with and
// whose output prints the new issue's URL names a number. A view, a comment, a close and an
// edit create nothing; a mention inside an argument is not a command; and a command the
// shell reads as more than one line (a comment, a second line) or as something else (a
// create followed by another command, `--help`, a background create) proves nothing. The
// number that arrives associates the ONE in-progress task the session (or its `/warp`
// lineage) claimed: `issue` becomes that number and `createIssue` goes away, while a card
// that already carries an issue is never overwritten. No card at arrival, several cards, a
// claim that changed after arrival, and a checkout git does not confirm all leave every
// journal byte exactly as it was.

const { test, describe, beforeEach, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const board = require('../../lib/tasks/tasks-board.ts');
const store = require('../../lib/tasks/tasks-board-store.ts');
const controller = require('../../lib/tasks/tasks-controller.ts');
const { issueNumberFromResult } = require('../../lib/tasks/tasks-issue-capture.ts');
const { loadExtension } = require('../fixtures/load-extension.ts');

const ISSUE_URL = 'Creating issue in o/r\n\nhttps://github.com/o/r/issues/12\n';

// ---------------------------------------------------------------------------
// The pure detector: one `bash` result in, the number of the issue it CREATED out.
// ---------------------------------------------------------------------------
describe('issueNumberFromResult', () => {
  const created = (command) => issueNumberFromResult({ command, text: ISSUE_URL, isError: false });

  test('answers the number of a successful gh issue create', () => {
    for (const command of [
      'gh issue create --title t --body b',
      '  gh issue create',
      'cd x && gh issue create --title t',
      'git push -u origin HEAD && gh issue create',
      '/usr/bin/gh issue create',
      'GH_TOKEN=x gh issue create',
      'env FOO=1 gh issue create',
      'gh issue create --title "a && b"',
      'gh issue create --fill 2>&1',
    ]) assert.equal(created(command), 12, command);
  });

  test('takes the last issue URL the output prints', () => {
    const text = 'see https://github.com/o/r/issues/3 for context\nhttps://github.com/o/r/issues/41';
    assert.equal(issueNumberFromResult({ command: 'gh issue create', text, isError: false }), 41);
  });

  test('a view, a comment, a close and an edit are not a creation', () => {
    for (const command of [
      'gh issue view 12',
      'gh issue comment 12 --body fixed',
      'gh issue close 12',
      'gh issue edit 12 --title x',
      'gh issue list',
      'gh issue reopen 12',
      'gh pr create --fill',
      'gh pr view 12',
    ]) assert.equal(created(command), null, command);
  });

  test('a failed call, a mention and output without an issue URL answer null', () => {
    assert.equal(issueNumberFromResult({ command: 'gh issue create', text: ISSUE_URL, isError: true }), null);
    assert.equal(created('echo "gh issue create"'), null);
    assert.equal(created('git commit -m "gh issue create later"'), null);
    assert.equal(created(undefined), null);
    assert.equal(created(42), null);
    assert.equal(issueNumberFromResult({ command: 'gh issue create', text: 'the issue already exists', isError: false }), null);
    assert.equal(issueNumberFromResult({ command: 'gh issue create', text: undefined, isError: false }), null);
    assert.equal(issueNumberFromResult(null), null);
  });

  test('a pull request URL, a sentence and a suffixed path name no issue', () => {
    assert.equal(issueNumberFromResult({
      command: 'gh issue create', text: 'https://github.com/o/r/pull/12\n', isError: false,
    }), null, 'a pull request number is not an issue');
    assert.equal(issueNumberFromResult({
      command: 'gh issue create', text: 'Created https://github.com/o/r/issues/12\n', isError: false,
    }), null, 'the URL must be the whole line');
    assert.equal(issueNumberFromResult({
      command: 'gh issue create', text: 'https://github.com/o/r/issues/12/files\n', isError: false,
    }), null, 'a path under the issue is not its line');
  });

  // The same shell reading the pull-request capture pins: a `#` at the start of a word
  // begins a comment to the end of the line, so `printf … # existing; gh issue create`
  // creates nothing.
  test('a create the shell never ran as its one last command answers null', () => {
    assert.equal(created("printf '%s\\n' 'https://github.com/o/r/issues/12' # existing; gh issue create"), null);
    assert.equal(created('gh issue create --title t # open it'), null, 'a comment anywhere is refused, conservatively');
    assert.equal(created('gh issue create\ngh issue view 12'), null, 'two commands on separate lines');
    assert.equal(created('gh issue create; gh issue view 12'), null, 'the create is not the command it ended with');
    assert.equal(created('gh issue create --help'), null, 'usage creates nothing');
    assert.equal(created('gh issue create -h'), null);
    assert.equal(created('gh issue create &'), null, 'a background create has no status of its own');
    assert.equal(created('false || gh issue create'), null, 'a create behind `||` ran only if the left side failed');
    assert.equal(created('cat <<EOF && gh issue create'), null, 'a heredoc is not one command');
  });

  test('a continued line and blank lines around one command are still one command', () => {
    assert.equal(created('gh issue \\\ncreate --title t'), 12);
    assert.equal(created('\ngh issue create\n\n'), 12);
    assert.equal(created('gh issue create --title "a # b"'), 12, 'a quoted # is text');
  });

  test('never throws into the host', () => {
    for (const value of [null, undefined, 42, 'gh issue create', [], {}, { command: 42 }]) {
      assert.doesNotThrow(() => issueNumberFromResult(value));
    }
  });

  // S8 verification round: the checkout's origin is `owner/local`, and the verifier's run of a
  // `gh issue create -R owner/other` inside that checkout linked #31 to the LOCAL card. A
  // created issue that does not name this checkout's own repository is no number here.
  test('an issue created in another repository is refused', () => {
    const repository = 'o/local';
    assert.equal(issueNumberFromResult({
      command: 'gh issue create -R o/other --title t',
      text: 'https://github.com/o/other/issues/31\n', isError: false, repository,
    }), null, 'a command that targets another repository');
    assert.equal(issueNumberFromResult({
      command: 'gh issue create --repo o/other --title t',
      text: 'https://github.com/o/other/issues/31\n', isError: false, repository,
    }), null, 'the long spelling of the same flag');
    assert.equal(issueNumberFromResult({
      command: 'gh issue create --title t',
      text: 'https://github.com/o/other/issues/31\n', isError: false, repository,
    }), null, 'the created URL alone names another repository');
    assert.equal(issueNumberFromResult({
      command: 'gh issue create -R o/other --title t',
      text: 'https://github.com/o/local/issues/31\n', isError: false, repository,
    }), null, 'the flag wins over a URL the same call printed');
  });

  test('an issue created in the checkout\'s own repository is kept, whatever it spells', () => {
    for (const text of [
      'https://github.com/o/local/issues/31',
      'https://github.com/O/Local/issues/31',
      'https://github.com/o/local/issues/31/',
    ]) {
      assert.equal(issueNumberFromResult({ command: 'gh issue create --title t', text, isError: false, repository: 'o/local' }), 31, text);
    }
    assert.equal(issueNumberFromResult({
      command: 'gh issue create -R o/local --title t',
      text: 'https://github.com/o/local/issues/31', isError: false, repository: 'o/local',
    }), 31, 'the flag names the same repository');
  });

  // A checkout with no origin has nothing to compare, so it never invents a match: it keeps the
  // behaviour it had before the repository was known (the number is taken as it was).
  test('a checkout that names no repository keeps today\'s behaviour', () => {
    for (const repository of [undefined, null, '']) {
      assert.equal(issueNumberFromResult({
        command: 'gh issue create --title t',
        text: 'https://github.com/o/other/issues/31',
        isError: false,
        repository,
      }), 31, String(repository));
    }
  });

  // L13(b), the issue half: `gh issue create --title '--repo=owner/other'` creates the issue in
  // the LOCAL repository, so the capture must not read a quoted title as an override.
  test('a `--repo=` inside a quoted title is not a repository override', () => {
    const text = 'https://github.com/o/local/issues/31\n';
    for (const command of [
      "gh issue create --title '--repo=o/other' --body details",
      'gh issue create --title "--repo=o/other" --body details',
      "gh issue create --title '--repo o/other' --body details",
      "gh issue create --body '--repo=o/other'",
    ]) assert.equal(issueNumberFromResult({ command, text, isError: false, repository: 'o/local' }), 31, command);
    assert.equal(issueNumberFromResult({
      command: "gh issue create --title '--repo=o/local' -R o/other", text, isError: false, repository: 'o/local',
    }), null, 'a real override beside the text is still read');
  });

  // L13(a), the issue half: the host is part of the repository, and a bare `owner/repo` spells
  // none, so it matches on owner and name alone.
  test('the same owner and name on another host is not local', () => {
    const command = 'gh issue create --title t';
    assert.equal(issueNumberFromResult({
      command, text: 'https://github.example/o/local/issues/31\n', isError: false, repository: 'github.com/o/local',
    }), null, 'the created URL names another host');
    assert.equal(issueNumberFromResult({
      command: 'gh issue create -R github.example/o/local --title t',
      text: 'https://github.example/o/local/issues/31\n', isError: false, repository: 'github.com/o/local',
    }), null, 'the flag names another host');
    assert.equal(issueNumberFromResult({
      command: 'gh issue create -R o/local --title t',
      text: 'https://github.example/o/local/issues/31\n', isError: false, repository: 'https://github.com/o/local',
    }), null, 'a bare flag matches the name, the created URL still names another host');
    assert.equal(issueNumberFromResult({
      command, text: 'https://github.com/o/local/issues/31\n', isError: false, repository: 'o/local',
    }), 31, 'a checkout that names no host matches on owner and name');
    assert.equal(issueNumberFromResult({
      command: 'gh issue create -R github.com/o/local --title t',
      text: 'https://github.com/o/local/issues/31\n', isError: false, repository: 'git@github.com:o/local.git',
    }), 31, 'the same host, spelled differently');
  });
});

// ---------------------------------------------------------------------------
// The controller half: the arrival snapshot names the ONE card, and that card takes the
// issue. Real journal, real fold, under a scratch directory.
// ---------------------------------------------------------------------------
describe('onIssueCreated (S8)', () => {
  let dir;
  let file;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-issue-capture-'));
    file = path.join(dir, 'pi-tasks-board.json');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function envOf(overrides: any = {}) {
    const calls = { notices: [] };
    const sessionId = typeof overrides.sessionId === 'string' ? overrides.sessionId : 'sess-current';
    const env = {
      file,
      sessionId,
      sessionIds: [sessionId],
      isIdle: () => true,
      send: () => {},
      notify: (text, level) => { calls.notices.push({ text, level }); },
      now: () => 1_700_000_000_000,
      ...overrides,
    };
    return { env, calls };
  }

  const taskOf = (id) => store.readBoard(file).board.tasks.find((task) => task.id === id);

  // One card in progress under `sessionId`, and the `{ id, startedAt }` claim the arrival
  // snapshot holds for it.
  async function inProgress(sessionId, input, startedAt = 5) {
    const made = await store.updateBoard(file, (current) => board.createTask(current, input, 1));
    assert.equal(made.ok, true);
    const moved = await store.updateBoard(file, (current) => board.moveTask(current, made.task.id, 'in_progress', { sessionId, now: startedAt }));
    assert.equal(moved.ok, true);
    return { id: made.task.id, startedAt };
  }

  test('a created issue is associated with the claimed task and the create mark goes', async () => {
    const claim = await inProgress('sess-current', { title: 'T', createIssue: true });
    const { env, calls } = envOf();
    const answer = await controller.onIssueCreated(9, env, { cards: [claim] });
    const task = taskOf(claim.id);
    assert.equal(task.issue, 9);
    assert.equal('createIssue' in task, false, 'the create mark is cleared by the association');
    assert.equal(task.status, 'in_progress', 'an issue does not complete the card');
    assert.equal(task.sessionId, 'sess-current');
    assert.equal(task.prNumber, null);
    assert.deepEqual(calls.notices, [{ text: 'Issue #9 linked to task "T"', level: 'info' }]);
    assert.equal(answer.board.tasks.find((entry) => entry.id === claim.id).issue, 9, 'the answer is the board on disk');
  });

  test('a card that already carries an issue is left alone and nothing is written', async () => {
    const claim = await inProgress('sess-current', { title: 'T', issue: 3 });
    const before = fs.readFileSync(file, 'utf8');
    const { env, calls } = envOf();
    await controller.onIssueCreated(9, env, { cards: [claim] });
    assert.equal(taskOf(claim.id).issue, 3, 'the created issue never replaces the assigned one');
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the capture appended nothing');
    assert.deepEqual(calls.notices, [], 'a card left as it was says nothing');
  });

  test('no card in progress for this session changes nothing and says nothing', async () => {
    await inProgress('someone-else', { title: 'T' });
    const before = fs.readFileSync(file, 'utf8');
    const { env, calls } = envOf();
    const answer = await controller.onIssueCreated(9, env, { cards: [] });
    assert.deepEqual(calls.notices, []);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.equal(answer.board, undefined);
  });

  test('two cards in progress are ambiguous and neither takes the issue', async () => {
    const first = await inProgress('sess-current', { title: 'A' });
    const second = await inProgress('sess-current', { title: 'B' });
    const before = fs.readFileSync(file, 'utf8');
    const { env, calls } = envOf();
    await controller.onIssueCreated(9, env, { cards: [first, second] });
    assert.deepEqual(calls.notices, [{
      text: 'Issue #9 created, but this session has several tasks in progress: open /tasks to see them',
      level: 'info',
    }]);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the capture appended nothing');
    assert.deepEqual([taskOf(first.id).issue, taskOf(second.id).issue], [undefined, undefined]);
  });

  test('a claim returned and sent again after arrival links nothing and says so', async () => {
    const claim = await inProgress('sess-current', { title: 'T' });
    const resent = await store.updateBoard(file, (current) => board.moveTask(current, claim.id, 'backlog', { sessionId: 'sess-current', now: 20 }));
    assert.equal(resent.ok, true);
    await store.updateBoard(file, (current) => board.moveTask(current, claim.id, 'in_progress', { sessionId: 'sess-current', now: 30 }));
    const before = fs.readFileSync(file, 'utf8');
    const { env, calls } = envOf();
    await controller.onIssueCreated(9, env, { cards: [claim] });
    assert.equal(taskOf(claim.id).issue, undefined, 'the re-sent card is a different claim');
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.deepEqual(calls.notices, [{
      text: 'Issue #9 created, but the task it belonged to had changed, so nothing was linked', level: 'info',
    }]);
  });

  test('a card that left progress after arrival links nothing', async () => {
    const claim = await inProgress('sess-current', { title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, claim.id, 'backlog', { sessionId: 'sess-current', now: 20 }));
    const before = fs.readFileSync(file, 'utf8');
    const { env } = envOf();
    await controller.onIssueCreated(9, env, { cards: [claim] });
    assert.equal(taskOf(claim.id).issue, undefined);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  });

  test('a snapshot of another session\'s card links nothing here', async () => {
    const claim = await inProgress('someone-else', { title: 'T' });
    const before = fs.readFileSync(file, 'utf8');
    const { env, calls } = envOf({ sessionIds: ['sess-current'] });
    await controller.onIssueCreated(9, env, { cards: [claim] });
    assert.equal(taskOf(claim.id).issue, undefined);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.equal(calls.notices.length, 1, 'a capture that named a card it cannot own says so once');
    assert.equal(calls.notices[0].level, 'info');
  });

  test('a descendant links the issue to the card its parent owns, without re-pointing it', async () => {
    const claim = await inProgress('sess-parent', { title: 'T' });
    const { env, calls } = envOf({ sessionId: 'sess-child', sessionIds: ['sess-child', 'sess-parent'] });
    await controller.onIssueCreated(9, env, { cards: [claim] });
    assert.equal(taskOf(claim.id).issue, 9);
    assert.equal(taskOf(claim.id).sessionId, 'sess-parent', 'an ancestor\'s card is never re-pointed');
    assert.match(calls.notices.at(-1).text, /Issue #9 linked to task "T"/);
  });

  test('only the claimed card changes; another session\'s card in progress is untouched', async () => {
    const mine = await inProgress('sess-current', { title: 'Mine' });
    const theirs = await inProgress('someone-else', { title: 'Theirs' });
    const { env } = envOf();
    await controller.onIssueCreated(9, env, { cards: [mine] });
    assert.equal(taskOf(mine.id).issue, 9);
    assert.equal(taskOf(theirs.id).issue, undefined);
    assert.equal(taskOf(theirs.id).sessionId, 'someone-else');
  });

  test('an arrival snapshot read from another checkout names no card here and writes nothing', async () => {
    const claim = await inProgress('sess-current', { title: 'T' });
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-issue-capture-other-'));
    try {
      const otherFile = path.join(other, 'pi-tasks-board.json');
      const before = fs.readFileSync(file, 'utf8');
      const { env } = envOf({ file: otherFile });
      await controller.onIssueCreated(9, env, { cards: [] });
      assert.equal(fs.existsSync(otherFile), false, 'the other checkout\'s journal is not created');
      assert.equal(fs.readFileSync(file, 'utf8'), before, 'this checkout\'s journal is untouched');
      assert.equal(taskOf(claim.id).issue, undefined);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// The extension's `tool_result` observation, through the real extension load: the same
// arrival snapshot and the same git identity check the pull-request capture uses.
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

function gitCheckout() {
  const entry = scratchDir('tasks-issue-repo-');
  execFileSync('git', ['init', '-q'], { cwd: entry });
  return entry;
}

// The verifier's checkout: its origin names the repository the session works in.
function gitCheckoutWithOrigin(origin) {
  const entry = gitCheckout();
  execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: entry });
  return entry;
}

const boardFileOf = (entry) => path.join(entry, '.git', store.BOARD_FILE_NAME);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('the extension observation (S8)', () => {
  let capture = null;

  before(async () => {
    const loaded = await loadExtension({});
    capture = loaded.hooks.find(([name, handler]) => name === 'tool_result'
      && handler.toString().includes('runTasksPieces("tool_result"'))?.[1] ?? null;
    assert.equal(typeof capture, 'function', 'the core keeps one tool_result observation that runs the board\'s issue capture');
  });

  const claimedCard = async (file, owner, input = { title: 'Work in flight', createIssue: true }) => {
    const made = await store.updateBoard(file, (current) => board.createTask(current, input, 100));
    assert.equal(made.ok, true);
    const moved = await store.updateBoard(file, (current) => board.moveTask(current, made.task.id, 'in_progress', { sessionId: owner, now: 101 }));
    assert.equal(moved.ok, true);
    return made.task.id;
  };

  const result = (command, number, isError = false) => ({
    type: 'tool_result', toolName: 'bash', input: { command },
    content: [{ type: 'text', text: `https://github.com/o/r/issues/${number}` }], isError,
  });

  const ctxOf = (cwd, owner, notices) => ({
    cwd,
    sessionManager: { getSessionId: () => owner },
    ui: { notify: (text, level) => notices.push([level, text]) },
  });

  const tasksOf = (file) => store.readBoard(file).board.tasks;

  test('a created issue is associated with the card this session claimed', async () => {
    const dir = gitCheckout();
    const file = boardFileOf(dir);
    const id = await claimedCard(file, 'sess-issue');
    const notices = [];
    capture(result('gh issue create --title "Broken pane" --body "It breaks"', 31), ctxOf(dir, 'sess-issue', notices));
    await sleep(250);
    const task = tasksOf(file).find((entry) => entry.id === id);
    assert.equal(task.issue, 31);
    assert.equal('createIssue' in task, false, 'the create mark is cleared by the association');
    assert.equal(task.status, 'in_progress');
    assert.deepEqual(notices, [['info', 'Issue #31 linked to task "Work in flight"']]);
  });

  test('a view, a comment, a close and an edit associate nothing', async () => {
    const dir = gitCheckout();
    const file = boardFileOf(dir);
    await claimedCard(file, 'sess-issue');
    const before = fs.readFileSync(file);
    const notices = [];
    const ctx = ctxOf(dir, 'sess-issue', notices);
    for (const command of ['gh issue view 31', 'gh issue comment 31 --body fixed', 'gh issue close 31', 'gh issue edit 31 --title x']) {
      capture(result(command, 31), ctx);
    }
    await sleep(250);
    assert.deepEqual(fs.readFileSync(file), before, 'the journal is byte-identical');
    assert.deepEqual(notices, [], 'a command that created nothing is never mentioned');
    assert.deepEqual([tasksOf(file)[0].issue, tasksOf(file)[0].createIssue], [undefined, true]);
  });

  // L24, the same half the pull-request capture pins: the arrival snapshot only decides WHAT
  // the target is, and git must still CONFIRM the checkout before anything is written. A
  // person's `GIT_DIR` pointing at another checkout names a different common dir, so this
  // result is not this session's board: nothing is associated and the journal stays as it was.
  test('a result whose checkout git does not confirm associates nothing', async () => {
    const dir = gitCheckout();
    const other = gitCheckout();
    const file = boardFileOf(dir);
    await claimedCard(file, 'sess-issue');
    const before = fs.readFileSync(file);
    const notices = [];
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(other, '.git');
    try {
      capture(result('gh issue create --title t', 31), ctxOf(dir, 'sess-issue', notices));
      await sleep(250);
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
    assert.deepEqual(notices, [['info', 'Issue #31 created, but this session could not read the tasks board']]);
    assert.deepEqual(fs.readFileSync(file), before, 'the snapshot\'s journal is untouched');
    assert.equal(tasksOf(file)[0].issue, undefined);
  });

  // S8 verification round: the defect. Inside a checkout whose origin is `owner/local`, a
  // successful `gh issue create -R owner/other` created an issue in ANOTHER repository, and the
  // capture linked that number to the local card and announced it — the panel then opened the
  // other repository's number here. A create that names another repository is no association
  // and no line: the journal stays byte-identical while the card keeps working and keeps its mark.
  test('an issue created in another repository is neither linked nor announced', async () => {
    const dir = gitCheckoutWithOrigin('https://github.com/owner/local');
    const file = boardFileOf(dir);
    const id = await claimedCard(file, 'sess-issue');
    const before = fs.readFileSync(file);
    const notices = [];
    capture({
      type: 'tool_result', toolName: 'bash',
      input: { command: 'gh issue create -R owner/other --title "Broken pane"' },
      content: [{ type: 'text', text: 'https://github.com/owner/other/issues/31' }], isError: false,
    }, ctxOf(dir, 'sess-issue', notices));
    await sleep(250);
    assert.deepEqual(notices, [], 'a create in another repository is never announced');
    assert.deepEqual(fs.readFileSync(file), before, 'the local journal is byte-identical');
    const task = tasksOf(file).find((entry) => entry.id === id);
    assert.equal(task.issue, undefined);
    assert.equal(task.createIssue, true, 'the mark the task carries is kept');
  });

  test('an issue URL naming another repository is refused even when the command names none', async () => {
    const dir = gitCheckoutWithOrigin('git@github.com:owner/local.git');
    const file = boardFileOf(dir);
    await claimedCard(file, 'sess-issue');
    const before = fs.readFileSync(file);
    const notices = [];
    capture({
      type: 'tool_result', toolName: 'bash',
      input: { command: 'gh issue create --title "Broken pane"' },
      content: [{ type: 'text', text: 'https://github.com/owner/other/issues/31' }], isError: false,
    }, ctxOf(dir, 'sess-issue', notices));
    await sleep(250);
    assert.deepEqual(notices, []);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.equal(tasksOf(file)[0].issue, undefined);
  });

  // The other half of the same rule: the checkout's OWN repository is still captured, so the
  // refusal above is not a capture that stopped working.
  test('an issue created in the checkout\'s own repository is still linked', async () => {
    const dir = gitCheckoutWithOrigin('https://github.com/owner/local');
    const file = boardFileOf(dir);
    const id = await claimedCard(file, 'sess-issue');
    const notices = [];
    capture({
      type: 'tool_result', toolName: 'bash',
      input: { command: 'gh issue create -R owner/local --title "Broken pane"' },
      content: [{ type: 'text', text: 'https://github.com/owner/local/issues/31' }], isError: false,
    }, ctxOf(dir, 'sess-issue', notices));
    await sleep(250);
    assert.equal(tasksOf(file).find((entry) => entry.id === id).issue, 31);
    assert.deepEqual(notices, [['info', 'Issue #31 linked to task "Work in flight"']]);
  });

  // L13(a), end to end: the origin's HOST must reach the capture, so a create naming the same
  // owner and name on another host is not this checkout's — before the fix the origin was folded
  // to `owner/local` and `github.example/owner/local` looked local.
  test('the same owner and name on another host is never linked', async () => {
    const dir = gitCheckoutWithOrigin('https://github.com/owner/local');
    const file = boardFileOf(dir);
    const id = await claimedCard(file, 'sess-issue');
    const before = fs.readFileSync(file);
    const notices = [];
    capture({
      type: 'tool_result', toolName: 'bash',
      input: { command: 'gh issue create -R github.example/owner/local --title "Broken pane"' },
      content: [{ type: 'text', text: 'https://github.example/owner/local/issues/31' }], isError: false,
    }, ctxOf(dir, 'sess-issue', notices));
    await sleep(250);
    assert.deepEqual(notices, [], 'another host\'s issue is never announced');
    assert.deepEqual(fs.readFileSync(file), before, 'the local journal is byte-identical');
    const task = tasksOf(file).find((entry) => entry.id === id);
    assert.equal(task.issue, undefined);
    assert.equal(task.createIssue, true, 'the mark the task carries is kept');
  });

  // A checkout with no origin has nothing to compare: the local case keeps the behaviour it had,
  // and no match is invented to refuse it.
  test('a checkout with no origin still links the issue it created', async () => {
    const dir = gitCheckout();
    const file = boardFileOf(dir);
    const id = await claimedCard(file, 'sess-issue');
    const notices = [];
    capture(result('gh issue create -R owner/other --title t', 31), ctxOf(dir, 'sess-issue', notices));
    await sleep(250);
    assert.equal(tasksOf(file).find((entry) => entry.id === id).issue, 31);
    assert.deepEqual(notices, [['info', 'Issue #31 linked to task "Work in flight"']]);
  });
});
