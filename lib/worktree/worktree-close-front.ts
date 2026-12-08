'use strict';
// The close front: removing a checkout, and the readings the tools and the warp share around it.
//
// A checkout is removed by the `/warp` panel's delete, never by an agent, and the selection
// (`resolveCheckoutByName`), the live-identity snapshot (`warpDeleteIdentity` /
// `warpIdentityWords`) and the active-session guard are read by the warp's own paths as well. Pi
// loads every extension with its own module instances, so a front that lives inside one entry
// cannot be called by the other; this module is what keeps one implementation of both.
//
// The create's result and text helpers arrive from the create front relatively, exactly like the
// rest of `lib/worktree/`, and nothing here reaches the entry-side seam.
const fs = require('node:fs');
const path = require('node:path');
const { toolCwd } = require('../extension-support/context.ts');
const { libRunner } = require('../extension-support/lib-seam.ts');
const { checkoutState } = require('../extension-support/checkouts.ts');
const { textResult, errorResult, warpClean, slugPart } = require('./worktree-create-front.ts');

// Realpath identities of live checkouts, for symlink-transparent
// liveness: a registry row that reaches a live checkout through a
// symlink shares its realpath even though the spellings differ. Built
// through checkoutState: a git entry contributes only when something
// exists there AND it is a directory, so a hand-deleted checkout git
// still records never makes a row live. Relative list paths (never
// expected from git) resolve against the repository root, never the
// process cwd.
function liveIdentities(listed, repoRoot) {
  const ids = new Set();
  for (const entry of listed || []) {
    if (!entry || typeof entry.path !== "string" || entry.path.length === 0) continue;
    const st = checkoutState(entry.path, repoRoot);
    if (!st.exists || !st.isDirectory) continue;
    if (st.real !== null) ids.add(st.real);
    else if (st.absolute !== null) ids.add(st.absolute);
  }
  return ids;
}

function closeSuccessText(branch, branchKept) {
  const name = warpClean(branch, 'worktree');
  return `removed: ${slugPart(branch)} · ${name}\n${branchKept === false ? 'branch deleted' : 'branch kept'}`;
}

// The EXACT checkout a deletion names, read on both sides of the question.
// `absolute` is the path the selector offered, `real` the checkout that path
// resolves to right now, and `link`/`linkTarget` say whether that path IS a
// symbolic link — the shape a swap takes, because every offered row is a live
// checkout's own realpath (`warpOfferedCheckouts`), never a link.
function warpDeleteIdentity(targetPath, repoRoot) {
  const state = checkoutState(targetPath, repoRoot);
  let link = false;
  let linkTarget = null;
  let dev = null;
  let ino = null;
  if (state.absolute !== null) {
    try {
      link = fs.lstatSync(state.absolute).isSymbolicLink();
      if (link) linkTarget = fs.readlinkSync(state.absolute);
    } catch {
      // A path that cannot be lstat'ed is not readable as a link; `exists`
      // already reports that it is not there.
      link = false;
      linkTarget = null;
    }
    // The DIRECTORY behind the path (`statSync` follows a link, which is
    // reported above): its device/inode pair is what tells the approved
    // checkout apart from a different directory later placed at the same path,
    // which a realpath comparison cannot see. Best-effort: `null` means the
    // reading is unavailable, and callers decide whether that fails closed.
    try {
      const stats = fs.statSync(state.absolute);
      dev = typeof stats.dev === "number" ? stats.dev : null;
      ino = typeof stats.ino === "number" ? stats.ino : null;
    } catch {
      dev = null;
      ino = null;
    }
  }
  return {
    absolute: state.absolute,
    real: state.real,
    exists: state.exists,
    isDirectory: state.isDirectory,
    link,
    linkTarget,
    dev,
    ino,
  };
}

// What the path is NOW, in the human's words, for a refusal. A link is named
// with the target it carries and what that resolves to, because "a symlink"
// alone does not say which checkout a remover would reach.
function warpIdentityWords(identity) {
  const read = identity && typeof identity === "object" ? identity : {};
  const real = typeof read.real === "string" ? `'${read.real}'` : "nothing (the path does not resolve)";
  if (read.link === true) {
    const target = typeof read.linkTarget === "string" ? `'${read.linkTarget}'` : "an unreadable target";
    return `a symbolic link to ${target}, which resolves to ${real}`;
  }
  return real;
}

// Rank registry entries by common-prefix score against the query so an
// unregistered close target can name the closest registered candidates.
function rankCandidates(query, entries) {
  const q = String(query);
  return entries
    .map((entry) => {
      const name = String(entry.branch || "");
      const shared = Math.min(q.length, name.length);
      let score = 0;
      while (score < shared && q[score] === name[score]) score += 1;
      let pathBonus = 0;
      try {
        if (typeof entry.path === "string" && entry.path.includes(q)) {
          pathBonus = Math.min(3, Math.floor(q.length / 4));
        }
      } catch {
        pathBonus = 0;
      }
      return { entry, score: score + pathBonus };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((ranked) => ranked.entry);
}

// Checkouts from the pre-removal snapshot that are gone now, excluding
// the target itself. A hostile or confused remover that deleted another
// checkout fails loudly through this: the caller names the vanished path
// instead of treating the close as successful (or as a bare failure).
// Never throws and never masks the caller's own error. Pass the
// already-fetched post listing when there is one; otherwise one is fetched
// best-effort. When no post-removal listing is available (it failed), the
// comparison falls back to an existence check on the pre-removal live
// paths: a pre-removal live checkout whose directory no longer exists has
// vanished. Every probe is absolute and never consults the process cwd.
async function vanishedCheckouts(git: any, repoRoot: any, live: any, resolvedTarget: any, after?: any) {
  // S21: the only child here is a fallback listing, awaited like every other
  // interactive read so a slow repository never freezes the host.
  const runAsync = libRunner(git);
  // Identity through the consolidated predicate: compare resolved
  // realpaths (absolute fallback), never bare spellings, so a symlink
  // spelling of a surviving checkout is not misreported as vanished. The
  // target itself is excluded by the same resolved identity (absolute OR
  // realpath), never by lexical spelling alone. Both legs name only paths
  // where NOTHING exists — a path replaced by a FILE reads `missing` in
  // the list and is not reported vanished here either, so list, create and
  // close agree that exists AND is-a-directory is the rule.
  let targetReal = null;
  try {
    targetReal = checkoutState(resolvedTarget, repoRoot).real;
  } catch {
    targetReal = null;
  }
  const isTarget = (st) => {
    if (st.absolute === null) return true;
    if (st.absolute === resolvedTarget) return true;
    if (st.real !== null && targetReal !== null && st.real === targetReal) return true;
    return false;
  };
  const identityOf = (item) => {
    if (!item || typeof item.path !== "string" || item.path.length === 0) return null;
    const st = checkoutState(item.path, repoRoot);
    if (st.absolute === null) return null;
    if (isTarget(st)) return null;
    return { id: st.real !== null ? st.real : st.absolute, absolute: st.absolute, exists: st.exists, isDirectory: st.isDirectory };
  };
  let current = after;
  if (!current) {
    try {
      current = await git.listWorktreesAsync(repoRoot, { runAsync });
    } catch {
      current = null;
    }
  }
  if (current) {
    try {
      const afterSet = new Set();
      for (const item of current) {
        const seen = identityOf(item);
        // The target itself is excluded by identityOf; every other listed
        // record counts as present by resolved identity.
        if (seen !== null) afterSet.add(seen.id);
      }
      const vanished = [];
      for (const item of live || []) {
        const before = identityOf(item);
        if (before === null) continue;
        if (!afterSet.has(before.id)) {
          // Same rule as the fallback: only a path where NOTHING exists
          // has vanished; a FILE reads missing, never vanished.
          if (!before.exists) vanished.push(before.absolute);
        }
      }
      return vanished;
    } catch {
      // Fall through to the existence check below.
    }
  }
  const vanished = [];
  try {
    for (const item of live || []) {
      const before = identityOf(item);
      if (before === null) continue;
      // Only a path where nothing exists has vanished: something present
      // (even a FILE) is reported `missing` elsewhere, never vanished.
      if (!before.exists) vanished.push(before.absolute);
    }
  } catch {
    return [];
  }
  return vanished;
}

// S24 name resolution — the ONE place checkout names resolve to
// checkouts. The `/warp` command and the removal path both call this, never
// separate logic. A name is the flattened branch
// slug (`slugifyBranch`, already exported by lib/worktree/worktree-git.ts), or
// `principal` for the principal checkout.
//
// `principal` is `{path, branch} | null` (null when git's listing names
// no principal). Returns either:
// - `{ok: true, kind: "principal", name, path, branch, entry: null}`, or
// - `{ok: true, kind: "agent", name, path, branch, entry}`, or
// - `{ok: false, error, candidates}` where candidates are the known names
//   for the fail-closed message.
// An unknown name fails closed; two registry rows flattening to one name
// are AMBIGUOUS and fail closed naming every matching row, never picking
// one.
// Names are the flattened branch slug, and `principal` is reserved for the
// principal checkout. A branch whose slug is also `principal`, or a live
// checkout the registry does not own that shares a name with a registered
// row, makes that name genuinely ambiguous to whoever read it in the
// listing — so those cases fail closed instead of silently selecting one
// checkout. The caller can always pass the path or the branch.
function slugOf(git, branch) {
  try {
    const slug = typeof branch === "string" ? git.slugifyBranch(branch) : null;
    return typeof slug === "string" && slug.length > 0 ? slug : null;
  } catch {
    return null;
  }
}

function prefixScore(query, slug) {
  const q = String(query);
  const s = String(slug);
  const shared = Math.min(q.length, s.length);
  let score = 0;
  while (score < shared && q[score] === s[score]) score += 1;
  return score;
}

// Live checkouts git lists that no registry row owns, by resolved identity.
// `all: true` prints them, so a name they share with a registered row is
// ambiguous to the reader even though only the registered row is selectable.
// The principal checkout is NOT one of them: it prints as `principal`, never
// by its branch, so a branch whose slug happens to equal the principal's own
// branch slug leaves the name unique instead of colliding with it.
function liveUnregisteredEntries(rows, live, repoRoot, principal) {
  const owned = new Set();
  for (const row of rows) {
    if (!row || typeof row.path !== "string" || row.path.length === 0) continue;
    const st = checkoutState(row.path, repoRoot);
    if (st.absolute !== null) owned.add(st.absolute);
    if (st.real !== null) owned.add(st.real);
  }
  let principalId = null;
  if (principal && typeof principal.path === "string" && principal.path.length > 0) {
    const st = checkoutState(principal.path, repoRoot);
    principalId = st.real !== null ? st.real : st.absolute;
  }
  const out = [];
  for (const entry of live || []) {
    if (!entry || typeof entry.path !== "string" || entry.path.length === 0) continue;
    const st = checkoutState(entry.path, repoRoot);
    // The same liveness the listing applies: a git record whose directory is
    // gone (prunable) is not printed as an unregistered checkout, so it must
    // not make a name ambiguous either.
    if (!st.exists || !st.isDirectory) continue;
    const id = st.real !== null ? st.real : st.absolute;
    if (id === null || owned.has(id)) continue;
    if (principalId !== null && id === principalId) continue;
    out.push({ path: id, branch: entry.branch || "(detached)" });
  }
  return out;
}

// S29 name-or-path resolution shared by close (and, through its own
// call below, session open): the SAME field accepts a name OR a path —
// the name first (the caller tries `resolveCheckoutByName`), then the
// path. A path resolves only when it exists, is a directory, and belongs
// to this project's worktrees: it must match a registered row by
// resolved identity AND be a live checkout in git's listing. Anything
// else yields null so the caller fails closed with the name error.
function resolveClosePathEntry(raw, git, read, live, repoRoot) {
  try {
    if (typeof raw !== "string" || raw.length === 0) return null;
    const st = checkoutState(raw, repoRoot);
    if (st.absolute === null || !st.exists || !st.isDirectory) return null;
    const id = st.real !== null ? st.real : st.absolute;
    if (id === null) return null;
    if (!liveIdentities(live, repoRoot).has(id)) return null;
    const rows = read && Array.isArray(read.worktrees) ? read.worktrees : [];
    for (const row of rows) {
      if (!row || typeof row.path !== "string" || !path.isAbsolute(row.path)) continue;
      const rst = checkoutState(row.path, repoRoot);
      const rid = rst.real !== null ? rst.real : rst.absolute;
      if (rid !== null && rid === id) return row;
    }
    return null;
  } catch {
    return null;
  }
}

// S39 current branch, shared by the resolver, the listing, the selector
// and the warp: map each live checkout identity to its CURRENT branch from
// git. The registry row keeps the branch recorded at creation time, so this
// map is the refresh source and the registry field is the fallback only.
function liveBranchMap(live, repoRoot) {
  const map = new Map();
  try {
    for (const record of live || []) {
      if (!record || typeof record.path !== "string" || record.path.length === 0) continue;
      const rst = checkoutState(record.path, repoRoot);
      const rid = rst.real !== null ? rst.real : rst.absolute;
      if (rid === null) continue;
      if (typeof record.branch === "string" && record.branch.length > 0 && !map.has(rid)) {
        map.set(rid, record.branch);
      }
    }
  } catch {
    // No live map: every caller falls back to its registry field.
  }
  return map;
}

// How many registry rows claim each checkout identity. The CURRENT branch
// replaces a row's stored branch only when that row is the checkout's sole
// claimant: several rows may deliberately reach one checkout (a symlink
// spelling kept under its own name), and there the stored names stay so the
// ambiguity keeps resolving.
function registryClaimCounts(rows, repoRoot) {
  const counts = new Map();
  try {
    for (const row of rows || []) {
      if (!row || typeof row.path !== "string" || !path.isAbsolute(row.path)) continue;
      const rst = checkoutState(row.path, repoRoot);
      const rid = rst.real !== null ? rst.real : rst.absolute;
      if (rid === null) continue;
      counts.set(rid, (counts.get(rid) || 0) + 1);
    }
  } catch {
    // No counts: callers keep their registry fields.
  }
  return counts;
}

function resolveCheckoutByName(name: any, git: any, read: any, principal: any, live: any, repoRoot: any, opts?: any) {
  // S14: the warp allows a single unregistered match (`{allowUnregistered:
  // true}`); close-by-name and session-open keep the default refusal so
  // their semantics do not change.
  const rows = read && Array.isArray(read.worktrees) ? read.worktrees : [];
  const extras = liveUnregisteredEntries(rows, live, repoRoot, principal);
  const knownNames = [];
  if (principal) knownNames.push("principal");
  const seen = new Set();
  for (const item of [...rows, ...extras]) {
    const slug = slugOf(git, item && item.branch);
    if (slug === null || seen.has(slug)) continue;
    seen.add(slug);
    knownNames.push(slug);
  }
  if (name === "principal") {
    const clashes = [];
    for (const row of rows) {
      if (slugOf(git, row && row.branch) === "principal") clashes.push(`'${row.branch}' at ${row.path}`);
    }
    for (const extra of extras) {
      if (slugOf(git, extra.branch) === "principal") clashes.push(`'${extra.branch}' at ${extra.path} (unregistered)`);
    }
    if (clashes.length > 0) {
      return {
        ok: false,
        error: `worktree name "principal" is ambiguous: it names the principal checkout and ${clashes.join(", ")}; pass the path or branch instead`,
        candidates: knownNames,
      };
    }
    if (principal) {
      return {
        ok: true, kind: "principal", name: "principal",
        path: principal.path, branch: principal.branch, entry: null,
      };
    }
    return {
      ok: false,
      error: `no registered worktree for "principal": the principal checkout could not be determined; known worktrees: ${knownNames.join(", ") || "(none)"}`,
      candidates: knownNames,
    };
  }
  // S39: a row matches by its stored slug OR by its CURRENT live-branch
  // slug, so the refreshed name the listing and the selector show stays
  // warpable. One row matching twice still counts once.
  const liveById = liveBranchMap(live, repoRoot);
  const matches = [];
  for (const row of rows) {
    if (slugOf(git, row && row.branch) === name) {
      matches.push(row);
      continue;
    }
    if (row && typeof row.path === "string" && path.isAbsolute(row.path)) {
      const rst = checkoutState(row.path, repoRoot);
      const rid = rst.real !== null ? rst.real : rst.absolute;
      const current = rid !== null ? liveById.get(rid) : undefined;
      if (typeof current === "string" && slugOf(git, current) === name) matches.push(row);
    }
  }
  const extraMatches = extras.filter((extra) => slugOf(git, extra.branch) === name);
  if (matches.length + extraMatches.length > 1) {
    const named = [
      ...matches.map((row) => `'${row.branch}' at ${row.path}`),
      ...extraMatches.map((extra) => `'${extra.branch}' at ${extra.path} (unregistered)`),
    ].join(", ");
    return {
      ok: false,
      error: `worktree name "${name}" is ambiguous: ${named}; pass the path or branch instead`,
      candidates: knownNames,
    };
  }
  if (matches.length === 1) {
    const row = matches[0];
    return {
      ok: true, kind: "agent", name,
      path: row.path, branch: row.branch, entry: row,
    };
  }
  if (extraMatches.length === 1) {
    const only = extraMatches[0];
    // S14: the warp moves to a lone unregistered checkout; every other
    // caller keeps the refusal (close never acts on one).
    if (opts && opts.allowUnregistered === true) {
      return {
        ok: true, kind: "unregistered", name,
        path: only.path, branch: only.branch, entry: null,
      };
    }
    return {
      ok: false,
      error: `no registered worktree for ${JSON.stringify(name)}: '${only.branch}' at ${only.path} is unregistered, and neither close nor warp acts on an unregistered checkout`,
      candidates: knownNames,
    };
  }
  // Unknown: fail closed in the style of the unknown-path error, naming
  // the closest known candidates by name.
  const ranked = [
    ...rows.map((row) => ({ branch: row && row.branch, path: row && row.path })),
    ...extras,
  ]
    .map((item) => ({ item, slug: slugOf(git, item.branch) || "" }))
    .sort((a, b) => prefixScore(name, b.slug) - prefixScore(name, a.slug))
    .slice(0, 3);
  const named = ranked.map((item) => `'${item.slug}' (branch '${item.item.branch}') at ${item.item.path}`).join(", ");
  const suffix = ranked.length > 0 ? `: closest worktrees: ${named}` : ": no worktrees are registered";
  return {
    ok: false,
    error: `no registered worktree for ${JSON.stringify(name)}${suffix}`,
    candidates: knownNames,
  };
}

// The principal checkout for name resolution: the live listing entry
// whose resolved identity equals the main root recovered from the shared
// common dir (the same recovery the list uses). Null when git's listing
// names no such entry, so no principal line — and no `principal` name —
// is invented.
function principalForName(git, repoRoot, repo, live) {
  try {
    if (typeof repo.commonDir !== "string" || path.basename(repo.commonDir) !== ".git") return null;
    const rawPrincipal = path.resolve(path.dirname(repo.commonDir));
    const principalState = checkoutState(rawPrincipal, repoRoot);
    const principalPath = principalState.real !== null ? principalState.real : principalState.absolute;
    if (principalPath === null) return null;
    for (const entry of live || []) {
      if (!entry || typeof entry.path !== "string" || entry.path.length === 0) continue;
      const st = checkoutState(entry.path, repoRoot);
      if (st.absolute === null) continue;
      const entryId = st.real !== null ? st.real : st.absolute;
      if (entryId === principalPath) {
        return { path: principalPath, branch: entry.branch || "(detached)" };
      }
    }
    return null;
  } catch {
    return null;
  }
}

// Best-effort session-manager string accessor for the close sequence:
// the current session id or session file, or null when the context
// carries no such accessor. Never throws.
function closeSessionString(ctx, method) {
  try {
    const sm = ctx && ctx.sessionManager;
    if (!sm || typeof sm[method] !== "function") return null;
    const value = sm[method]();
    return typeof value === "string" && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

// S7/S8/S9: the active-session refusal, shared by the removal path the warp
// panel's Ctrl+D drives (lib/worktree/worktree-session-guard.ts).
//
// The guard answers one question per checkout: is a live Pi session working
// there? It reads Gentle Shell's published presence records (heartbeat +
// workspace) and, deterministically, the checkout THIS session stands on. Both
// callers run it, so the panel's refusal and the close can never disagree.
//
// Two outcomes refuse with nothing mutated:
//   - this session is in the checkout: the human is told to warp first
//     (`/warp`), then close. The tool NEVER warps by itself and never closes a
//     pane or workspace: a destructive action that first moves the
//     session would hide the state it was approved on;
//   - another session is in the checkout: the refusal names its RAW session id,
//     joined from the published transport record whose id hashes to that
//     session's presence header, and asks the human to make sure it finished,
//     then close or warp it away from that session. When no transport record
//     joins, the refusal shows the presence hash and says the id could not be
//     resolved — it never invents an id from a label.
// A stale, unattributable or truncated record blocks nothing — it is disclosed
// in `notices` — because the stores are bounded and can outlive a crashed
// process (L13). The guard is BEST EFFORT and is never claimed to be
// exhaustive.
// Returns {refused, text, notices, guard}. A broken guard module fails closed:
// the removal cannot run without the check that gates it.
async function checkoutSessionGuard({ ctx, target, moduleOn }) {
  // modular-tools (`Worktrees+`): the guard belongs to the worktree half, like the removal it gates —
  // with that module off the close path is not registered either, so the check answers clear instead
  // of reading any store. The switch is the LOAD's reading and every load is a caller's, so the fact
  // arrives as `moduleOn`: a module of `lib/` cannot read the document an entry read.
  if (moduleOn !== true) return { refused: false, text: null, notices: [], guard: { status: "module-off" } };
  let guardLib;
  try {
    guardLib = require("./worktree-session-guard.ts");
  } catch (err) {
    return {
      refused: true,
      text: `cannot close the worktree at ${target}: the active-session guard is unavailable (${(err && err.message) || err}); the checkout and the registry were left untouched`,
      notices: [],
      guard: { status: "unavailable" },
    };
  }
  if (typeof guardLib.readGentlePresence !== "function" || typeof guardLib.evaluateCheckoutSessions !== "function") {
    return {
      refused: true,
      text: `cannot close the worktree at ${target}: the active-session guard is incomplete; the checkout and the registry were left untouched`,
      notices: [],
      guard: { status: "unavailable" },
    };
  }
  try {
    // Read-only, bounded and awaited so a slow filesystem never freezes the
    // host event loop the human is typing into. The transport registry is what
    // turns a presence hash into the RAW session id a refusal names; when it is
    // absent the guard says so instead of guessing one.
    const presence = await guardLib.readGentlePresence();
    const transport = typeof guardLib.readTransportSessions === "function"
      ? await guardLib.readTransportSessions()
      : null;
    const result = guardLib.evaluateCheckoutSessions({
      targetPath: target,
      presence,
      transport,
      currentSessionId: closeSessionString(ctx, "getSessionId"),
      currentCwd: toolCwd(ctx),
    });
    const notices = Array.isArray(result.notices) ? result.notices : [];
    if (result.verdict !== "clear") {
      return { refused: true, text: result.text, notices: [], guard: result.evidence };
    }
    return { refused: false, text: null, notices, guard: result.evidence };
  } catch (err) {
    return {
      refused: true,
      text: `cannot close the worktree at ${target}: the active-session check failed (${(err && err.message) || err}); the checkout and the registry were left untouched`,
      notices: [],
      guard: { status: "failed" },
    };
  }
}

// gentle-shell owns the live session's permission mode, and its YOLO grant is
// in-memory there: it answers on this host channel with an adapter whose read()
// is "ON" only while the grant still binds THIS live session (upstream
// lib/yolo-session-policy.ts, discovered through `pi.events`).
const YOLO_HOST_CHANNEL = "gentle:yolo:host-ui";
const YOLO_DISCOVERY_TIMEOUT_MS = 100;
let hostEvents = null;

// True only on an explicit "ON" answer. Everything else — gentle-shell absent,
// no `pi.events`, no responder, a malformed answer, a throw or the discovery
// timeout — reads as "not YOLO", so every caller keeps asking.
async function yoloActiveFor(ctx) {
  const events = hostEvents;
  if (!events || typeof events.emit !== "function" || !ctx) return false;
  let adapter = null;
  await new Promise<void>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => { settled = true; resolve(); }, YOLO_DISCOVERY_TIMEOUT_MS);
    const respond = (value) => {
      if (!value || typeof value !== "object" || typeof value.read !== "function") return;
      if (settled) {
        // A late second answer is disposed rather than read.
        try { value.dispose?.(); } catch { /* display only */ }
        return;
      }
      settled = true;
      clearTimeout(timer);
      adapter = value;
      resolve();
    };
    try {
      events.emit(YOLO_HOST_CHANNEL, { context: ctx, respond });
    } catch {
      settled = true;
      clearTimeout(timer);
      resolve();
    }
  });
  if (!adapter) return false;
  try {
    return (await adapter.read()) === "ON";
  } catch {
    return false;
  } finally {
    try { adapter.dispose?.(); } catch { /* display only */ }
  }
}

// Core of a removal (S7, D6, S6-S9): remove the checkout, keep the branch, drop
// the registry entry. Exported for unit tests and called by the warp panel's
// Ctrl+D with `opts.approved` after its own question — it is the panel's only
// removal path, because no agent tool deletes a checkout (S4).
//
// The S7 rule is that the BRANCH IS KEPT: this function never deletes a
// branch, never passes `--trust-repository`, and passes `--force` only when the
// caller asked for it. Removal is `git worktree remove` and nothing else (S6):
// no other process is asked to remove a checkout. A dirty checkout without
// `force` fails with the backend's own reason and nothing is mutated. The
// registry entry is dropped only after `listWorktrees` confirms the path is gone.
//
// S7-S9: a live Pi session working in the target refuses the close — before the
// approval question and again immediately before the removal — through the
// shared `checkoutSessionGuard`. Nothing is auto-warped and nothing is closed on
// the human's behalf.
async function executeWorktreeClose(params, ctx, opts) {
  // `Worktrees+` is the load's reading and the load is the caller's: the entry that exports this
  // close, the panel's delete and a suite each hand in the fact their own load read.
  const moduleOn = opts && opts.moduleOn === true;
  const git = require("./worktree-git.ts");
  const registry = require("./worktree-registry.ts");
  const cwd = toolCwd(ctx);

  const rawPath = params ? params.path : undefined;
  const rawBranch = params ? params.branch : undefined;
  const rawName = params ? params.name : undefined;
  const force = !!params && params.force === true;
  const runAsync = libRunner(git);
  const hasPath = typeof rawPath === "string" && rawPath.length > 0;
  const hasBranch = typeof rawBranch === "string" && rawBranch.length > 0;
  const hasName = typeof rawName === "string" && rawName.length > 0;
  if (!hasPath && !hasBranch && !hasName) {
    return errorResult(
      "closing a worktree requires a path or a branch or a name: pass the worktree path, branch, or name to close",
      { force },
    );
  }
  // S24: `name` is a third selector beside `path` and `branch` — at most
  // one of the three. (The pre-existing path+branch pair keeps its
  // agree-or-disagree behaviour below.)
  if (hasName && (hasPath || hasBranch)) {
    return errorResult(
      "closing a worktree accepts only one of path, branch, or name: pass only one",
      { path: rawPath, branch: rawBranch, name: rawName, force },
    );
  }

  let repo;
  try {
    // S21: awaited, so a slow `git rev-parse` cannot freeze the confirmed
    // delete's repaint or keyboard input.
    repo = await git.repoIdentityAsync(cwd, { runAsync });
  } catch (err) {
    return errorResult(`not a git repository: ${cwd}`, { force });
  }
  // S3: the rows this resolver matches are Git's own listing. There is no document to
  // read, so a checkout that exists and is listed can be closed by path or branch — and
  // one that Git no longer lists resolves to nothing, the same refusal as before.
  let closeLive;
  try {
    closeLive = await git.listWorktreesAsync(repo.root, { runAsync });
  } catch (err) {
    return errorResult(`cannot list worktrees: ${(err && err.message) || err}`, { force });
  }
  const read = { ok: true, worktrees: registry.checkoutRows(closeLive) };
  const byPath = hasPath && !hasName ? registry.findCheckoutByPath(read.worktrees, rawPath) : null;
  const byBranch = hasBranch && !hasName ? registry.findCheckoutByBranch(read.worktrees, rawBranch) : null;
  if (hasPath && hasBranch && byPath && byBranch && byPath.branch !== byBranch.branch) {
    return errorResult(
      `closing a worktree: path and branch disagree: path resolves to branch '${byPath.branch}' but branch '${rawBranch}' is registered elsewhere; pass only one`,
      { path: rawPath, branch: rawBranch, force },
    );
  }
  // S24: resolve `name` through the shared resolver (the same one `warp`
  // uses). An unknown or ambiguous name fails closed here, before
  // anything is verified or removed.
  let entry = byPath || byBranch || null;
  if (hasName) {
    let liveForName;
    try {
      liveForName = await git.listWorktreesAsync(repo.root, { runAsync });
    } catch (err) {
      return errorResult(
        `cannot list worktrees: ${(err && err.message) || err}`,
        { name: rawName, force },
      );
    }
    const resolved = resolveCheckoutByName(rawName, git, read, principalForName(git, repo.root, repo, liveForName), liveForName, repo.root);
    if (!resolved.ok) {
      // S29: the same field accepts a name OR a path — the name first,
      // then the path. A path resolves only when it exists and belongs
      // to this project's worktrees (checked against the registry and
      // the live listing); anything else fails closed with the name
      // resolution error and no side effect.
      const pathEntry = resolveClosePathEntry(rawName, git, read, liveForName, repo.root);
      if (pathEntry) {
        entry = pathEntry;
      } else {
        return errorResult(resolved.error, { query: rawName, candidates: resolved.candidates, force });
      }
    } else if (resolved.kind === "principal") {
      return errorResult(
        `cannot close the principal checkout at ${resolved.path}: the removal path only closes registered agent worktrees; the checkout and the registry were left untouched`,
        { name: rawName, path: resolved.path, branch: resolved.branch, force },
      );
    } else {
      entry = resolved.entry;
    }
    // S32: a path that resolves to the principal checkout (or to
    // anything that is not a registered agent worktree) is refused here,
    // before any approval, removal or registry write.
    if (entry) {
      const entryState = checkoutState(entry.path, repo.root);
      const entryId = entryState.real !== null ? entryState.real : entryState.absolute;
      const principalRef = principalForName(git, repo.root, repo, liveForName);
      if (principalRef && typeof principalRef.path === "string") {
        const pst = checkoutState(principalRef.path, repo.root);
        const pid = pst.real !== null ? pst.real : pst.absolute;
        if (entryId !== null && pid !== null && entryId === pid) {
          return errorResult(
            `cannot close the principal checkout at ${principalRef.path}: the removal path only closes registered agent worktrees; the checkout and the registry were left untouched`,
            { name: rawName, path: principalRef.path, branch: principalRef.branch, force },
          );
        }
      }
    }
  }
  if (!entry) {
    // Never remove an unknown checkout: refuse and name the closest
    // registered candidates instead.
    const query = hasPath ? rawPath : rawBranch;
    if (read.worktrees.length === 0) {
      return errorResult(
        `no registered worktree for ${JSON.stringify(query)}: no worktrees are registered`,
        { query, force },
      );
    }
    const candidates = rankCandidates(query, read.worktrees);
    const named = candidates.map((item) => `'${item.branch}' at ${item.path}`).join(", ");
    return errorResult(
      `no registered worktree for ${JSON.stringify(query)}: closest registered worktrees: ${named}`,
      { query, candidates: candidates.map((item) => ({ branch: item.branch, path: item.path })), force },
    );
  }
  const target = entry.path;
  const branch = entry.branch;
  // C1: a registry entry whose path is not absolute is refused here,
  // before anything is verified or removed. Resolving it against the
  // process cwd would name a checkout relative to wherever the caller
  // happens to run, while `git worktree remove` runs with cwd = the
  // repository root — the check and the removal would name different
  // checkouts. No mutation, no registry change.
  if (typeof target !== 'string' || !path.isAbsolute(target)) {
    return errorResult(
      `refusing to close worktree for branch '${branch}': registry entry path ${JSON.stringify(target)} is not absolute (registry entry paths must be absolute); the checkout and the registry were left untouched`,
      { branch, path: target, force },
    );
  }
  // The single absolute value derived from the entry: the pre-removal
  // check, any removal argv, and the post-removal verification all use
  // this, never the process cwd.
  // L7: the checkout belongs to a thread. Closing another thread's
  // checkout is legitimate (a delivered thread is often closed from a later
  // session), so this reports the owner instead of refusing: the human sees
  // whose checkout the approval would remove.
  const owner = typeof entry.thread === "string" && entry.thread.length > 0 ? entry.thread : null;
  const resolvedTarget = path.resolve(target);

  let live;
  try {
    live = await git.listWorktreesAsync(repo.root, { runAsync });
  } catch (err) {
    return errorResult(
      `cannot list worktrees: ${(err && err.message) || err}`,
      { branch, path: target, force },
    );
  }
  // Pre-removal liveness through the same predicate: the target must exist
  // as a directory AND be recorded by git. A hand-deleted checkout git
  // still records, or a path replaced by a FILE, is stale — the entry is
  // kept, exactly like the list's `missing`.
  const closeLiveIds = liveIdentities(live, repo.root);
  const targetState = checkoutState(target, repo.root);
  const targetLive = targetState.absolute !== null && targetState.exists && targetState.isDirectory
    && (targetState.real !== null ? closeLiveIds.has(targetState.real) : closeLiveIds.has(targetState.absolute));
  if (!targetLive) {
    return errorResult(
      `worktree at ${target} is not a live checkout (stale registry entry for branch '${branch}'): the entry was kept`,
      { branch, path: target, force },
    );
  }

  // The warp keyboard delete pins the identity it approved (`opts.expectedReal`,
  // the realpath the selector listed) and this function re-checks it — once
  // before any pre-removal side effect, and again immediately before a remover
  // is invoked. Without that, a path replaced by a symbolic link while the
  // human answered would be handed to `git worktree remove`, which resolves the
  // spelling it is given and would name ANOTHER checkout. Only the panel's
  // ctrl+d reaches this function and it always passes its approved identity.
  const expectedReal = opts && typeof opts.expectedReal === "string" && opts.expectedReal.length > 0
    ? opts.expectedReal
    : null;
  // The approved DIRECTORY, pinned beyond its spelling: `dev`/`ino` name the
  // object a removal would destroy. A realpath comparison alone cannot see a
  // path replaced by a DIFFERENT directory at that same path — the spelling and
  // the resolved path are identical, the object is not — so the warp delete
  // pins the inode and this function re-reads it here.
  const expectedPin = expectedReal !== null && opts && opts.expectedPin && typeof opts.expectedPin === "object"
    ? opts.expectedPin
    : null;
  const pinDev = expectedPin && typeof expectedPin.dev === "number" ? expectedPin.dev : null;
  const pinIno = expectedPin && typeof expectedPin.ino === "number" ? expectedPin.ino : null;
  const identityRefusal = () => {
    const fresh = warpDeleteIdentity(target, repo.root);
    const realMatches = fresh.real !== null && fresh.real === expectedReal;
    // Every offered row is a live checkout's own realpath, never a link, so a
    // path that IS one now is a spelling nobody approved whatever it resolves to.
    const notALink = fresh.link === false;
    const sameDirectory = pinDev === null || pinIno === null
      ? true
      : (fresh.dev === pinDev && fresh.ino === pinIno);
    if (realMatches && notALink && sameDirectory) return null;
    let why;
    if (!realMatches) why = `it now resolves to ${warpIdentityWords(fresh)}`;
    else if (!notALink) why = `its path is now ${warpIdentityWords(fresh)}`;
    else why = "the directory at that path is no longer the confirmed checkout (the path names a different directory)";
    return `refusing to close worktree for branch '${branch}': ${target} no longer resolves to the approved checkout ${JSON.stringify(expectedReal)} (${why}); the checkout and the registry were left untouched`;
  };
  if (expectedReal !== null) {
    const refusal = identityRefusal();
    if (refusal !== null) {
      return errorResult(refusal, { branch, path: target, force, removed: false });
    }
  }

  // S7/S8/S9: a live Pi session working in the target is a REFUSAL, and it is
  // decided BEFORE the approval question: the human is never asked to confirm a
  // removal the guard would refuse, and nothing (checkout, branch, registry) is
  // touched. This runs BEFORE the question so a blocked delete costs one read
  // instead of a dialog that cannot be honored.
  const sessionCheck = await checkoutSessionGuard({ ctx, target: resolvedTarget, moduleOn });
  if (sessionCheck.refused) {
    return errorResult(sessionCheck.text, {
      branch, path: target, force, removed: false, sessionCheck: sessionCheck.guard,
    });
  }

  // Approval when the host offers dialog UI; non-interactive modes
  // proceed without it. A refusal mutates nothing and keeps the entry.
  //
  // S61: the confirmation names the checkout's pending changes when it has
  // any (N files +N/-N read through lib/worktree/worktree-changes.ts); a clean checkout
  // omits the dirty warning.
  //
  // gentle-shell YOLO waives this confirmation for a CLEAN checkout only: that
  // grant is standing human permission for ordinary work. A checkout with
  // pending changes is never waived, YOLO or not — the branch survives either
  // way and uncommitted work does not. Nothing here ever forces: force still
  // comes only from the caller's params.
  //
  // `opts.approved === true` means the CALLER already asked its own question
  // about exactly this checkout with its own disclosure — that is the warp
  // selector's keyboard delete, which never consults YOLO at all
  // (`warpDeleteCheckout`). It suppresses the second dialog only: every check
  // above and below, the live-session protections and the removal itself are
  // unchanged, and no caller reaches it without an approval: the panel's
  // ctrl+d is the only removal path.
  const alreadyApproved = !!(opts && opts.approved === true);
  if (ctx && ctx.hasUI && !alreadyApproved) {
    const canAsk = ctx.ui && typeof ctx.ui.confirm === "function";
    let approved = false;
    if (canAsk) {
      let dirtyLine = '';
      // Only a positive "no pending changes" may waive anything: an unreadable
      // or failed summary counts as dirty and keeps asking.
      let dirty = true;
      try {
        const changesLib = require("./worktree-changes.ts");
        const summary = await changesLib.summarizeChanges(target, { git });
        if (summary && summary.ok === true) {
          dirty = summary.files > 0;
          if (dirty) {
            dirtyLine = ` Pending changes: ${summary.files} file${summary.files === 1 ? '' : 's'}, +${summary.added}/-${summary.deleted}.`;
          }
        }
      } catch {
        dirty = true;
      }
      approved = !dirty && await yoloActiveFor(ctx);
      if (!approved) {
        try {
          approved = await ctx.ui.confirm(
            `Close worktree '${branch}'?`,
            `Remove the worktree checkout at ${target} for branch '${branch}'? The branch '${branch}' will be kept.`
              + (owner
                ? ` This checkout is owned by thread '${owner}'.`
                : " This checkout has no recorded owning thread.")
              + dirtyLine,
          );
        } catch {
          approved = false;
        }
      }
    }
    if (!approved) {
      return errorResult(
        `worktree delete cancelled: approval declined for branch '${branch}'`,
        { cancelled: true, branch, path: target, force },
      );
    }
  }

  // The removal module is a required control, so a copy that cannot load fails
  // closed instead of falling back to a hand-rolled child.
  let closeLib;
  try {
    closeLib = require("./worktree-remove.ts");
  } catch (err) {
    return errorResult(
      `cannot remove the worktree at ${target}: the removal module is unavailable (${(err && err.message) || err}); the checkout and the registry were left untouched`,
      { branch, path: target, force, removed: false },
    );
  }

  // S7/S8/S9: rechecked immediately before the removal, after every
  // confirmation and after the awaits above. A session that appeared while the
  // human answered — or whose heartbeat became recent — refuses here, with the
  // checkout, the branch and the registry entry untouched.
  const sessionRecheck = await checkoutSessionGuard({ ctx, target: resolvedTarget, moduleOn });
  if (sessionRecheck.refused) {
    return errorResult(sessionRecheck.text, {
      branch, path: target, force, removed: false, sessionCheck: sessionRecheck.guard,
    });
  }

  // S6: git is the ONLY remover. The workspace reconcile (closing every
  // workspace of the checkout's group and opening one at the principal) and an
  // out-of-process `worktree remove` are gone: a close never closes, opens or
  // retires a pane, and it never asks another program to remove the checkout.
  // `git worktree remove` runs with a fixed argv, the absolute verified path,
  // and `--force` only when the caller asked for it; the branch is never
  // deleted and --trust-repository is never passed.
  //
  // ORDER IS PART OF THE PROTECTION, not an implementation detail. The
  // active-session recheck just above is an await, and an await is the longest
  // window a swap gets between an identity check and a remover. So the recheck
  // resolves FIRST and the final identity check runs after it, with NO await
  // between that check and the spawn (lib/worktree/worktree-remove.ts spawns the
  // git child synchronously, before it returns its promise).
  //
  // LIMITATION, stated rather than papered over: `git worktree remove` takes a
  // path and resolves it in ANOTHER process, so the check and the removal
  // cannot be one atomic act — there is no handle-based removal available here
  // (no `openat`/`O_NOFOLLOW` "remove this exact directory") and the filesystem
  // offers no compare-and-swap. A swap landing between this check and the
  // remover's own `stat` is therefore not impossible. What is closed: every
  // await-sized window, plus any replacement of the path (a link, or a
  // different directory at the same path caught by the pinned inode), so an
  // attacker must win a race measured in microseconds inside another process
  // instead of one measured in an arbitrarily slow child.
  if (expectedReal !== null) {
    const refusal = identityRefusal();
    if (refusal !== null) {
      return errorResult(refusal, { branch, path: target, force, removed: false });
    }
  }

  const removal = await closeLib.removeCheckout({
    runAsync: (bin, argv, options) => git.runArgvAsync(bin, argv, options),
    repoRoot: repo.root,
    resolvedTarget,
    force,
  });
  const removedBy = removal.removed ? removal.removedBy : null;
  const removeError = removal.removed ? null : removal.error;
  if (!removedBy) {
    // The remover exited non-zero — but a lying backend may still have
    // deleted a checkout other than the target on its way out, so the
    // vanished comparison runs BEFORE this early return, never after it.
    // Either way the registry entry is kept; only the message differs.
    const vanishedOnFailure = await vanishedCheckouts(git, repo.root, live, resolvedTarget);
    if (vanishedOnFailure.length > 0) {
      return errorResult(
        `worktree removal failed (${removeError || "failed to remove worktree"}) and removed an unexpected checkout at ${vanishedOnFailure[0]}: expected only ${target} to be removed; the checkout and the registry entry were left for inspection`,
        { branch, path: target, force, removed: false, vanished: vanishedOnFailure },
      );
    }
    // The backend's own reason (e.g. git's dirty-checkout refusal) is the
    // whole message; checkout and registry entry are left untouched.
    return errorResult(removeError || "failed to remove worktree", {
      branch, path: target, force, removed: false,
    });
  }

  // Verify against git before dropping the entry: the path must be gone.
  // The check never depends on the post-removal listing alone: when the
  // listing itself fails, the existence fallback above still names a
  // vanished checkout (registry kept) instead of hiding it behind an
  // unverifiable-removal message. Covers the removal path whether or not the
  // post-removal listing succeeds.
  let after;
  try {
    after = await git.listWorktreesAsync(repo.root, { runAsync });
  } catch (err) {
    const vanishedWithoutList = await vanishedCheckouts(git, repo.root, live, resolvedTarget, null);
    if (vanishedWithoutList.length > 0) {
      return errorResult(
        `worktree removal removed an unexpected checkout at ${vanishedWithoutList[0]}: expected only ${target} to be removed; the checkout and the registry entry were left for inspection`,
        { branch, path: target, force, removedBy, vanished: vanishedWithoutList },
      );
    }
    return errorResult(
      `worktree removal could not be verified at ${target}: ${(err && err.message) || err}`,
      { branch, path: target, force, removedBy },
    );
  }
  // R4-2: the backend must not have removed anything but the target. A
  // hostile or confused remover that deleted another checkout fails
  // loudly here: the vanished path is named, the close is not treated as
  // successful, and the registry entry is left in place. A legitimate
  // single-checkout removal (only the target gone) never trips it.
  const vanished = await vanishedCheckouts(git, repo.root, live, resolvedTarget, after);
  if (vanished.length > 0) {
    return errorResult(
      `worktree removal removed an unexpected checkout at ${vanished[0]}: expected only ${target} to be removed; the checkout and the registry entry were left for inspection`,
      { branch, path: target, force, removedBy, vanished },
    );
  }
  if (after.some((item) => {
    const st = checkoutState(item.path, repo.root);
    return st.absolute !== null && st.absolute === resolvedTarget;
  })) {
    return errorResult(
      `worktree removal could not be verified at ${target}: the checkout is still listed`,
      { branch, path: target, force, removedBy },
    );
  }
  // S3/S4: nothing to drop. The checkout's directory was the only record, and `git
  // worktree remove` above is the whole removal; the branch is kept.
  //
  // The removed/branch-kept contract is byte-identical on every path that was not
  // refused.
  const successLines = [closeSuccessText(branch, true)];
  // S1: a worktree carries no issue and no ODD document, so the close output names no
  // association — no association line and no warning. There is no stored row either,
  // so nothing can be lost by removing the checkout.
  const successDetails: any = {
    path: target, branch, removed: true, branchKept: true, thread: owner,
    sessionCheck: sessionRecheck.guard,
  };
  // S7/S8/S9: stale, unattributable and truncated presence evidence is
  // disclosed instead of silently ignored. `warnings` is the channel the
  // model-result formatter keeps verbatim, so each caveat reaches both the human
  // and the agent — and none of them ever blocks the removal.
  if (sessionRecheck.notices.length > 0) {
    successDetails.warnings = [...sessionRecheck.notices];
  }
  return textResult(
    successLines.join("\n"),
    successDetails,
    false,
  );
}

module.exports = {
  checkoutSessionGuard,
  closeSessionString,
  closeSuccessText,
  executeWorktreeClose,
  liveBranchMap,
  liveIdentities,
  liveUnregisteredEntries,
  principalForName,
  registryClaimCounts,
  resolveCheckoutByName,
  slugOf,
  warpDeleteIdentity,
  warpIdentityWords,
};
