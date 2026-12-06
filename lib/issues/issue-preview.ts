'use strict';
// ONE issue preview, migrated from the source package's issue panel (S16), where
// it was shared by every surface that shows an issue beside a list and was
// extracted whole so a field added once showed up everywhere. That second,
// smaller formatter had left the detail pane without assignees, comments or
// projects. Here `/issues` renders through this formatter once it is wired, and
// the field set is the original one whole — nothing shrank in the move.
//
// Purity: plain data in, styled strings out. The caller injects `paint`,
// `emphasis`, its own `wrap` and, for deterministic tests, the clock. No
// filesystem, network or registry access happens here.
//
// Contract
//   issueDetailLines(detail, comments, options) -> string[]
//     detail   an issue as `gh` normalizes it (number, title, state, author,
//              labels, assignees, createdAt, updatedAt, commentsCount,
//              reactions{plusOne}, projects, linkedPullRequests,
//              linkedPullRequestsTruncated, unavailable, metadataError,
//              body). Every field is optional.
//     comments an array of `{ author, body, createdAt }`; anything else is
//              treated as "no comments yet".
//     options  { width, paint, emphasis, wrap, cache, note, pending, now, ranges }
//              `note`    an extra short fact for the state row (a caller may
//                        pass a worktree's assignment state); it never
//                        replaces a fact of the issue itself.
//              `pending` true while a richer read is still in flight: the
//                        fields already known render, the read is named, and
//                        the body/comments are NOT invented from the row.
//              `now`     epoch ms for the relative ages.
//              `cache`   a wrap memo from `createWrapCache()`; the default is
//                        the module's shared instance (S23).
//              `ranges`  a caller-owned array the formatter APPENDS one click
//                        range per linked PR number to, as
//                        `{kind:'pullRequest', number, line, start, end}`.
//                        `line` is an index into the RETURNED rows and
//                        `start`/`end` are the plain cell columns of that
//                        `#N` token inside it (the token is ASCII, so its
//                        character index is its column). Only the numbers the
//                        relation row printed become ranges: the row label,
//                        the separators, the truncation ellipsis and any `#N`
//                        that appears in the title, the body or a comment
//                        carry none, so a click can never open the whole line.
//                        Without a collector nothing changes.
//              `hover`   the linked PR number the pointer is over, if any. That
//                        one `#N` token is painted in the hover role the rail
//                        gives a hovered row; nothing else, and no range moves.
//                        The caller passes what the SAME hit test as the click
//                        answered, so the two can never disagree.
//
// The pane's blocks are separated by the full-width rule the ODD reader already
// draws (`lib/odd-markdown.js` paints `'─'.repeat(width)`, here in the muted
// role): the metadata block from the body, the body from the comments and each
// comment from the next. No rule precedes the first row, none follows the last,
// and a block the issue does not have adds none.
//
// S23: the wrap is memoized. A repaint at an unchanged width used to re-wrap
// the whole body and every comment of the issue on screen; the memo is keyed
// by the EXACT text and the width it was wrapped for, so an unchanged repaint
// wraps nothing while a changed body or pane always misses — a stale row can
// never be served.
//
// Absent metadata is omitted rather than printed as "none" or "0": an empty
// assignee/project list or an empty linked-PR list does not add an optional
// row; reaction/comment counters remain explicit facts, including measured
// zeros. A relation that could not be read is omitted the same way, never
// announced, and S4 marks a capped linked-PR page as truncated.
//
// S13: the title is a TITLE, not a control. Its role comes from the shared
// table in `lib/tui-paint.js` (`ROLES.title`) instead of a role name written
// here, so this preview cannot drift into its own title colour: the `/issues`
// reading pane, the reader frames and the warp/create panels all paint their
// titles with the one role, and a change to that table moves every one of them
// at once. That role is `customMessageLabel` — the one the
// Pi Agents view paints its own frame title with (`gentle-pi/lib/agents-view.ts:42`
// maps `TITLE: "customMessageLabel"`, painted at line 437). The rest of the formatter keeps the
// roles it already had (`accent` state, `muted` notes, `border` comment rule,
// `dim` end marker) and everything else stays the caller's plain text.

const { ROLES: PALETTE_ROLES } = require('../shared/tui-paint.ts');

// The one role a title is painted with. Read once from the shared table: a
// surface that injects its own `paint` still resolves the ROLE (never a colour)
// through its own theme.
const TITLE_ROLE = PALETTE_ROLES.title;
// The role a hovered click target takes. It is the rail's own choice for a
// hovered row (`lib/files-scope-view.js` paints it with the palette `key`), so a
// linked number highlights exactly like every other clickable row of the panel.
const HOVER_ROLE = PALETTE_ROLES.key;

// The horizontal rule the ODD reader draws between its blocks, as wide as the
// pane and in the muted role. One helper, so every boundary of both reading
// panes draws the same characters.
function ruleRow(width, paint) {
  return paint('muted', '─'.repeat(Math.max(1, Math.floor(Number(width) || 1))));
}

function labelName(label) {
  if (typeof label === 'string') return label;
  if (label && typeof label.name === 'string') return label.name;
  return '';
}

function assigneeName(entry) {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry.login === 'string') return entry.login;
  return '';
}

function commentAuthor(comment) {
  if (typeof comment.author === 'string') return comment.author;
  if (comment.author && typeof comment.author.login === 'string') return comment.author.login;
  return 'unknown';
}

// The package's one clock style (issues view, warp facts): just now, minutes,
// hours, days, months, years, always with the `ago` suffix so two surfaces
// never describe the same instant two different ways.
function relativeTime(iso, nowMs) {
  const when = Date.parse(iso);
  if (!Number.isFinite(when)) return 'unknown time';
  const diff = (Number.isFinite(nowMs) ? nowMs : Date.now()) - when;
  if (!Number.isFinite(diff) || diff < 0) return 'just now';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

// Word wrap that never splits a word unless the word alone is wider than the
// pane, and that keeps blank lines as blank rows.
function wrapText(text, width) {
  const room = Math.max(1, Math.floor(Number(width) || 1));
  const out = [];
  for (const paragraph of String(text ?? '').split('\n')) {
    if (paragraph.trim() === '') {
      out.push('');
      continue;
    }
    const words = paragraph.split(/\s+/).filter(Boolean);
    let line = '';
    for (const word of words) {
      if (line !== '' && (line + ' ' + word).length <= room) {
        line += ' ' + word;
        continue;
      }
      if (line !== '') out.push(line);
      let tail = word;
      while (tail.length > room) {
        out.push(tail.slice(0, room));
        tail = tail.slice(room);
      }
      line = tail;
    }
    out.push(line);
  }
  return out.length === 0 ? [''] : out;
}

// One wrap memo entry holds the rows of ONE `wrap` call (a body, a comment),
// and the smallest real caller adds a handful of short lines per paint, so this
// budget covers several issues at both pane widths instead of thrashing.
const WRAP_CACHE_ENTRIES = 400;
// A pathological result (a very narrow pane over a huge body) is returned
// without being stored, so one odd paint cannot pin an enormous row set.
const WRAP_CACHE_ROWS = 20000;

/**
 * A bounded memo of finished wraps, keyed by width + the exact text.
 *
 * Both halves of the key are the whole input of `wrapText`, so a hit can only
 * return rows that the same text at the same width already produced: the memo
 * changes cost, never output. Callers treat the returned rows as read-only —
 * `issueDetailLines` spreads them into its own array.
 *
 * `stats.wraps` counts the wraps actually performed and `stats.hits` the
 * reuses, which is what makes "a repaint re-wraps nothing" observable.
 */
function createWrapCache(limit = WRAP_CACHE_ENTRIES) {
  const max = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : WRAP_CACHE_ENTRIES;
  const entries = new Map();
  const stats = { wraps: 0, hits: 0 };

  function wrap(text, width) {
    const room = Math.max(1, Math.floor(Number(width) || 1));
    const source = String(text ?? '');
    const key = `${room}\u0000${source}`;
    const cached = entries.get(key);
    if (cached) {
      stats.hits += 1;
      // Re-insert, so the Map's own order is the eviction order.
      entries.delete(key);
      entries.set(key, cached);
      return cached;
    }
    stats.wraps += 1;
    const lines = wrapText(source, room);
    if (lines.length <= WRAP_CACHE_ROWS) {
      entries.set(key, lines);
      while (entries.size > max) {
        const oldest = entries.keys().next();
        if (oldest.done) break;
        entries.delete(oldest.value);
      }
    }
    return lines;
  }

  return { wrap, stats };
}

// Every caller that does not inject its own `wrap` shares this instance — every
// reading surface relies on the default — so the memo lives here instead of
// being wired twice.
const defaultWrapCache = createWrapCache();

function identity(_role, text) {
  return String(text);
}

function bold(text) {
  return String(text);
}

// S6: the click ranges of ONE `linked PRs:` row, once it is wrapped. Each `#N`
// token the row actually PRINTED becomes the range of that number on the row it
// landed on; nothing else does. A token the wrap had to split across two rows
// matches on neither, which is the honest answer — no half number is clickable.
// S6/D29: a token that is PART of a longer reference (`owner/repo#N`, the shape
// a link of another repository is painted in) is not a bare `#N` and is skipped,
// so a foreign number can never become a click target of this repository's PR.
function appendLinkedRanges(rows, firstLine, numbers, target, hover, hoverPaint) {
  // Only the rows this relation produced: the collector's array may hold the
  // metadata rows before them, and a range may never point outside its own row.
  for (let at = 0; firstLine + at < rows.length; at += 1) {
    const text = String(rows[firstLine + at] ?? '');
    // The spans of the hovered token on this row, collected first so a painted
    // (longer) row never moves the columns of a later match.
    const hovered = [];
    const pattern = /#(\d+)/g;
    let match = pattern.exec(text);
    while (match !== null) {
      const before = match.index > 0 ? text[match.index - 1] : '';
      const number = Number(match[1]);
      if (/[A-Za-z0-9_/.-]/.test(before) || !numbers.includes(number)) {
        match = pattern.exec(text);
        continue;
      }
      if (Array.isArray(target)) {
        target.push({
          kind: 'pullRequest',
          number,
          line: firstLine + at,
          start: match.index,
          end: match.index + match[0].length,
        });
      }
      if (typeof hoverPaint === 'function' && number === hover) {
        hovered.push({ start: match.index, end: match.index + match[0].length });
      }
      match = pattern.exec(text);
    }
    if (hovered.length === 0) continue;
    let row = text;
    // Right to left, so an earlier span keeps the columns it was found at.
    for (let span = hovered.length - 1; span >= 0; span -= 1) {
      const { start, end } = hovered[span];
      row = `${row.slice(0, start)}${hoverPaint(row.slice(start, end))}${row.slice(end)}`;
    }
    rows[firstLine + at] = row;
  }
}

// One click range the formatter APPENDS to the caller's collector: the columns
// of one `#N` token in the RETURNED rows, and the pull request it names.
interface PreviewRange {
  kind: 'pullRequest';
  number: number;
  line: number;
  start: number;
  end: number;
}

// What the caller may inject: the pane width, the painters, its own wrap (or the
// memo behind it), the clock, and the two optional click surfaces.
interface IssuePreviewOptions {
  width?: number;
  paint?: (role: string, text: string) => string;
  emphasis?: (text: string) => string;
  cache?: { wrap: (text: string, width: number) => string[] };
  wrap?: (text: string) => string[];
  note?: string;
  pending?: boolean;
  now?: number;
  ranges?: PreviewRange[];
  hover?: number;
}

/**
 * The preview pane for ONE issue: identity, state, labels, assignees, author
 * and ages, reaction/comment counts, projects, linked PRs, the body and every
 * comment, in that order (S16).
 *
 * @returns {string[]} styled lines, already wrapped to `options.width`
 */
function issueDetailLines(detail, comments, options: IssuePreviewOptions = {}) {
  const entry = detail && typeof detail === 'object' ? detail : {};
  const settings = options && typeof options === 'object' ? options : {};
  const width = Math.max(1, Math.floor(Number(settings.width) || 1));
  const paint = typeof settings.paint === 'function' ? settings.paint : identity;
  const emphasize = typeof settings.emphasis === 'function' ? settings.emphasis : bold;
  const cache = settings.cache && typeof settings.cache.wrap === 'function' ? settings.cache : defaultWrapCache;
  const wrap = typeof settings.wrap === 'function' ? settings.wrap : (text) => cache.wrap(text, width);
  const list = Array.isArray(comments) ? comments : [];
  const nowMs = Number.isFinite(settings.now) ? settings.now : Date.now();
  // S6: the caller's optional click-range collector (see the contract above).
  const ranges = Array.isArray(settings.ranges) ? settings.ranges : null;
  // The pointer's target: the linked number it is over, if any.
  const hover = Number.isInteger(settings.hover) && settings.hover > 0 ? settings.hover : null;
  const hoverPaint = hover === null ? null : (text) => emphasize(paint(HOVER_ROLE, text));

  const lines = [];
  // S13: the title asks for the shared title role, and keeps its emphasis.
  lines.push(emphasize(paint(TITLE_ROLE, `#${entry.number} ${entry.title || '(no title)'}`)));
  const state = String(entry.state || 'open');
  const stateLine = [paint(state === 'closed' ? 'muted' : 'accent', `[${state}]`)];
  if (typeof settings.note === 'string' && settings.note.length > 0) {
    stateLine.push(paint('muted', settings.note));
  }
  lines.push(stateLine.join(' · '));

  const labels = (Array.isArray(entry.labels) ? entry.labels : []).map(labelName).filter(Boolean);
  lines.push(labels.length > 0 ? `labels: ${labels.join(', ')}` : paint('muted', '(no labels)'));
  const assignees = (Array.isArray(entry.assignees) ? entry.assignees : []).map(assigneeName).filter(Boolean);
  if (assignees.length > 0) lines.push(`assignees: ${assignees.join(', ')}`);

  // S16: while a richer read is in flight the row's own facts are already on
  // screen and the read is NAMED — an empty-looking pane must not read as
  // "this issue has no body". The counters and the body are not invented from
  // a row that never carried them.
  if (settings.pending === true) {
    const pending = [];
    for (const line of lines) pending.push(...wrap(line));
    // S9 (T10): a row already knows its author, so the framed identity is
    // complete before the body is; the ages and counters still wait for the
    // richer read (they are not invented from a row that never carried them).
    if (typeof entry.author === 'string' && entry.author.length > 0) {
      pending.push(...wrap(`by ${entry.author}`));
    }
    pending.push(paint('muted', 'loading…'));
    return pending;
  }

  lines.push(
    `by ${entry.author || 'unknown'} · created ${relativeTime(entry.createdAt, nowMs)} · updated ${relativeTime(entry.updatedAt, nowMs)}`,
  );
  const plusOne = entry.reactions && Number.isFinite(Number(entry.reactions.plusOne))
    ? Number(entry.reactions.plusOne)
    : 0;
  const stored = Number.isFinite(Number(entry.commentsCount)) ? Number(entry.commentsCount) : 0;
  lines.push(`👍 ${plusOne} · ${Math.max(stored, list.length)} comments`);
  // S9/S6: only data the issue actually has. An empty relation is omitted, not
  // rendered as "none", and an unreadable relation is one short status instead
  // of the scopes or reasons behind it.
  const projects = (Array.isArray(entry.projects) ? entry.projects : [])
    .map((project) => (project && project.title ? String(project.title) : ''))
    .filter(Boolean);
  if (projects.length > 0) lines.push(`projects: ${projects.join(', ')}`);
  // S1: every linked PR is named by number, ascending, never counted; S4 keeps
  // a capped page honest with a trailing ellipsis instead of passing for the
  // whole list.
  const linkedPrs = (Array.isArray(entry.linkedPullRequests) ? entry.linkedPullRequests : [])
    .filter((number) => Number.isInteger(number) && number > 0);
  // S6/D29: a linked pull request of ANOTHER repository is the other half of the
  // same rule. It is named as `owner/repo#N` — the repository it belongs to, so
  // nobody reads it as one of this repository's numbers — and it is not a click
  // range: this panel can only open a pull request it has an identity for.
  const foreignPrs = (Array.isArray(entry.linkedPullRequestsForeign) ? entry.linkedPullRequestsForeign : [])
    .filter((ref) => ref && typeof ref === 'object' && typeof ref.repository === 'string'
      && ref.repository !== '' && Number.isInteger(ref.number) && ref.number > 0)
    .map((ref) => `${ref.repository}#${ref.number}`);
  // The index of the relation row in `lines`, so its ranges can be reported
  // against the rows `wrap` actually produced (−1 when the pane has none).
  let linkedRowAt = -1;
  if (linkedPrs.length > 0 || foreignPrs.length > 0) {
    const listed = [...linkedPrs.map((number) => `#${number}`), ...foreignPrs].join(', ');
    linkedRowAt = lines.length;
    lines.push(`linked PRs: ${listed}${entry.linkedPullRequestsTruncated === true ? ', …' : ''}`);
  }
  // A relation that could not be read (`unavailable`) or a whole failed read
  // (`metadataError`) paints NOTHING: the pane stays quiet, exactly as it does for a
  // relation the issue simply does not have. The fields stay on the issue for the
  // callers that gate on them (the permissions fail closed on `metadataError`).

  const out = [];
  for (let at = 0; at < lines.length; at += 1) {
    const rows = wrap(lines[at]);
    const base = out.length;
    out.push(...rows);
    // S6: the relation row is the ONLY source of click ranges, and they are
    // reported against the rows `wrap` produced, so a wrapped list maps right.
    if (at === linkedRowAt) appendLinkedRanges(out, base, linkedPrs, ranges, hover, hoverPaint);
  }
  // The metadata block ends here, and the body follows behind ONE full-width
  // rule; the comments and every comment-to-comment boundary get the same one.
  out.push(ruleRow(width, paint));
  out.push(...wrap(entry.body || '(no description)'));
  list.forEach((comment, at) => {
    out.push(ruleRow(width, paint));
    out.push(paint('border', `─ ${commentAuthor(comment)} · ${relativeTime(comment.createdAt, nowMs)} ─`));
    const body = typeof comment.body === 'string' ? comment.body : '';
    out.push(...wrap(body));
    if (at === list.length - 1) out.push(paint('dim', '(end of issue)'));
  });
  if (list.length === 0) {
    out.push('');
    out.push(paint('dim', '(end of issue)'));
  }
  return out;
}

module.exports = { issueDetailLines, relativeTime, wrapText, createWrapCache, defaultWrapCache };
