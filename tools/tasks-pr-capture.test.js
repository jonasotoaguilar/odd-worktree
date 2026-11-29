'use strict';
// tasks-board T4 (S5): `lib/tasks-pr-capture.js` — did this bash result create a
// pull request, and which number?
//
// Contract under test: only a SUCCESSFUL `gh pr create` in command position
// counts; a mention in an argument, a failed call, another `gh` verb and output
// without a pull request URL name nothing; the number is the last pull request
// URL the output prints. The capture reads ONE line the shell would read as one
// command: a `#` that starts a word is a comment and a heredoc or a second line
// is not that command, so a create the shell never ran never closes a card (L25).

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const { bashCreatesPullRequest } = require('../lib/issues-bash-mutation.js');
const { pullRequestNumberFromResult } = require('../lib/tasks-pr-capture.js');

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
