'use strict';
// tasks-board T6 (S8): did a finished `bash` call create a GitHub issue, and which number?
//
// Text only, on the same reading as `lib/tasks-pr-capture.js`, whose command check it
// shares: a call counts only when it SUCCEEDED, ran `gh issue create` as the one command it
// ENDED with, and printed the new issue's URL. `gh issue create` prints that URL last, so
// the number is the last `/issues/<n>` line the output carries. A view, a comment, a close,
// an edit or a mention in an argument is not a creation and answers null, and so does a
// command the shell reads as something else than that one create.

const { bashEndsWithIssueCreate } = require('./issues-bash-mutation.js');

// An issue URL that is the WHOLE line: the end of the line is part of the shape, so a path
// inside a sentence or a path under the issue is not a number.
const ISSUE_URL_LINE = /^https?:\/\/\S+\/issues\/(\d+)\/?$/;

function issueNumberFromResult(result) {
  try {
    if (!result || typeof result !== 'object' || result.isError === true) return null;
    // The create must be the command the call ENDED with: a URL printed by a later `gh issue
    // view`, or by a create that never ran, names no new issue.
    if (!bashEndsWithIssueCreate(result.command) || typeof result.text !== 'string') return null;
    let last = null;
    for (const line of result.text.split('\n')) {
      const match = ISSUE_URL_LINE.exec(line.trim());
      if (match) last = Number(match[1]);
    }
    return Number.isInteger(last) && last > 0 ? last : null;
  } catch {
    return null;
  }
}

module.exports = { issueNumberFromResult };
