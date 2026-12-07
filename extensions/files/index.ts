// @ts-nocheck
// extensions/files/index.ts — the file picker as its own Pi extension.
//
// S4 (T10): `extensions/` holds several extensions grouped by what they do, and Pi loads each one
// as an INDEPENDENT extension (its own jiti load with `moduleCache: false`, its own factory call),
// so no two entries share in-memory module state. This file therefore carries exactly its own
// slice: the `/files` command and the `alt+p` key that runs it. What it cannot own — the two test
// seams a suite replaces, and the helpers the tasks board, the `Card file` design, the file card and
// the ODD rail read from it — lives in `lib/extension-support/files-seams.ts`, behind one process
// slot, because those readers are OTHER entries and a module variable here would not be theirs.
//
// Plain JavaScript under a `.ts` name (`// @ts-nocheck`), like every entry, because
// `tests/fixtures/load-extension.js` copies an entry to a scratch `.mjs` and imports it under plain
// node. Everything below the header is moved byte-for-byte from the monolith.
import { issuesSidebarShellApi } from "../../lib/extension-support/shell-api.ts";
import { isLiveGitRecord, notGitRepositoryLine } from "../../lib/extension-support/checkouts.ts";
import { openExternalSuspended } from "../../lib/extension-support/host-terminal.ts";
import { filesAgentSeam, filesCloseOverlay, filesRepaint, filesSessionWorktreeRoots as sessionWorktreeRootsOf, filesSettle, filesTerminalRows, filesTuiHelpers } from "../../lib/extension-support/files-seams.ts";
import { toolCwd } from "../../lib/extension-support/context.ts";
import { libRequire, libRunner } from "../../lib/extension-support/lib-seam.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes
// it at module load (first publish wins; every later copy hands back the same object). This entry
// sorts BEFORE the monolith, so nothing has published it yet on a fresh load: without this the gate
// would answer "absent" and the picker would silently not register. It publishes the object and does
// nothing else — the shell surfaces are still armed by the monolith's own factory.
import "../../lib/shell-api/api.ts";
import * as fs from "node:fs";
import * as path from "node:path";

// `/files` (T7: S9, S14, S17): the file picker over one checkout of this clone.
//
// The command JOINS the modules that already own each half and decides nothing
// they own: `lib/files-index.js` lists Git's files with their change state and
// reads one bounded preview, `lib/files-orders.js` builds the three orders,
// `lib/files-preview.js` paints the preview pane's cells, `lib/files-insert.js`
// formats the text Enter pastes, `lib/files-scope-detail.js` reads the scope's
// Git facts, and `lib/files-scope-view.js` / `lib/files-picker-view.js` paint the
// two overlays. This front resolves the scopes from the package's own worktree
// seam and ownership rule, mounts the two overlays, pastes the insertion and
// hands the terminal to the editor.
//
// Read-only (S16): every child is the package's async runner behind one adapter,
// so nothing is spawned synchronously and nothing blocks the host event loop. The
// panel writes nothing; the only child it starts is the editor `ctrl+e` asks for.
// ---------------------------------------------------------------------------

// T7 honesty: there is no picker without an overlay, and this package offers no
// second surface in its place, so the one line says exactly that.
const FILES_NO_UI_LINE = 'files: the file picker needs an interactive session with overlay support';

// S9: two overlay shapes. The scope step is the small single-choice card; the
// picker takes the whole terminal's height budget (Pi truncates an overlay's rows
// from the bottom, so a smaller percentage would drop the footer line) and the
// width S15 needs for two panes.
const FILES_SCOPE_OVERLAY = Object.freeze({
  overlay: true,
  overlayOptions: Object.freeze({ anchor: 'center', width: '70%', minWidth: 60, maxHeight: '85%' }),
});
const FILES_PICKER_OVERLAY = Object.freeze({
  overlay: true,
  overlayOptions: Object.freeze({ anchor: 'center', width: '85%', minWidth: 76, maxHeight: '100%' }),
});

// The one runner shape the files modules take: `run(args, { cwd, timeoutMs })`
// over ONE fixed argv array and the package's bounded async runner, so no caller
// builds a shell string and no read blocks the host event loop (invariant 9).
function filesRunner(git) {
  return (args, options) => {
    const opts = options !== null && typeof options === 'object' ? options : {};
    const call = { cwd: typeof opts.cwd === 'string' ? opts.cwd : undefined };
    const timeoutMs = Number(opts.timeoutMs);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) call.timeoutMs = timeoutMs;
    return git.runArgvAsync('git', args, call);
  };
}

/**
 * S9/S35: the checkouts Git reports for this clone — the principal checkout and
 * the whole live listing behind it. Which of them the step offers by DEFAULT is
 * the session's own business, not this package's (`filesSessionScopes`): a
 * worktree this package created for some ODD is not necessarily one this session
 * works in, and that difference is exactly what `a` is for. `repo.root` is the
 * session's own checkout, whichever worktree it is. The reads are the awaited
 * ones, so opening the picker never freezes the session.
 */
async function filesCheckouts(cwd) {
  const git = libRequire('worktree-git.js');
  const runAsync = libRunner(git);
  const repo = await git.repoIdentityAsync(cwd, { runAsync });
  let entries = [];
  try {
    entries = await git.listWorktreesAsync(repo.root, { runAsync });
  } catch {
    entries = [];
  }
  const main = entries[0];
  let mainRoot = main && typeof main.path === 'string' && main.path.length > 0 ? main.path : repo.root;
  try {
    mainRoot = fs.realpathSync(mainRoot);
  } catch {
    // Git's own spelling is all it answered.
  }
  // S2: the branch a worktree's badges are measured against is the branch the
  // PRINCIPAL checkout has, whatever it is called — a repository on `master`
  // must not end up comparing against a `main` that does not exist.
  const mainBranch = main && typeof main.branch === 'string' && main.branch.length > 0 ? main.branch : null;
  return { repo, mainRoot, mainBranch, entries };
}

// S9: the ODD directory IS a checkout's identity in this package (invariant 12),
// so a worktree row reads `<odd> · <branch>`; a detached checkout names no branch
// and keeps just its directory.
function filesWorktreeLabel(root, branch) {
  const name = path.basename(root);
  return typeof branch === 'string' && branch.length > 0 ? `${name} · ${branch}` : name;
}

/** The canonical spelling of a path, or the one Git answered when it cannot be resolved. */
function filesCanonicalPath(value) {
  try {
    return fs.realpathSync(value);
  } catch {
    return value;
  }
}

/**
 * S20/S35: every worktree of the clone, minus its principal checkout — the list
 * `a` toggles to, and the ONLY row source that asks "which worktrees does Git
 * know", never "which did this session register". Discovered the way
 * `worktree_list` discovers them (Git's own `git worktree list --porcelain`
 * listing) and kept by the SAME liveness rule the default list uses, so a record
 * whose directory is gone is never offered. The root keeps Git's spelling, which
 * is the spelling the default rows carry, so a
 * scope both lists hold is the same scope to the view's cursor.
 */
function filesAllWorktrees(checkouts) {
  const seen = new Set([filesCanonicalPath(checkouts.mainRoot)]);
  const others = [];
  for (const entry of checkouts.entries) {
    if (!isLiveGitRecord(entry, checkouts.repo.root)) continue;
    const canonical = filesCanonicalPath(entry.path);
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    others.push({
      root: entry.path,
      kind: 'worktree',
      label: filesWorktreeLabel(entry.path, entry.branch),
      base: checkouts.mainBranch,
    });
  }
  return others;
}

/**
 * S9: the two numbers a scope row and its detail line show. The uncommitted set
 * is the picker's own listing (`state !== "clean"`) and its newest mtime is "the
 * age of the last modification"; the line above the footer is
 * `lib/files-scope-detail.js`, measured against the SAME ref the scope's badges
 * came from (`filesComparison`): the principal checkout's own branch for every
 * worktree, and the remote branch the principal checkout tracks for the `main`
 * row. A read that failed leaves its fields absent, so the step paints less
 * instead of claiming a zero nobody measured.
 */
/**
 * S1/S2/S9: the ONE ref a worktree's committed work is measured against — the
 * branch the PRINCIPAL checkout has, whatever it is called (`master` in a
 * `master` repository), so a worktree is never diffed against a `main` that is
 * not the comparison. Both the badges and the scope's `↑`/`↓` line read this
 * value, so the count the step paints and the marks the picker paints can never
 * name two branches. `undefined` means "this scope reads no commits": the
 * principal checkout's badges are its own uncommitted work.
 */
function filesComparison(detailLib, scope) {
  if (!scope || scope.kind !== 'worktree') return undefined;
  // The principal checkout's own branch when Git reported one, and the package's
  // conventional `main` when the principal checkout is detached.
  return typeof scope.base === 'string' && scope.base.length > 0 ? scope.base : detailLib.LOCAL_MAIN;
}

async function filesScopeFacts(index, detailLib, run, scope) {
  const facts = {};
  try {
    // ONE comparison for this scope, resolved once and handed to BOTH reads: the
    // badges below and the detail line after them describe the same branch.
    const comparison = filesComparison(detailLib, scope);
    const listing = await index.listRepositoryEntries({
      run,
      cwd: scope.root,
      comparison,
    });
    if (listing && listing.ok === true && Array.isArray(listing.entries)) {
      let changed = 0;
      let newest;
      for (const entry of listing.entries) {
        if (!entry || entry.state === 'clean') continue;
        changed += 1;
        const mtime = Number(entry.mtimeMs);
        if (Number.isFinite(mtime) && (newest === undefined || mtime > newest)) newest = mtime;
      }
      facts.changedFiles = changed;
      if (newest !== undefined) facts.lastModifiedMs = newest;
    }
    const loaded = await detailLib.loadScopeDetail({
      run,
      cwd: scope.root,
      // A worktree measures against the very ref its badges came from; the
      // principal checkout, whose badges are its uncommitted work, measures
      // against the remote branch it tracks (S9).
      comparison: comparison === undefined ? detailLib.REMOTE_MAIN : comparison,
    });
    // The view paints the count and the age out of `detail`, and orders the rows
    // by the scope's own `lastModifiedMs`, so both carry the same numbers.
    facts.detail = { ...(loaded !== null && typeof loaded === 'object' ? loaded : {}), ...facts };
  } catch {
    facts.detail = {};
  }
  return { ...scope, ...facts };
}

/**
 * S35: the DEFAULT rows of the scope step — `main`, the session's own checkout
 * (deduplicated when it IS `main`) and the worktrees this session registered,
 * each only while it is still live. A worktree this package created for another
 * ODD is NOT one of them: that is `a`'s list (`filesAllWorktrees`), and keeping the
 * two apart is the rule. Every root keeps the spelling Git's listing gave it when
 * Git lists it, which is the spelling the `a` list carries, so a scope both lists
 * hold is the same scope to the view's cursor.
 */
function filesSessionScopes(checkouts, cwd, registeredRoots) {
  const byCanonical = new Map();
  for (const entry of Array.isArray(checkouts.entries) ? checkouts.entries : []) {
    if (!entry || typeof entry.path !== 'string' || entry.path.length === 0) continue;
    const canonical = filesCanonicalPath(entry.path);
    if (!byCanonical.has(canonical)) byCanonical.set(canonical, entry);
  }
  const seen = new Set([filesCanonicalPath(checkouts.mainRoot)]);
  const sessionRoot = typeof checkouts.repo.root === 'string' && checkouts.repo.root.length > 0
    ? checkouts.repo.root
    : cwd;
  const scopes = [{ root: checkouts.mainRoot, kind: 'main', label: 'main' }];
  for (const root of [sessionRoot, ...(Array.isArray(registeredRoots) ? registeredRoots : [])]) {
    if (typeof root !== 'string' || root.length === 0) continue;
    const canonical = filesCanonicalPath(root);
    if (seen.has(canonical)) continue;
    const listed = byCanonical.get(canonical);
    const entry = listed === undefined ? { path: root } : listed;
    if (!isLiveGitRecord(entry, checkouts.repo.root)) continue;
    seen.add(canonical);
    scopes.push({
      root: entry.path,
      kind: 'worktree',
      label: filesWorktreeLabel(entry.path, entry.branch),
      base: checkouts.mainBranch,
    });
  }
  return scopes;
}

/**
 * S9/S20/S35, S1/S2 (files-open-latency): the two lists the scope step offers.
 * `registered` is the default — `main`, the session's own checkout and the
 * worktrees this session registered through `worktree_register`
 * (`filesSessionScopes`) — and it is read HERE, before the step opens, because the
 * step paints it on its first frame. `all` is every worktree of the clone Git's
 * listing reports, which is what `a` alone switches to, and it is handed over as a
 * LOADER, not a list: it costs two bounded Git reads per checkout (L2: 148 of the
 * panel's 164 ms), and the step asks for it the first time `a` is pressed.
 *
 * The loader reuses the `checkouts` document read above, so widening never runs
 * `filesCheckouts` again. What it remembers is a SUCCESSFUL answer, for this open
 * only: a failed read is not kept, so the next press reads again instead of
 * replaying one rejection for the rest of the open (S2).
 */
async function filesScopeLists(cwd, ctx) {
  const checkouts = await filesCheckouts(cwd);
  const index = libRequire('files-index.js');
  const detailLib = libRequire('files-scope-detail.js');
  const run = filesRunner(libRequire('worktree-git.js'));
  const read = (scope) => filesScopeFacts(index, detailLib, run, scope);
  // S35: the session's registered worktrees, through the shared reader and THIS entry's own lib seam
  // (the seam module takes the entry type from its caller: a lib read inside it would be a second
  // lib-seam instance, whose first read drops the modules this load already bound).
  const registeredRoots = sessionWorktreeRootsOf(ctx, libRequire('worktree-warp-sessions.js').SESSION_WORKTREE_CUSTOM_TYPE);
  const registered = await Promise.all(
    filesSessionScopes(checkouts, cwd, registeredRoots).map((scope) => read(scope)),
  );
  let all = null;
  const loadAll = async () => {
    if (all !== null) return all;
    const scopes = await Promise.all([
      read({ root: checkouts.mainRoot, kind: 'main', label: 'main' }),
      ...filesAllWorktrees(checkouts).map((scope) => read(scope)),
    ]);
    all = scopes;
    return scopes;
  };
  return { registered, all: loadAll };
}

/**
 * S7/S8: Enter's payload. The insertion form is `lib/files-insert.js`'s alone
 * (`@` plus the path from the session cwd for a file of this checkout, the real
 * absolute path for any other checkout), it goes into the editor through the
 * host's own paste seam, and NOTHING is sent: the message stays unsent.
 *
 * C-C/D3: the picker hands over ONE object — `{ paths, notes }`. A send that carries
 * no note at all keeps today's `@path @path` insertion exactly; one that carries a
 * fragment or a comment emits S7's ordered per-file listing instead, formatted by
 * `formatFileNotes`.
 */
function filesInsert(ctx, insertLib, scope, cwd, request, notify) {
  const payload = request !== null && typeof request === 'object' ? request : {};
  const paths = Array.isArray(payload.paths) ? payload.paths : [];
  const notes = Array.isArray(payload.notes) ? payload.notes : [];
  const scopeInfo = { root: scope.root, kind: scope.kind, cwd };
  const text = notes.length > 0
    ? insertLib.formatFileNotes(paths, notes, scopeInfo)
    : insertLib.formatFileInsertion(paths, scopeInfo);
  if (text.length === 0) return;
  try {
    if (ctx.ui && typeof ctx.ui.pasteToEditor === 'function') {
      ctx.ui.pasteToEditor(text);
      return;
    }
  } catch {
    // Fall through to the honest line: the text never reached the editor.
  }
  if (notify) notify(`files: the editor did not accept the insertion: ${text}`, 'warning');
}

/**
 * S14: the editor handoff. The picker repaints nothing on the way out (its own
 * `finish` guarantees that), and this stops the terminal BEFORE the editor takes
 * it — the same suspend/resume the odd viewer uses — so no frame is torn and the
 * one full repaint happens after the editor EXITS, which is the jolt the
 * reference complained about. The opener is the shared `lib/open-external.js`
 * one, so a missing $VISUAL/$EDITOR is its own sentence, reported here.
 */
async function filesOpenEditor(hostTui, absolutePath, notify) {
  let result;
  try {
    result = await openExternalSuspended(hostTui, absolutePath, libRequire('open-external.js'));
  } catch (err) {
    result = { ok: false, error: (err && err.message) || String(err) };
  }
  if (result && result.ok === true) return;
  if (notify) notify(`files: ${(result && result.error) || 'cannot open the editor'}`, 'warning');
}

/** The picker overlay (S1-S6, S14, S15) over one resolved scope. */
async function mountFilesPicker(ctx, input) {
  const index = libRequire('files-index.js');
  const insertLib = libRequire('files-insert.js');
  const pickerView = libRequire('files-picker-view.js');
  // The same module the scope step reads its comparison from, so the badges and
  // the `↑n main` line are measured against one branch (S1, S2).
  const scopeLib = libRequire('files-scope-detail.js');
  const run = filesRunner(libRequire('worktree-git.js'));
  const agent = await filesAgentSeam();
  const scope = input.scope;
  // S5: the ONE comparison this scope is measured against, read from the same
  // `detail.comparison` the footer's `↑n <branch>` names and the view gates the
  // band on: `filesComparison` for a worktree, and the remote branch the principal
  // checkout tracks (what `filesScopeFacts` reads its detail with) for the default
  // scope, whose badges are its own uncommitted work. The band and the badge line
  // therefore never name two different commits.
  const scopeComparison = scope && scope.detail && typeof scope.detail === 'object'
    ? scope.detail.comparison
    : undefined;
  // S27: the terminal is handed over the way the reference does it — the overlay
  // settles FIRST (`ctrl+e` only RECORDS the file here), so the forced close
  // repaint lands on a live terminal, and the editor starts afterwards, when
  // `ctx.ui.custom` has resolved. The view is disposed in the same `finally` that
  // follows the handoff, so no path leaves it alive.
  let hostTui = null;
  let view = null;
  let openPath = null;
  const disposeView = () => {
    const created = view;
    view = null;
    if (created === null || typeof created.dispose !== 'function') return;
    try {
      created.dispose();
    } catch {
      // A view that cannot clean up is not a failed command.
    }
  };
  try {
    await ctx.ui.custom(
      (tui, theme, _keybindings, done) => {
        hostTui = tui;
        const close = filesCloseOverlay(tui, done);
        view = pickerView.createFilesPickerView({
          theme,
          helpers: input.helpers,
          rowsAvailable: () => filesTerminalRows(tui),
          scope,
          cwd: input.cwd,
          // The listing and the preview are the T1 reader's own, read from the scope
          // root rather than the session cwd: the picker browses another checkout.
          loadEntries: () => index.listRepositoryEntries({
            run,
            cwd: scope.root,
            comparison: filesComparison(scopeLib, scope),
          }),
          loadPreview: (relative) => index.readFilePreview(scope.root, relative),
          // S5: one reader per open, so the merge base is resolved once (lazily, on
          // the first changed file) and every band is measured from that fixed point.
          loadAddedRanges: index.createAddedLineRanges({ run, cwd: scope.root, comparison: scopeComparison }),
          ...(agent.highlight === undefined ? {} : { highlight: agent.highlight }),
          ...(agent.languageForPath === undefined ? {} : { languageForPath: agent.languageForPath }),
          // C-C: the picker answers one `{ paths, notes }` object, never a bare path
          // list, so a send that holds a fragment or a comment becomes S7's listing.
          onInsert: (request) => filesInsert(ctx, insertLib, scope, input.cwd, request, input.notify),
          // S27: record only. Spawning here would stop the terminal before the
          // overlay settled, which is exactly the order the reference does not use.
          onOpen: (relative) => {
            openPath = relative;
          },
          onClose: () => close(null),
          requestRender: () => filesRepaint(tui),
        });
        return view;
      },
      FILES_PICKER_OVERLAY,
    );
    if (openPath !== null && hostTui !== null) {
      // The file's real absolute path, never the repository-relative one: the
      // editor is a plain child process and knows no checkout.
      await filesOpenEditor(hostTui, path.join(scope.root, openPath), input.notify);
    }
  } finally {
    // Insert, `esc` and the editor path all land here; the view never outlives it.
    disposeView();
  }
}

async function executeFiles(rawArgs, ctx) {
  const notify = ctx && ctx.ui && typeof ctx.ui.notify === 'function'
    ? (text, level) => {
      try {
        ctx.ui.notify(text, level);
      } catch {
        // A dead UI never fails the command.
      }
    }
    : null;
  const raw = String(rawArgs ?? '').trim();
  if (raw !== '') {
    if (notify) notify(`Unknown option "${raw}". Use /files with no argument.`, 'error');
    return;
  }
  // S17: without an overlay there is no picker to paint, and the one line says
  // so instead of opening a second surface or throwing into the host.
  if (!ctx || !ctx.ui || typeof ctx.ui.custom !== 'function') {
    if (notify) notify(FILES_NO_UI_LINE, 'info');
    return;
  }
  const cwd = toolCwd(ctx);
  let lists;
  try {
    lists = await filesScopeLists(cwd, ctx);
  } catch (err) {
    const message = (err && err.message) || String(err);
    if (notify) {
      notify(/not a git repository/i.test(message) ? notGitRepositoryLine(cwd) : `files: ${message}`, 'info');
    }
    return;
  }
  const helpers = await filesTuiHelpers();
  // S20: the checkout selector opens on EVERY invocation, the session's own
  // checkout included and even when nothing is registered — `a` widens it to
  // every worktree of the clone. Only the default rows are resolved above; the
  // wider list is the loader this step asks for when `a` is first pressed, so the
  // first frame never waits for it (S1/S2, files-open-latency).
  const scopeView = libRequire('files-scope-view.js');
  const picked = await ctx.ui.custom(
    (hostTui, theme, _keybindings, done) => scopeView.createFilesScopeView({
      scopes: lists.registered,
      loadAllScopes: lists.all,
      theme,
      helpers,
      rowsAvailable: () => filesTerminalRows(hostTui),
      // The step answers the ORIGINAL scope object, which is what the picker
      // then lists: nothing is re-resolved from a label or a path.
      onSelect: (chosen) => filesSettle(done, chosen),
      onClose: () => filesSettle(done, null),
      requestRender: () => filesRepaint(hostTui),
    }),
    FILES_SCOPE_OVERLAY,
  );
  // The `esc` path closes the step and opens nothing else.
  if (!picked) return;
  await mountFilesPicker(ctx, { scope: picked, cwd, helpers, notify });
}

// S36 (files-picker T15): the handler `/files` registered, kept so the bound
// shortcut runs the SAME path — a key and its command can never drift apart.
// `null` until the command is registered.
let filesCommandHandler = null;

// `/files` (files-picker T7): browse one checkout's files, insert the chosen
// paths into the editor, open one in $EDITOR. A handler that threw would break the
// host's command dispatch, so the one unexpected failure is reported as a line.
function registerFilesCommand(pi) {
  if (typeof pi?.registerCommand !== 'function') return;
  const handler = async (args, ctx) => {
    try {
      await executeFiles(args, ctx);
    } catch (err) {
      const notify = ctx && ctx.ui && typeof ctx.ui.notify === 'function' ? ctx.ui.notify : undefined;
      if (typeof notify !== 'function') return;
      const message = String((err && err.message) || err).split('\n')[0];
      try {
        notify(`files: the picker could not open: ${message}`, 'error');
      } catch {
        // A dead UI never turns a failed open into a throw.
      }
    }
  };
  pi.registerCommand('files', {
    description: "Browse one checkout's files with a live preview: enter inserts the paths, ctrl+e opens $EDITOR",
    handler,
  });
  filesCommandHandler = handler;
}

// ---------------------------------------------------------------------------
// S36 (files-picker T15): the file picker's ONE key, bound directly.
//
// The key is bound HERE, on the host's own seam and bound once at extension load:
// that is the whole registration this surface makes, and `/files` itself stays a
// command.
// ---------------------------------------------------------------------------

// The env name follows Gentle Shell's own convention (`GENTLE_PI_COMMANDS_KEY`,
// `GENTLE_PI_AGENTS_VIEW_KEY`); the default is a convenience, never a
// requirement: `/files` stays reachable as a command with no key at all.
const FILES_KEYMAP_ENV = "GENTLE_PI_FILES_KEY";
// S41 (round L12): `alt+p`, the human's own call. Pi reports `alt+f` as a conflict
// with `tui.editor.cursorWordRight` (its third default alias); `alt+p` is
// unclaimed on Linux and macOS, where `app.model.cycleBackward` is `shift+ctrl+p`,
// and is that action's key only on Windows and WSL.
const FILES_KEYMAP_DEFAULT = "alt+p";
const FILES_SHORTCUT_DESCRIPTION = "Open the file picker: enter inserts the paths, ctrl+e opens $EDITOR";

// S36: the environment's key when it holds a non-empty one, the default otherwise.
function filesShortcutKey() {
  const configured = process.env[FILES_KEYMAP_ENV];
  if (typeof configured === "string") {
    const trimmed = configured.trim();
    if (trimmed !== "") return trimmed;
  }
  return FILES_KEYMAP_DEFAULT;
}

// S36: bound ONCE, at extension load. A host with no `registerShortcut`, a host
// that throws from it and a host that took no `files` command are the same
// silence: no key, no message, nothing else touched.
function bindFilesShortcut(pi) {
  try {
    if (typeof pi?.registerShortcut !== "function") return;
    const handler = (...args) => {
      const run = filesCommandHandler;
      if (typeof run !== "function") return;
      // The host hands a shortcut the session context; the command's own handler
      // is the ONE implementation, invoked with no argument (exactly `/files`).
      const ctx = args.length > 0 ? args[args.length - 1] : undefined;
      try {
        void run("", ctx);
      } catch {
        // A key never breaks the host.
      }
    };
    pi.registerShortcut(filesShortcutKey(), { description: FILES_SHORTCUT_DESCRIPTION, handler });
  } catch {
    // The key is a convenience: a host that refuses it never breaks this extension.
  }
}

// The picker's whole registration: the command, then the key that runs it. The key is bound through
// `filesCommandHandler`, so it is bound after the command exists and after nothing else.
function registerFilesSurface(pi) {
  registerFilesCommand(pi);
  bindFilesShortcut(pi);
}

export default function (pi) {
  // Invariant 32 is unchanged by the move: no surface of this package registers without a compatible
  // published object, and `/files` is a surface. The object is published at module load above; a slot
  // another plugin filled with an incompatible object first ("first wins") is not one this package may
  // load on, so the command and its key stay out and the shell API records the notice.
  if (issuesSidebarShellApi() === null) return;
  registerFilesSurface(pi);
}
