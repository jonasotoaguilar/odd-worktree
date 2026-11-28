'use strict';
// tasks-board T4 (S5): `lib/tasks-pr-capture.js` — did this bash result create a
// pull request, and which number?
//
// Contract under test: only a SUCCESSFUL `gh pr create` in command position
// counts; a mention in an argument, a failed call, another `gh` verb and output
// without a pull request URL name nothing; the number is the last pull request
// URL the output prints.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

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
