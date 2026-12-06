'use strict';
// tasks-board T3/T10/T3b/T3c (S4, S14-S17): what a key of the board DOES.
//
// The view only names an intent (`lib/tasks-view.js`); this module applies it to
// the shared journal through the one update (`lib/tasks-board-store.js`)
// and, for `send`, to the agent. Every seam it touches arrives in `env`, so the
// whole thing runs without Pi: `{ file, sessionId, sessionIds, isIdle(), send(text),
// notify(text, level), now() }`.
//
// S15/L2 and S16/L3 are the human's own rules about the MANUAL keys, not incident fixes:
// every manual move — in progress to backlog, in progress to done, backlog to in progress —
// is any session's and is confirmed by the view before it is applied; a done card's one move
// is `reopen`, which keeps its original dates and adds `reopenedAt`. The AUTOMATIC paths keep
// their own readings exactly (`completeBySession`, `completeClaim`, the PR link, the claim and
// its rollback), which is why they call the model WITHOUT `manual`.
//
// The BUSY path is DISABLED (D22). A busy agent is intentionally unsupported: `x` on a
// Backlog card says so in one line and changes nothing — no claim, no journal write, no
// queued follow-up, no editor access. Every mechanism that tried to hold a message for a
// busy agent (a pasted draft, a queued follow-up, a queue marker, a staleness grace,
// restored text split into blocks) either lost the person's own text or delivered one card
// to two agents, so none of it is left.
//
// The IDLE path is unchanged: the card is claimed, read back, verified, and its TAGGED
// prompt is dispatched, with a guarded rollback when the host refuses it. The tag
// (`lib/tasks-claim-tag.js`) is verified again when the text is CONSUMED, by the `input`
// hook (D19), which acts only on text that starts with it.
//
// An answer is `{ board?, close?, intent? }`: `board` is the document as it is on
// disk after the action (so the view repaints from the truth, whether the action
// worked or was refused), `close` asks the overlay to settle, and `intent` hands
// back a key that needs a prompt the overlay cannot hold (new, edit, link-pr).

const board = require('./tasks-board.ts');
const claims = require('./tasks-claim-tag.ts');
const store = require('./tasks-board-store.ts');

// The one line a busy agent gets: the key is a retry, not a refusal, and nothing else
// happens — no claim, no queue, no editor.
const BUSY_LINE = 'tasks: the agent is busy; press x again when it finishes';

// S2/L2: a card in progress names the session that owns it, so a session with no id yet
// (Pi opened on an empty chat, before any session exists) can neither send a card nor move
// one there. Both refusals are the same condition, so they are the same sentence.
const NO_SESSION_LINE = 'tasks: this session has no id yet, so the task cannot be assigned to it';

// The first non-empty line is the title and everything after it the description,
// the way a commit message reads. One editor holds both (S11).
function parseTaskText(text) {
  const lines = String(text === undefined || text === null ? '' : text).replace(/\r\n/g, '\n').split('\n');
  const at = lines.findIndex((line) => line.trim() !== '');
  if (at < 0) return { title: '', description: '' };
  return { title: lines[at].trim(), description: lines.slice(at + 1).join('\n').trim() };
}

// The editor's prefill for an existing task: the inverse of `parseTaskText`.
function taskText(task) {
  const description = typeof task.description === 'string' ? task.description.trim() : '';
  return description === '' ? task.title : `${task.title}\n\n${description}`;
}

function tell(env, text, level) {
  try {
    if (typeof env.notify === 'function') env.notify(text, level);
  } catch {
    // A dead UI never turns a refusal into a throw.
  }
}

// Run one transition against the journal and answer with the board as it is on disk. A refusal
// is told once and still answers the board, so the view never keeps a stale one.
async function update(env, mutate) {
  const result = await store.updateBoard(env.file, mutate);
  if (!result.ok) tell(env, result.error, 'error');
  const read = store.readBoard(env.file);
  return { ok: result.ok === true, board: read.ok ? read.board : undefined };
}

// Only a backlog task can be sent or claimed: another session may have taken it
// between the panel's last read and this write, and the fresh document decides.
function takeFromBacklog(id, sessionId, now) {
  return (current) => {
    const task = current.tasks.find((entry) => entry.id === id);
    if (!task || task.status !== 'backlog') return { ok: false, error: 'this task is no longer in backlog' };
    return board.moveTask(current, id, 'in_progress', { sessionId, now });
  };
}

// The guarded rollback of a claim THIS send just took: the card goes back to Backlog
// only while it is still in progress under the same session, so a card another
// session took meanwhile keeps its assignment.
async function releaseOwnClaim(id, sessionId, env) {
  return update(env, (current) => {
    const task = current.tasks.find((entry) => entry.id === id);
    if (!task || task.status !== 'in_progress' || task.sessionId !== sessionId) {
      return { ok: false, error: 'this task is no longer held by this send' };
    }
    return board.moveTask(current, id, 'backlog', { sessionId, now: env.now() });
  });
}

// S14 and D22: a card is claimed only when the agent can take the prompt, so the IDLE
// path claims before it dispatches. A BUSY agent is not supported at all: the claim
// would be held for a prompt nothing dispatched, and every attempt to hold that prompt
// for later lost the person's text or delivered the card to two agents. So a busy `x`
// writes nothing and says to retry.
async function send(action, env) {
  const sessionId = typeof env.sessionId === 'string' ? env.sessionId : '';
  if (sessionId === '') {
    tell(env, NO_SESSION_LINE, 'error');
    return {};
  }
  if (!env.isIdle()) {
    tell(env, BUSY_LINE, 'info');
    return {};
  }
  const taken = await update(env, takeFromBacklog(action.task.id, sessionId, env.now()));
  if (!taken.ok) return { board: taken.board };
  // The transition read the document, so this is the description as it is NOW: an
  // edit another session saved is what the agent gets, never the card's copy.
  const fresh = taken.board.tasks.find((task) => task.id === action.task.id);
  // The claim applied, but the append and the prompt are not one step: another session
  // may have deleted or reassigned the card in between. Sending then would hand the
  // agent a task nobody owns (or that no longer exists), so the card this session just
  // read is checked before anything is dispatched.
  if (!fresh || fresh.status !== 'in_progress' || fresh.sessionId !== sessionId) {
    tell(env, 'this task was deleted or taken by another session, so nothing was sent', 'error');
    return { board: taken.board };
  }
  try {
    env.send(claims.taggedPrompt(fresh));
  } catch (err) {
    await releaseOwnClaim(action.task.id, sessionId, env);
    tell(env, `tasks: the agent did not take the task: ${(err && err.message) || err}`, 'error');
    return { board: store.readBoard(env.file).board };
  }
  return { board: taken.board, close: true };
}

// The lineage of the session that is acting: the current session first, then its
// ancestors. `env.sessionIds` is what the panel resolved from the session file, so a
// `/warp` fork acts as the owner for the FORWARD actions (done and a linked PR). Since
// S15 it authorizes nothing about a MANUAL move, which any session makes: the exact owner
// and the lineage still decide the automatic paths and the footer's pin and PR key (D12).
function lineageOf(env) {
  return board.sessionIdsOf(env);
}

// `candidates` is the listing's own snapshot of the owners as they stood BEFORE the
// slow call: one `{ id, sessionId, status, startedAt }` per card, read at `at`. Only
// those pairs are released, so a listing that comes back late never clears an owner
// assigned after it, never returns to backlog a card that moved meanwhile, and never
// touches a card the same owner sent AGAIN (a send takes a new `startedAt`). The
// grace is judged on the snapshot's start and instant, not on the moment the listing
// returned, so a slow listing cannot age a brand-new send past it.
async function releaseGone(env, isAlive, candidates) {
  const pairs = new Map();
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (candidate && typeof candidate.id === 'number' && typeof candidate.sessionId === 'string'
      && (candidate.status === 'in_progress' || candidate.status === 'done')
      && (candidate.startedAt === null || typeof candidate.startedAt === 'number')
      && typeof candidate.at === 'number') {
      pairs.set(candidate.id, {
        status: candidate.status, sessionId: candidate.sessionId, startedAt: candidate.startedAt, at: candidate.at,
      });
    }
  }
  if (pairs.size === 0) return { ok: true, board: undefined };
  return update(env, (current) => ({ ok: true, board: board.releaseGonePairs(current, isAlive, pairs) }));
}

// D19: a claim tag only suppresses a repeat while that claim is CURRENT, so a card that
// leaves in progress drops its delivery record. The hook drops nothing when it merely
// OBSERVES that change in another process; this half keeps the process that made it
// exact, which is what lets a re-claim that starts in the same millisecond be delivered
// again.
function settleClaim(taskId, answer) {
  const folded = answer && answer.board;
  const task = folded && Array.isArray(folded.tasks) ? folded.tasks.find((entry) => entry.id === taskId) : null;
  if (!task || task.status !== 'in_progress') {
    claims.forgetClaim(taskId);
  }
}

// A PR number from what the person typed: `12`, `#12` or a pull request URL.
function parsePrNumber(text) {
  const raw = typeof text === 'string' ? text.trim() : '';
  const match = /^#?(\d+)$/.exec(raw) || /\/pull\/(\d+)(?:[/?#].*)?$/.exec(raw);
  const number = match ? Number(match[1]) : NaN;
  return Number.isInteger(number) && number > 0 ? number : null;
}

// S9/S8: a PR the person picked or typed. An in-progress task takes one only from this
// session or its `/warp` lineage, and there is no unlink (D13); a DONE card that has none
// takes one from ANY session (`lib/tasks-board.js` decides, so nothing here narrows it).
async function linkPr(id, prNumber, env) {
  const answer = await update(env, (current) => board.linkPr(current, id, prNumber, env.now(), { sessionIds: lineageOf(env) }));
  settleClaim(id, answer);
  return answer;
}

// L23: the board as it stood when a `gh pr create` result ARRIVED, read synchronously by the
// `tool_result` hook before its repository lookup awaits. The snapshot is only the lineage's
// in-progress cards as `{ id, startedAt }` pairs: the decision the capture makes is "none",
// "exactly this claim" or "several, so nothing closes", and it must not be re-made against a
// board that moved meanwhile. An unreadable journal answers `{ ok: false, error }` so the caller
// can skip the capture and tell the person, never guess.
function pullRequestSnapshot(file, sessionIds) {
  const ids = new Set(board.sessionIdsOf({ sessionIds }));
  const read = store.readBoard(file);
  if (!read.ok) return { ok: false, error: read.error };
  const cards = read.board.tasks
    .filter((task) => task.status === 'in_progress' && task.sessionId !== null && ids.has(task.sessionId))
    .map((task) => ({ id: task.id, startedAt: typeof task.startedAt === 'number' ? task.startedAt : null }));
  return { ok: true, cards };
}

const ambiguousLine = (prNumber) => `PR #${prNumber} opened, but this session has several tasks in progress: open /tasks and press p on the right one`;
const guidanceLine = (prNumber) => `PR #${prNumber} opened, but no task was in progress for this session when its result arrived: open /tasks and press p on the right one`;

// The one place a PR capture's outcome becomes a notice and a board.
function reportPullRequest(prNumber, result, env) {
  const read = store.readBoard(env.file);
  const answer = { board: read.ok ? read.board : undefined };
  if (result.ok) settleClaim(result.task.id, answer);
  if (result.ok) tell(env, `Task "${result.task.title}" is done: PR #${prNumber}`, 'info');
  else if (result.reason === 'ambiguous') tell(env, ambiguousLine(prNumber), 'info');
  else if (result.reason === 'late' || result.reason === 'stale') tell(env, guidanceLine(prNumber), 'info');
  else if (result.reason !== 'none') tell(env, result.error, 'error');
  return answer;
}

// S5: a session (or its lineage, `env.sessionIds`) opened PR `prNumber`. The one in-progress
// task it owns closes with it.
//
// `options.cards` (L23) is the ARRIVAL SNAPSHOT: the lineage's in-progress cards as
// `{ id, startedAt }` when the `gh pr create` result landed. It decides everything: none is
// silence, several is ambiguous and closes nothing (whatever the board looks like now), and the
// one card is a claim the update applies only while it is still that exact card. `options.observedAt`
// is the older clock-only reading, kept for a caller that cannot take the snapshot.
function onPullRequestCreated(prNumber, env, options) {
  const settings = options !== null && typeof options === 'object' ? options : {};
  const cards = Array.isArray(settings.cards) ? settings.cards : null;
  if (cards !== null) {
    if (cards.length === 0) return {};
    if (cards.length > 1) {
      const read = store.readBoard(env.file);
      tell(env, ambiguousLine(prNumber), 'info');
      return { board: read.ok ? read.board : undefined };
    }
    return store.updateBoard(env.file, (current) => board.completeClaim(current, cards[0], prNumber, env.now(), { sessionIds: env.sessionIds }))
      .then((result) => reportPullRequest(prNumber, result, env));
  }
  const observedAt = typeof settings.observedAt === 'number' ? settings.observedAt : null;
  return store.updateBoard(env.file, (current) => board.completeBySession(current, env.sessionIds, prNumber, env.now(), { notAfter: observedAt }))
    .then((result) => reportPullRequest(prNumber, result, env));
}

// S8: the issue capture's own notices. A created issue belongs to the ONE card the session
// was working, so there is no key to name: an ambiguity or a claim that changed after arrival
// can only say what happened, never press something.
const issueAmbiguousLine = (issueNumber) => `Issue #${issueNumber} created, but this session has several tasks in progress: open /tasks to see them`;
const issueStaleLine = (issueNumber) => `Issue #${issueNumber} created, but the task it belonged to had changed, so nothing was linked`;

// S8: the association itself. `claim` is the arrival snapshot's `{ id, startedAt }`, and it
// applies only while the board still holds that exact claim — in progress, owned by the
// session's lineage, started at the same instant — the same reading `completeClaim` makes for
// a pull request. The issue does NOT complete the card: the task keeps working and keeps its
// owner. A card that already holds an issue is left exactly as it was, so a created issue never
// replaces the one it was assigned.
function associateIssue(current, claim, issueNumber, env) {
  const id = claim !== null && typeof claim === 'object' ? claim.id : null;
  const startedAt = claim !== null && typeof claim === 'object' ? claim.startedAt : undefined;
  if (!Number.isInteger(id) || id < 1) return { ok: false, error: 'no such task', reason: 'stale' };
  const task = current.tasks.find((entry) => entry.id === id);
  if (!task) return { ok: false, error: 'this task is no longer on the board', reason: 'stale' };
  if (task.status !== 'in_progress') return { ok: false, error: 'this task is no longer in progress', reason: 'stale' };
  if (!board.ownsInLineage(task, { sessionIds: env.sessionIds })) {
    return { ok: false, error: 'only the session that owns this task can link it to an issue', reason: 'stale' };
  }
  if (task.startedAt !== startedAt) return { ok: false, error: 'this task was sent again, so this issue does not link to it', reason: 'stale' };
  if (Number.isInteger(task.issue) && task.issue > 0) return { ok: true, board: current, task };
  // S8/S7: what the card may hold is the board's `issuePair`, so this write adds no second
  // reading of the pair — the issue wins and the create mark is dropped by the same rule a
  // creation and an edit read. A number the pair reads as "none" is refused before it could
  // clear anything, and the journal writes the mark's `undefined` as its absence.
  const pair = board.issuePair(issueNumber, false);
  if (pair.issue === null) return { ok: false, error: 'a related issue is a positive integer' };
  const linked = { ...task, ...pair };
  return { ok: true, board: { ...current, tasks: current.tasks.map((entry) => (entry.id === id ? linked : entry)) }, task: linked };
}

// The one place an issue capture's outcome becomes a notice and a board.
function reportIssue(issueNumber, result, env) {
  const read = store.readBoard(env.file);
  const answer = { board: read.ok ? read.board : undefined };
  if (result.ok) {
    // A card that already carried an issue was not changed, so there is nothing to tell.
    if (result.task && result.task.issue === issueNumber) tell(env, `Issue #${issueNumber} linked to task "${result.task.title}"`, 'info');
  } else if (result.reason === 'stale') tell(env, issueStaleLine(issueNumber), 'info');
  else tell(env, result.error, 'error');
  return answer;
}

// S8: a session (or its lineage, `env.sessionIds`) created issue `issueNumber`, and the one
// in-progress task it was working records it. `options.cards` is the ARRIVAL SNAPSHOT the PR
// capture uses (L23): the lineage's in-progress cards as `{ id, startedAt }` when the `gh issue
// create` result landed. None changes nothing and says nothing; several are ambiguous and link
// nothing; the one card is a claim the update applies only while it is still that exact card.
function onIssueCreated(issueNumber, env, options) {
  const settings = options !== null && typeof options === 'object' ? options : {};
  const cards = Array.isArray(settings.cards) ? settings.cards : null;
  if (cards === null || cards.length === 0) return {};
  if (cards.length > 1) {
    const read = store.readBoard(env.file);
    tell(env, issueAmbiguousLine(issueNumber), 'info');
    return { board: read.ok ? read.board : undefined };
  }
  return store.updateBoard(env.file, (current) => associateIssue(current, cards[0], issueNumber, env))
    .then((result) => reportIssue(issueNumber, result, env));
}

async function apply(action, env) {
  switch (action.type) {
    case 'send':
      return send(action, env);
    case 'move': {
      const sessionId = typeof env.sessionId === 'string' ? env.sessionId : '';
      // S2/L2: `in progress` names its owner, so a session with no id yet cannot move a
      // card there: the card is not moved, nothing is written, and the refusal is the one
      // line the send path already uses for the same condition. A move to backlog or to
      // done stays any session's (S15) and is not touched by this.
      if (action.to === 'in_progress' && sessionId === '') {
        tell(env, NO_SESSION_LINE, 'error');
        const read = store.readBoard(env.file);
        return { board: read.ok ? read.board : undefined };
      }
      // The card named a column: a move is refused when another session already
      // took the task somewhere else, instead of undoing what it did. S15: the three
      // manual moves are any session's — the panel has already asked for confirmation,
      // and `manual` is what keeps the automatic readings (`moveTask` without it) as they
      // were. A move to in progress still needs a session, because it names its owner.
      const answer = await update(env, (current) => board.moveTask(current, action.task.id, action.to, {
        sessionId, sessionIds: lineageOf(env), now: env.now(), from: action.task.status, manual: true,
      }));
      settleClaim(action.task.id, answer);
      return answer;
    }
    case 'reopen': {
      // S16/L3: the human's own word for the one move a done card has. It takes the
      // session and the associated PR away and keeps the original date record, so the
      // claim of a card that left progress goes with it.
      const answer = await update(env, (current) => board.reopen(current, action.task.id, { now: env.now() }));
      settleClaim(action.task.id, answer);
      return answer;
    }
    case 'delete': {
      // S15: any session deletes a task of any column, and nothing else is asked. A
      // deleted card takes its claim with it (D19): the id is never reused.
      const answer = await update(env, (current) => board.deleteTask(current, action.task.id));
      if (answer.ok) claims.forgetClaim(action.task.id);
      return answer;
    }
    case 'open-pr': {
      const opened = typeof env.openPr === 'function' ? await env.openPr(action.task.prNumber) : { ok: false, error: 'tasks: this host cannot open a pull request' };
      if (!opened.ok) tell(env, opened.error, 'error');
      return {};
    }
    case 'open-issue': {
      // S10: the issue the card carries, opened the same way and on the same terms as its PR.
      const opened = typeof env.openIssue === 'function' ? await env.openIssue(action.task.issue) : { ok: false, error: 'tasks: this host cannot open an issue' };
      if (!opened.ok) tell(env, opened.error, 'error');
      return {};
    }
    case 'new':
    case 'edit':
    case 'link-pr':
      return { intent: action };
    default:
      return {};
  }
}

// The text the person typed for a new task (`id` null) or an edit. `issue` is the related
// issue the popup holds beside that text (S10, S11): a number relates the card to it, `null`
// clears it, and `undefined` — no argument at all — leaves whatever the card has alone. It is
// never part of the text, so the one format the popup round-trips stays exactly as it was.
//
// S3/S5: `createIssue` is the form's mark and it rides on BOTH saves — a create stores it, and an
// edit sets or clears the card's, because the edit view is where a mark is unassigned. `undefined`
// is the caller saying nothing about it, so the card keeps the mark it already holds.
async function saveText(id, text, env, issue, createIssue) {
  const fields = parseTaskText(text);
  const input = { ...fields, issue, createIssue };
  return update(env, (current) => (id === null
    ? board.createTask(current, input, env.now())
    : board.editTask(current, id, input)));
}

module.exports = {
  apply, linkPr, onIssueCreated, onPullRequestCreated, pullRequestSnapshot, releaseGone, parsePrNumber, parseTaskText, saveText, taskText,
};
