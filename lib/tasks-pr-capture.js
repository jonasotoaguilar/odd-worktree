'use strict';
// tasks-board T4 (S5): did a finished `bash` call open a pull request?
//
// Text only, like `lib/issues-bash-mutation.js`, whose command reading it uses:
// a call counts only when it SUCCEEDED, ran `gh pr create` in command position
// and printed a pull request URL. `gh pr create` prints the new URL last, so the
// number is the last `/pull/<n>` the output names. Anything else answers null.

const { bashCreatesPullRequest } = require('./issues-bash-mutation.js');

const PULL_URL = /\/pull\/(\d+)/g;

function pullRequestNumberFromResult(result) {
  try {
    if (!result || typeof result !== 'object' || result.isError === true) return null;
    if (!bashCreatesPullRequest(result.command) || typeof result.text !== 'string') return null;
    let last = null;
    for (const match of result.text.matchAll(PULL_URL)) last = Number(match[1]);
    return Number.isInteger(last) && last > 0 ? last : null;
  } catch {
    return null;
  }
}

module.exports = { pullRequestNumberFromResult };
