'use strict';
// tasks-board T3/T10 (S4, S14-S17): what a key of the board DOES.
//
// The view only names an intent (`lib/tasks-view.js`); this module applies it to
// the shared journal through the one update (`lib/tasks-board-store.js`)
// and, for `send`, to the agent. Every seam it touches arrives in `env`, so the
// whole thing runs without Pi: `{ file, sessionId, sessionIds, isIdle(), send(text),
// queue(text), notify(text, level), now() }`.
//
// There is NO editor draft (D18). A busy agent gets the FRESH description QUEUED with the
// host's follow-up delivery (`pi.sendUserMessage(text, { deliverAs: 'followUp' })`) after
// the card is claimed, and nothing is ever written to the input. The host can hand any of
// that text back to the person (a dequeued follow-up restored into the editor), so every
// prompt starts with the claim tag (`lib/tasks-claim-tag.js`) and the claim is verified
// again when the text is CONSUMED, by the `input` hook (D19).
//
// The tag alone has one window it cannot see: the host drains a queued follow-up with no
// `input` event, so the tag validates the text when it is QUEUED and never again on that
// path. A message already inside the host queue cannot be withdrawn, so a card whose
// follow-up still waits here may not go back to Backlog (D20, lifetime of D21): `queued`
// remembers those cards by task id, with the claim tag the message was produced for — never
// the editable body. Both mechanisms are required — the marker guards the in-queue window,
// the tag guards text that comes back through the editor or a frozen sender.
//
// An answer is `{ board?, close?, intent? }`: `board` is the document as it is on
// disk after the action (so the view repaints from the truth, whether the action
// worked or was refused), `close` asks the overlay to settle, and `intent` hands
// back a key that needs a prompt the overlay cannot hold (new, edit, link-pr).

const board = require('./tasks-board.js');
const claims = require('./tasks-claim-tag.js');
const store = require('./tasks-board-store.js');

// D20/D21: the cards this session has queued for a busy agent, by task id. The marker is
// process memory on purpose: only the process that queued the message can see its own
// queue, and the marker decides nothing about ownership — the journal already does. Its
// lifetime is tied to the MESSAGE, never to an instant reading of the host's queue: the
// host enqueues asynchronously, so "nothing pending right now" is routinely true while a
// just-produced prompt is still on its way. A marker therefore clears only on
//
//   (i)   positive delivery of ITS OWN prompt — a user message whose text starts with the
//         claim tag this marker was set with (`settleQueuedDelivery`);
//   (ii)  the card leaving in progress or being deleted (`forgetQueued` via settleClaim/delete);
//   (iii) a STALENESS clear for a marker at least `QUEUED_MARKER_GRACE_MS` old, read at an
//         `agent_end` or an idle board-open that also reports nothing pending. The grace is
//         a heuristic: it bounds how long `<` can be refused after the person pulled a
//         queued follow-up back into the editor (Escape/Alt+Up) and discarded it. Delete,
//         `>` and `p` always work.
//
// `clearQueuedCards` is the process-wide reset (tests, and nothing else): no host boundary
// calls it any more.
const QUEUED_MARKER_GRACE_MS = 10_000;
const queued = new Map();

function markQueued(taskId, tag, at) {
  queued.set(taskId, {
    tag: typeof tag === 'string' && tag !== '' ? tag : null,
    at: typeof at === 'number' ? at : Date.now(),
  });
}

function isQueued(taskId) {
  return queued.has(taskId);
}

function queuedCount() {
  return queued.size;
}

function clearQueuedCards() {
  queued.clear();
}

function forgetQueued(taskId) {
  queued.delete(taskId);
}

// (i) delivery: the host handed THIS process's prompt to the agent. Only the marker whose
// claim tag the text starts with goes; another card's waiting message keeps its own.
function settleQueuedDelivery(text) {
  const body = typeof text === 'string' ? text : '';
  if (body === '') return 0;
  let cleared = 0;
  for (const [taskId, marker] of [...queued]) {
    if (marker.tag !== null && body.startsWith(marker.tag)) {
      queued.delete(taskId);
      cleared += 1;
    }
  }
  return cleared;
}

// (iii) staleness: the host reports nothing pending, but a marker produced a moment ago may
// still be on its way INTO the queue, so only markers past the grace are released here.
function forgetStaleQueued(at) {
  const now = typeof at === 'number' ? at : Date.now();
  let cleared = 0;
  for (const [taskId, marker] of [...queued]) {
    if (now - marker.at >= QUEUED_MARKER_GRACE_MS) {
      queued.delete(taskId);
      cleared += 1;
    }
  }
  return cleared;
}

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

// D20: the card of a queued follow-up cannot go back to Backlog. The message will still
// be delivered, so another session could send the card again meanwhile: two agents would
// receive one task. A queued message cannot be withdrawn, so the refusal is the rule —
// the forward actions (Done, a PR) and delete stay allowed.
function refuseQueuedReturn(action, env) {
  const task = action.task && typeof action.task === 'object' ? action.task : null;
  const label = task && typeof task.title === 'string' ? `"${task.title}"` : `#${task && task.id}`;
  tell(env, `tasks: ${label} is queued for the agent: it will run when the current work finishes`, 'info');
  const read = store.readBoard(env.file);
  return { board: read.ok ? read.board : undefined };
}

// S14: a card is claimed the moment a session uses it, so the busy path claims first
// and queues second — the reverse lets two sessions hand one task to two agents. The
// claim goes through the journal with the idle path's own conditions; the fresh card is
// read back, and only then is the FRESH description queued as the host's follow-up.
async function claimAndQueue(action, env, sessionId) {
  const taken = await update(env, takeFromBacklog(action.task.id, sessionId, env.now()));
  if (!taken.ok) return { board: taken.board };
  const fresh = taken.board.tasks.find((task) => task.id === action.task.id);
  // The claim applied, but the append and the queue are not one step: another session
  // may have deleted or reassigned the card in between. Queuing then would hand the
  // agent a task nobody owns (or that no longer exists).
  if (!fresh || fresh.status !== 'in_progress' || fresh.sessionId !== sessionId) {
    tell(env, 'this task was deleted or taken by another session, so nothing was queued', 'error');
    return { board: taken.board };
  }
  try {
    // D21: the marker is tied to the message identity, so it is set BEFORE the host is
    // asked to enqueue: the host enqueues asynchronously, and a boundary that reads "nothing
    // pending" meanwhile must not find a card bare. A refused enqueue and a rolled-back
    // claim drop it again.
    const prompt = claims.taggedPrompt(fresh);
    markQueued(fresh.id, claims.formatClaimTag(fresh), env.now());
    env.queue(prompt);
  } catch (err) {
    forgetQueued(action.task.id);
    await releaseOwnClaim(action.task.id, sessionId, env);
    tell(env, `tasks: the task could not be queued for the agent: ${(err && err.message) || err}`, 'error');
    return { board: store.readBoard(env.file).board };
  }
  // D20: while the message waits in the host's queue the card may not go back to Backlog.
  tell(env, `tasks: the agent is busy, so "${fresh.title}" is queued for the agent: it will run when the current work finishes`, 'info');
  return { close: true };
}

async function send(action, env) {
  const sessionId = typeof env.sessionId === 'string' ? env.sessionId : '';
  if (sessionId === '') {
    tell(env, 'tasks: this session has no id yet, so the task cannot be assigned to it', 'error');
    return {};
  }
  if (!env.isIdle()) return claimAndQueue(action, env, sessionId);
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
// `/warp` fork acts as the owner for the FORWARD actions (done and a linked PR). It
// never authorizes the return to backlog, which is the exact owner's alone (D12).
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

// D19/D20: a claim tag only suppresses a repeat while that claim is CURRENT, so a card that
// leaves in progress drops its delivery record, and with it its queue marker. The hook drops
// neither when it merely OBSERVES that change in another process; this half keeps the
// process that made it exact, which is what lets a re-claim that starts in the same
// millisecond be delivered again.
function settleClaim(taskId, answer) {
  const folded = answer && answer.board;
  const task = folded && Array.isArray(folded.tasks) ? folded.tasks.find((entry) => entry.id === taskId) : null;
  if (!task || task.status !== 'in_progress') {
    claims.forgetClaim(taskId);
    forgetQueued(taskId);
  }
}

// A PR number from what the person typed: `12`, `#12` or a pull request URL.
function parsePrNumber(text) {
  const raw = typeof text === 'string' ? text.trim() : '';
  const match = /^#?(\d+)$/.exec(raw) || /\/pull\/(\d+)(?:[/?#].*)?$/.exec(raw);
  const number = match ? Number(match[1]) : NaN;
  return Number.isInteger(number) && number > 0 ? number : null;
}

// S9: a PR the person picked or typed. Only an in-progress task this session owns
// takes one, and there is no unlink (D13).
async function linkPr(id, prNumber, env) {
  const answer = await update(env, (current) => board.linkPr(current, id, prNumber, env.now(), { sessionIds: lineageOf(env) }));
  settleClaim(id, answer);
  return answer;
}

// S5: this session (or its lineage, `env.sessionIds`) opened PR `prNumber`. The
// one in-progress task it owns closes with it. A session that owns none is just
// working on something else — silence. One that owns several cannot say which
// the PR closes, so nothing moves and the person is told how to link it.
async function onPullRequestCreated(prNumber, env) {
  const result = await store.updateBoard(env.file, (current) => board.completeBySession(current, env.sessionIds, prNumber, env.now()));
  const read = store.readBoard(env.file);
  const answer = { board: read.ok ? read.board : undefined };
  if (result.ok) settleClaim(result.task.id, answer);
  if (result.ok) tell(env, `Task "${result.task.title}" is done: PR #${prNumber}`, 'info');
  else if (result.reason === 'ambiguous') {
    tell(env, `PR #${prNumber} opened, but this session has several tasks in progress: open /tasks and press p on the right one`, 'info');
  } else if (result.reason !== 'none') tell(env, result.error, 'error');
  return answer;
}

async function apply(action, env) {
  switch (action.type) {
    case 'send':
      return send(action, env);
    case 'move': {
      const sessionId = typeof env.sessionId === 'string' ? env.sessionId : '';
      // D20: a queued follow-up cannot be withdrawn, so its card stays claimed until the
      // host proves the queue empty. `>` and `p` are forward actions and stay allowed.
      if (action.to === 'backlog' && isQueued(action.task.id)) return refuseQueuedReturn(action, env);
      // The card named a column: a move is refused when another session already
      // took the task somewhere else, instead of undoing what it did. The exact
      // owner returns an in-progress task to backlog; the `/warp` lineage is the
      // same work for the forward moves, and the model decides which is which.
      const answer = await update(env, (current) => board.moveTask(current, action.task.id, action.to, {
        sessionId, sessionIds: lineageOf(env), now: env.now(), from: action.task.status,
      }));
      settleClaim(action.task.id, answer);
      return answer;
    }
    case 'delete': {
      // S15: any session deletes a task of any column, and nothing else is asked. A
      // deleted card takes its claim (D19) and its queue marker (D20) with it: the id is
      // never reused, and the host's own boundary clears whatever is left.
      const answer = await update(env, (current) => board.deleteTask(current, action.task.id));
      if (answer.ok) {
        claims.forgetClaim(action.task.id);
        forgetQueued(action.task.id);
      }
      return answer;
    }
    case 'open-pr': {
      const opened = typeof env.openPr === 'function' ? await env.openPr(action.task.prNumber) : { ok: false, error: 'tasks: this host cannot open a pull request' };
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

// The text the person typed for a new task (`id` null) or an edit.
async function saveText(id, text, env) {
  const fields = parseTaskText(text);
  return update(env, (current) => (id === null
    ? board.createTask(current, fields, env.now())
    : board.editTask(current, id, fields)));
}

module.exports = {
  QUEUED_MARKER_GRACE_MS, apply, clearQueuedCards, forgetStaleQueued, forgetQueued, isQueued, linkPr,
  onPullRequestCreated, queuedCount, releaseGone, parsePrNumber, parseTaskText, saveText,
  settleQueuedDelivery, taskText,
};
