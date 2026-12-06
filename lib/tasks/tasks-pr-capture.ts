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
//
// Its `repository` field is the reference (the origin URL) of the repository the session's own
// checkout works in, resolved by the caller that can run git. A create that names another one
// (`-R owner/other`, another host included) and a created URL naming another repository are both
// refused: another repository's pull request keeps its number here only to close a card with the
// wrong one. A checkout that names no repository has nothing to compare and keeps the reading it
// had before the repository was known.

const { bashEndsWithPullRequestCreate, repositoryIdentity, sameRepository } = require('../issues/issues-bash-mutation.ts');

// A pull request URL that is the WHOLE line: the end of the line is part of the
// shape, so a path inside a sentence or with a suffix is not a number.
const PULL_URL_LINE = /^https?:\/\/\S+\/pull\/(\d+)\/?$/;

function pullRequestNumberFromResult(result) {
  try {
    if (!result || typeof result !== 'object' || result.isError === true) return null;
    // `repository` is the reference of the repository the session's own checkout works in,
    // resolved by the caller that can run git (`null`/absent when it names none: no origin).
    const own = repositoryIdentity(result.repository);
    // The create must be the command the call ENDED with: a URL printed by a later
    // `gh pr view`, or by a create that never ran, closes nothing.
    if (!bashEndsWithPullRequestCreate(result.command, result.repository) || typeof result.text !== 'string') return null;
    let last = null;
    let url = null;
    for (const line of result.text.split('\n')) {
      const match = PULL_URL_LINE.exec(line.trim());
      if (match) {
        last = Number(match[1]);
        url = line.trim();
      }
    }
    if (!Number.isInteger(last) || last <= 0) return null;
    // A pull request opened in another repository is not this checkout's: closing a card with
    // its number would show that repository's PR here. The host is part of the repository, so
    // the same owner and name on another host is another repository too. A checkout with no
    // origin has nothing to compare, so it keeps the reading it had before the repository was
    // known.
    if (own !== null && !sameRepository(result.repository, url)) return null;
    return last;
  } catch {
    return null;
  }
}

module.exports = { pullRequestNumberFromResult };
