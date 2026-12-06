'use strict';
// tasks-board T6 (S8): did a finished `bash` call create a GitHub issue, and which number?
//
// Text only, on the same reading as `lib/tasks-pr-capture.js`, whose command check it
// shares: a call counts only when it SUCCEEDED, ran `gh issue create` as the one command it
// ENDED with, and printed the new issue's URL. `gh issue create` prints that URL last, so
// the number is the last `/issues/<n>` line the output carries. A view, a comment, a close,
// an edit or a mention in an argument is not a creation and answers null, and so does a
// command the shell reads as something else than that one create.
//
// Its `repository` field is the reference (the origin URL) of the repository the session's own
// checkout works in, resolved by the caller that can run git. A create that names another one
// (`-R owner/other`, another host included) and a created URL naming another repository are both
// refused: an issue of another repository keeps its number here only to open the wrong one. A
// checkout that names no repository has nothing to compare and keeps the reading it had before the
// repository was known.

const { bashEndsWithIssueCreate, repositoryIdentity, sameRepository } = require('../issues/issues-bash-mutation.ts');

// An issue URL that is the WHOLE line: the end of the line is part of the shape, so a path
// inside a sentence or a path under the issue is not a number.
const ISSUE_URL_LINE = /^https?:\/\/\S+\/issues\/(\d+)\/?$/;

function issueNumberFromResult(result) {
  try {
    if (!result || typeof result !== 'object' || result.isError === true) return null;
    // `repository` is the reference of the repository the session's own checkout works in,
    // resolved by the caller that can run git (`null`/absent when the checkout names none: no
    // origin).
    const own = repositoryIdentity(result.repository);
    // The create must be the command the call ENDED with: a URL printed by a later `gh issue
    // view`, or by a create that never ran, names no new issue.
    if (!bashEndsWithIssueCreate(result.command, result.repository) || typeof result.text !== 'string') return null;
    let last = null;
    let url = null;
    for (const line of result.text.split('\n')) {
      const match = ISSUE_URL_LINE.exec(line.trim());
      if (match) {
        last = Number(match[1]);
        url = line.trim();
      }
    }
    if (!Number.isInteger(last) || last <= 0) return null;
    // An issue created in another repository is not this checkout's: its number would open
    // that repository's issue here. The host is part of the repository, so the same owner and
    // name on another host is another repository too. A checkout with no origin has nothing to
    // compare, so it keeps the reading it had before the repository was known instead of
    // inventing a match.
    if (own !== null && !sameRepository(result.repository, url)) return null;
    return last;
  } catch {
    return null;
  }
}

module.exports = { issueNumberFromResult };
