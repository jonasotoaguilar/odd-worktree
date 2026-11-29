'use strict';
// tasks-board T4 (S5): did a finished `bash` call open a pull request?
//
// Text only, like `lib/issues-bash-mutation.js`, whose command reading it uses:
// a call counts only when it SUCCEEDED, ran `gh pr create` in command position
// and printed a pull request URL. `gh pr create` prints the new URL last, so the
// number is the last `/pull/<n>` the output names. Anything else answers null,
// including a command the shell does not read as one uncommented line — a comment
// hides the rest of the line, so the create in `printf … # note; gh pr create`
// never ran — and a heredoc or a second line is not that one command (L25).

const { bashEndsWithPullRequestCreate } = require('./issues-bash-mutation.js');

// A pull request URL that is the WHOLE line: the end of the line is part of the
// shape, so a path inside a sentence or with a suffix is not a number.
const PULL_URL_LINE = /^https?:\/\/\S+\/pull\/(\d+)\/?$/;

function pullRequestNumberFromResult(result) {
  try {
    if (!result || typeof result !== 'object' || result.isError === true) return null;
    // The create must be the command the call ENDED with: a URL printed by a later
    // `gh pr view`, or by a create that never ran, closes nothing.
    if (!bashEndsWithPullRequestCreate(result.command) || typeof result.text !== 'string') return null;
    let last = null;
    for (const line of result.text.split('\n')) {
      const match = PULL_URL_LINE.exec(line.trim());
      if (match) last = Number(match[1]);
    }
    return Number.isInteger(last) && last > 0 ? last : null;
  } catch {
    return null;
  }
}

module.exports = { pullRequestNumberFromResult };
