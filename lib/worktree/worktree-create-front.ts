'use strict';
// The create front: every checkout this package creates, for both of its callers.
//
// The `worktree_create` tool and the `/warp` panel's create row are two callers of ONE create,
// never two creates: the plan, the refusals, the hook chain, the one-document write, the registry
// row, the setup runner and the session registration are the ported ones. Pi loads every extension
// with its own module instances, so a front that lives inside one entry cannot be called by the
// other; a lib module both reach with `require` is what keeps it one implementation.
//
// Nothing here reaches the entry-side seam: the lib neighbours are required relatively, exactly
// like the rest of `lib/worktree/`, and the two stateless helpers this module needs from
// `lib/extension-support/` are its own relative require too.
const fs = require('node:fs');
const { checkoutState } = require('../extension-support/checkouts.ts');
const { toolCwd } = require('../extension-support/context.ts');
const { libRunner } = require('../extension-support/lib-seam.ts');

// Thread identity source precedence (which source won is returned in
// `source` so callers and tests can tell):
//  1. GENTLE_WORKTREE_THREAD environment override (tests).
//  2. The Pi host session id via ctx.sessionManager.getSessionId() — the
//     documented accessor on the session manager. Never invented, never
//     guessed.
function resolveThread(ctx) {
  const override = process.env.GENTLE_WORKTREE_THREAD;
  if (typeof override === "string" && override.length > 0) {
    return { thread: override, source: "env:GENTLE_WORKTREE_THREAD" };
  }
  let id;
  try {
    id = ctx && ctx.sessionManager && typeof ctx.sessionManager.getSessionId === "function"
      ? ctx.sessionManager.getSessionId()
      : undefined;
  } catch {
    id = undefined;
  }
  if (typeof id === "string" && id.length > 0) {
    return { thread: id, source: "session:getSessionId" };
  }
  return { thread: undefined, source: "none" };
}

function textResult(text, details, isError) {
  const result: any = { content: [{ type: "text", text }], details };
  if (isError) result.isError = true;
  return result;
}

function errorResult(text, details) {
  return textResult(text, details || {}, true);
}

// S19 bounded agent text: short ordered lines in the warp moved/to
// spirit. Branch names, paths and session ids reach the transcript
// through these builders only, cleaned by the shared warpClean helper
// (defined below; hoisted) so the text and the card never drift into
// two notions of cleaning. Failure texts are untouched and stay
// byte-identical. `slugOf` mirrors lib/worktree/worktree-git.ts slugifyBranch —
// the flattened slug the listing prints and warp accepts — so the agent
// text and the card agree without a new import. (Named slugPart: slugOf
// already names the git-backed resolver further below.)
function slugPart(branch) {
  try {
    const slug = String(branch ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return slug === '' ? 'worktree' : slug;
  } catch {
    return 'worktree';
  }
}

// S6: a create result names the checkout and where it landed — never an
// issue or ODD association, which this tool no longer accepts, verifies or
// records. `alreadyExists` keeps the historical no-op wording: a thread that
// already owns the checkout gets that checkout back, stated as such.
function createSuccessText(branch, target, alreadyExists) {
  const name = warpClean(branch, 'worktree');
  const head = alreadyExists === true
    ? `created: ${slugPart(branch)} · ${name} · already exists`
    : `created: ${slugPart(branch)} · ${name}`;
  return [head, `path: ${warpClean(target, '(unknown path)')}`].join('\n');
}

// Warnings are already summarized prose, but a hook can hand over a child's
// stderr: the create text keeps the one-fact-per-line shape by folding every
// warning onto a single escape-free line, exactly like the card does.
function warningRow(warning) {
  const text = String(warning ?? '')
    .replace(/\x1b\[[0-9;]*m|\x1b\]8;;.*?\x07/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 0 ? `warning: ${text}` : null;
}



// S18/S19 warp text hygiene. Branch names and checkout paths reach the
// transcript through the two-line moved/to compact and the one-line
// transition notice, so control characters and ANSI escapes are stripped
// at this layer — the card renderer never sees a command notification.
function warpClean(value, fallback) {
  try {
    const line = String(value ?? '')
      .replace(/\x1b\[[0-9;]*m|\x1b\]8;;.*?\x07/g, '')
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
      .split('\n')[0].trim().replace(/\s+/g, ' ');
    return line.length > 0 ? line : fallback;
  } catch {
    return fallback;
  }
}

const CHANGES_FORMS = 'pass \"all\" to copy every pending change, \"none\" to create the worktree from the '
  + 'commit with nothing copied, or an explicit list of checkout-relative file paths';

// S2: the base of a NEW branch — LOCAL `main`, or nothing.
//
// The create used to seed a new branch from whatever `HEAD` the invoking
// checkout had checked out, so a session running inside a linked worktree put
// its own unmerged commits into a branch described as a fresh worktree. The
// base is now the commit `refs/heads/main` points at, read with one fixed argv
// on the async runner (never a shell string, never a blocking child).
//
// There is NO fallback: a repository without a local `main` (a plain
// `git init` lands on `master`, a project may use another trunk, a bare clone
// has no local branches) refuses the create before anything is written, and the
// refusal names the missing base. The resolved base rides back as
// `{source: 'main', ref: 'main', commit}` so the answer states what it used;
// null means "no local main" and every caller treats it as a refusal.
async function resolveCreateBase(runGit, repo) {
  try {
    const out = await runGit("git", ["rev-parse", "--verify", "--quiet", "refs/heads/main^{commit}"], { cwd: repo.root });
    if (out && out.status === 0) {
      const commit = String(out.stdout || "").trim();
      if (commit.length > 0) return { source: "main", ref: "main", commit };
    }
  } catch {
    // An unreadable ref means no base; the caller refuses in plain words.
  }
  return null;
}

// S1/S4: the `/warp` panel's create front.
//
// The panel is a SECOND caller of the same create, never a second create: the plan,
// the refusals, the hook chain, the one-document write, the registry row, the setup
// runner and the session registration are the ported ones below. The one thing the
// panel keeps of its own is the selection a human can make instead of the tool's
// boolean — a list of checkout-relative paths carried by the existing
// lib/worktree/worktree-changes.ts transfer once the checkout exists, reported on its own line.
//
// One owner per mode, so exactly one line reaches the human:
//   - "copy everything" becomes `copy_changes: true`, and the ported hook copies and
//     prints the ported `copy_changes:` line;
//   - a path list plans and executes with `copy_changes: false`, so the ported hook
//     never runs the copy (and never prints its line), and the panel's transfer prints
//     its own `copied:` / `copy_changes (paths):` line instead.
function panelChangesSelection(changesLib, raw) {
  // The panel's own selection is optional: omitted means the commit is copied as-is.
  if (raw === undefined || raw === null) return { ok: true, mode: 'none', paths: [] };
  // The panel's documented value set includes the word "none" (lib/worktree/worktree-changes.ts
  // keeps its own contract, where "none" is spelled by omission), so it is adapted
  // here instead of widening a helper the warp also uses.
  if (typeof raw === 'string' && raw.trim() === 'none') return { ok: true, mode: 'none', paths: [] };
  if (typeof raw === 'string' && raw.trim() === 'all') return { ok: true, mode: 'all', paths: [] };
  let selection;
  try {
    selection = changesLib.normalizeChangesSelection(raw);
  } catch (err) {
    selection = { ok: false, error: (err && err.message) || String(err) };
  }
  if (!selection || selection.ok !== true) {
    let shown = 'an unusable value';
    try {
      shown = JSON.stringify(raw);
    } catch {
      // A value that cannot even be printed is still refused, never echoed.
    }
    return {
      ok: false,
      error: `invalid changes selection ${shown}: ${CHANGES_FORMS} (${(selection && selection.error) || 'unusable value'}; nothing was created)`,
    };
  }
  return selection;
}

async function executeWorktreeCreate(params, ctx, opts) {
  const changesLib = require("./worktree-changes.ts");
  const branch = params ? params.branch : undefined;
  const selection = panelChangesSelection(changesLib, params ? params.changes : undefined);
  if (selection.ok !== true) return errorResult(selection.error, { branch });
  return runPortedWorktreeCreate(
    {
      request: {
        odd: params ? params.odd : undefined,
        branch,
        // S18: only "copy everything" becomes the boolean the ported hook owns; a path
        // list travels through the panel's own transfer below.
        copy_changes: selection.mode === 'all',
      },
      selection,
      // A completion notice belongs to the caller that asked for one: the panel
      // supplies the UI a human is watching, the tool front supplies none.
      notify: opts && typeof opts.notify === 'function' ? opts.notify : null,
    },
    ctx,
  );
}


// ---- worktree_create (S1, S4) ----
//
// The checkout decisions live in lib/worktree/worktree-create.ts (plan, execute, view), the
// preparation chain in lib/worktree/worktree-hooks.ts, the setup plan and its background task
// in lib/worktree/worktree-setup.ts plus lib/worktree/worktree-setup-runner.ts, and the one ownership
// rule in lib/worktree/worktree-registry.ts (the canonical directory, no document). This front
// only joins them: it resolves the canonical main worktree through the package's own
// Git seam, refuses with the ported sentence untouched, and prints the fixed lines the
// view built.

// The ported cores answer `{code, stdout}`; the package's one Git seam is the
// fixed-argv async runner, so this adapter is the only place the two shapes meet and
// every create-side child is awaited instead of blocking the host event loop.
function portedGitSeam(runAsync) {
  return async (cwd, args) => {
    const answer = await runAsync("git", args, cwd);
    return {
      code: answer && typeof answer.status === "number" ? answer.status : 1,
      stdout: answer && typeof answer.stdout === "string" ? answer.stdout : "",
    };
  };
}

// S20/S22 (ported): the setup chain resolved from the closed table and STARTED as
// this package's own tracked task (lib/worktree/worktree-setup-runner.ts). S4 gives this
// package no configuration file, so setup belongs to every create. The runner owns the
// child, its log under the system temp directory and the completion notice; this front
// only starts it. No state is persisted anywhere (S1/S3): a create never waits for an
// install, prints no setup line and never reports a state it cannot back. The tool
// call supplies no `notify`: an agent's result is its report, so a create fires no UI
// notification the call did not ask for.
async function planPortedWorktreeSetup(input) {
  const runner = require("./worktree-setup-runner.ts");
  return runner.startWorktreeSetup({
    path: input.path,
    name: input.name,
    sessionId: input.sessionId,
    copiedChanges: input.copiedChanges,
    // The completion notice belongs to the caller that asked for one: the panel
    // supplies the UI a human is watching, the tool supplies none.
    ...(typeof input.notify === "function" ? { notify: input.notify } : {}),
  });
}

// S2 (create-codegraph-index): the created checkout's own CodeGraph index is prepared
// BESIDE the setup chain, in the background and never awaited. This is NOT a hook of
// lib/worktree/worktree-hooks.ts: that chain is awaited, reaches the world only through its
// seams and each of its records is part of the create's result, while this step answers
// nothing the create prints. lib/codegraph/codegraph-worktree.ts decides init/seed/index/sync
// itself through the module the session wiring already uses, and refuses without the
// CLI, on the documented opt-out and in a read-only role. A preparation that fails is
// never a failed create.
function planPortedWorktreeCodegraph(input) {
  try {
    const worktreeCodegraph = require("../codegraph/codegraph-worktree.ts");
    const started = worktreeCodegraph.startWorktreeCodegraph({
      cwd: input.path,
      env: process.env,
      // The notice belongs to the caller that asked for one: the panel supplies the UI a
      // human is watching, the tool supplies none and so is never notified. The module
      // speaks the CodeGraph notice shape `{ text, level }` (the one lib/codegraph/codegraph-session.ts
      // uses); a create's caller supplies Pi's `(text, level)`, so this is where the two
      // shapes meet and nothing is delivered as an object a UI cannot print.
      ...(typeof input.notify === "function"
        ? { notify: (notice) => input.notify(notice && notice.text, notice && notice.level) }
        : {}),
    });
    // The caller never waits. The promise is joined only so a rejection cannot surface as
    // an unhandled one; the module's own answer never rejects either.
    if (started && started.settled && typeof started.settled.then === "function") {
      started.settled.then(() => {}, () => {});
    }
    return started ? started.started === true : false;
  } catch {
    // A preparation that cannot even be started never fails a create.
    return false;
  }
}

/**
 * S1: the whole create, from the canonical main worktree to the printed view.
 *
 * Every refusal is the ported one, returned verbatim: the plan validates the request
 * before anything is written, and nothing here rewrites its sentence. The create owns
 * the same holders the source branch owns — the checkout, the preparation hooks and
 * the session registration — so the line `worktree register in session` only prints
 * when that registration really happened. No record and no registry row is written:
 * the directory the checkout lands in is the only record there is.
 *
 * `input.request` is the ported call (`odd`, `branch`, `copy_changes`).
 * `input.selection` is the PANEL's own selection (`undefined` on the tool front):
 * `{mode: 'none'|'all'|'paths', paths: []}`. A boolean "copy everything" still belongs
 * to the ported `copy_changes` hook, so only `paths` reaches the panel's transfer.
 * `input.notify` is the completion notice a caller asked for; the tool asks for none.
 */
async function runPortedWorktreeCreate(input, ctx) {
  const git = require("./worktree-git.ts");
  const create = require("./worktree-create.ts");
  const hooks = require("./worktree-hooks.ts");
  const registry = require("./worktree-registry.ts");
  const sessionRegister = require("./session-worktree-register.ts");
  const selection = input.selection;
  const changesLib = selection === undefined ? null : require("./worktree-changes.ts");
  const notify = typeof input.notify === "function" ? input.notify : null;
  const request = input.request || {};
  const cwd = toolCwd(ctx);
  const branch = request.branch;
  const runAsync = libRunner(git);
  const portedGit = portedGitSeam(runAsync);

  // A create is attributed in the session registration, so one without a session
  // identity is refused before anything exists on disk.
  const createdBy = resolveThread(ctx).thread;
  if (!createdBy) {
    return errorResult("cannot resolve thread identity: set GENTLE_WORKTREE_THREAD or run inside a Pi session", { branch });
  }

  let repo;
  try {
    repo = await git.repoIdentityAsync(cwd, { runAsync });
  } catch {
    return errorResult(create.WORKTREE_NOT_A_REPOSITORY, { tool: "worktree_create" });
  }
  // The canonical main worktree decides the destination AND runs the create, so a
  // session standing in a linked worktree still creates beside the clone.
  const listing = await portedGit(cwd, ["worktree", "list", "--porcelain"]);
  const liveEntries = registry.parseWorktreePorcelain(listing.code === 0 ? listing.stdout : "");
  const main = liveEntries[0];
  if (main === undefined) return errorResult(`could not list the worktrees of ${repo.root}`, { branch });
  let mainRoot = main.path;
  try {
    mainRoot = fs.realpathSync(main.path);
  } catch {
    // Git's own spelling is all it answered.
  }

  // S11 (warp-branch-field): one ODD is one worktree, so a create for an ODD
  // that already owns one refuses by saying THAT — the answer is "work there",
  // never "pick another odd". Only a LIVE checkout of this clone earns this
  // sentence: a plain directory at the destination keeps the core's own
  // `worktree path already exists` refusal below, untouched. Read-only, so the
  // refusal happens before anything is written.
  if (typeof create.isWorktreeSegment === "function" && create.isWorktreeSegment(request.odd)) {
    let destination = null;
    try {
      destination = create.worktreeDestinationPath(mainRoot, request.odd);
    } catch {
      destination = null;
    }
    if (destination !== null) {
      const target = checkoutState(destination, repo.root);
      const targetId = target.real !== null ? target.real : target.absolute;
      const owner = targetId === null ? undefined : liveEntries.find((entry) => {
        const state = checkoutState(entry.path, repo.root);
        const id = state.real !== null ? state.real : state.absolute;
        return id !== null && id === targetId;
      });
      if (owner !== undefined) {
        return errorResult(
          `odd ${request.odd} already has a worktree: ${owner.path}\nUse that worktree instead of creating another.`,
          { branch, odd: request.odd },
        );
      }
    }
  }

  // The panel's own selection is PREFLIGHTED read-only, before the plan writes anything:
  // an unknown file refuses with nothing created, exactly as this front always did.
  // The copy itself still runs after the checkout exists (below).
  if (selection !== undefined && selection.mode === "paths") {
    let source;
    try {
      source = await changesLib.summarizeChanges(cwd, { git });
    } catch (err) {
      source = { ok: false, error: (err && err.message) || String(err) };
    }
    if (!source || source.ok !== true) {
      return errorResult(
        `cannot read the pending changes of ${cwd}: ${(source && source.error) || "unknown error"} (nothing was created)`,
        { branch },
      );
    }
    let matched;
    try {
      matched = changesLib.matchSelection(source, "paths", selection.paths);
    } catch (err) {
      matched = { ok: false, error: (err && err.message) || String(err) };
    }
    if (!matched || matched.ok !== true) {
      return errorResult(`${(matched && matched.error) || "invalid changes selection"} (nothing was created)`, { branch });
    }
  }

  const decision = await create.planWorktreeCreate(
    {
      odd: request.odd,
      branch,
      // S18: the boolean mode belongs to the ported hook; a path list travels on the
      // panel's own line instead, so the plan never carries both at once.
      copy_changes: request.copy_changes === true,
      base: request.base,
    },
    { mainRoot },
    { git: portedGit, exists: (target) => fs.existsSync(target) },
  );
  // S1: a refused plan is the result, sentence for sentence.
  if (decision.ok === false) return errorResult(decision.error.message, { branch });

  // S3/S4: no document, no row, no record. The checkout exists at
  // `<repo-name>-worktrees/<odd>`, and that path is the whole record: the panel, the
  // `warp` resolver and a later list all derive this checkout from it.
  const execution = await create.executeWorktreeCreatePlan({
    plan: decision.plan,
    git: portedGit,
  });
  if (execution.ok === false) return errorResult(execution.error.message, { path: decision.plan.path });

  // S19: the hooks run once the worktree exists and before the output is rendered.
  // Nothing here throws: a failing hook is reported by its own outcome, so a create
  // that succeeded is never reported as failed.
  const hooksResult = await hooks.runWorktreeHooks({
    mainRoot,
    // S18: `copy_changes` copies the uncommitted delta of the checkout the call was
    // made in — the session's own checkout, which is not necessarily the canonical
    // main worktree — so a session standing on another branch copies its own line of
    // work instead of main's. `mainRoot` still feeds the main-relative steps.
    changesRoot: cwd,
    path: decision.plan.path,
    odd: decision.plan.odd,
    copyChanges: decision.plan.copyChanges,
    configPath: hooks.worktreeHooksFilePath(repo.commonDir),
    seams: {
      git: portedGit,
      kind: async (target) => {
        try {
          const stats = await fs.promises.lstat(target);
          if (stats.isSymbolicLink()) return "symlink";
          return stats.isDirectory() ? "directory" : "file";
        } catch {
          return undefined;
        }
      },
      readdir: async (target) => {
        try { return await fs.promises.readdir(target); } catch { return []; }
      },
      readText: async (target) => {
        try { return await fs.promises.readFile(target, "utf8"); } catch { return undefined; }
      },
      copyFile: (from, to) => fs.promises.copyFile(from, to),
      mkdir: async (target) => { await fs.promises.mkdir(target, { recursive: true }); },
      symlink: (target, link, type) => fs.promises.symlink(target, link, type),
      platform: process.platform,
    },
  });

  // S18 (panel only): the explicitly selected paths travel through the shared
  // lib/worktree/worktree-changes.ts transfer ONCE the checkout exists, and after the hooks so
  // nothing they linked or copied is overwritten by a stale read of the source. The
  // boolean mode never reaches here: the tool's `copy_changes` and the panel's "copy
  // everything" are the ported hook's, so one owner runs per mode.
  let panelCopy = null;
  let panelCopyError = null;
  if (selection !== undefined && selection.mode === "paths") {
    let outcome;
    try {
      outcome = await changesLib.copyChanges(
        { from: cwd, to: decision.plan.path, selectMode: "paths", selection: selection.paths },
        { git },
      );
    } catch (err) {
      outcome = { ok: false, error: (err && err.message) || String(err) };
    }
    if (!outcome || outcome.ok !== true) {
      panelCopyError = (outcome && outcome.error) || "cannot copy the selected changes";
    } else {
      panelCopy = {
        files: outcome.files,
        added: outcome.added,
        deleted: outcome.deleted,
        paths: Array.isArray(outcome.copied) ? outcome.copied.slice() : [],
      };
    }
  }

  // S17: only a registration that really happened may claim it did.
  const registered = await sessionRegister.registerSessionWorktree(ctx, decision.plan.path);
  // S21 (ported): the copied count decides whether a lockfile flag may stay frozen.
  // Only one owner ever copied, so the two counts can never both be non-zero.
  const hookCopied = hooksResult.results.find((result) => result.name === "copy_changes")?.copyChanges?.copied ?? 0;
  const copiedChanges = hookCopied + (panelCopy === null ? 0 : panelCopy.files);
  // S1/S3: the chain is started and left behind; it persists no state, so nothing here
  // waits for it and the create prints no setup line.
  await planPortedWorktreeSetup({
    path: decision.plan.path,
    // The checkout IS the ODD, so that is the name the setup reports.
    name: decision.plan.odd,
    sessionId: createdBy,
    copiedChanges,
    notify,
  });
  // S2 (create-codegraph-index): the checkout is prepared for CodeGraph after the hooks
  // and the setup chain were started, so the index sees the final tree. Not awaited, and
  // it adds no line or field to the answer below.
  planPortedWorktreeCodegraph({ path: decision.plan.path, notify });

  const view = create.worktreeCreateView({
    plan: decision.plan,
    registered,
    hooks: hooksResult.results,
  });
  // The panel's transfer reports on ITS OWN line, never the ported `copy_changes:` one
  // (that line belongs to the boolean mode): a reader sees one line naming the mode
  // that ran. A failure still names the checkout the human now owns.
  if (panelCopyError !== null) {
    return errorResult(
      `${view.text}\ncopy_changes (paths): ${panelCopyError}`,
      { ...view.details, copyError: panelCopyError },
    );
  }
  if (panelCopy !== null) {
    return textResult(
      `${view.text}\ncopied: ${panelCopy.files} file${panelCopy.files === 1 ? "" : "s"}, +${panelCopy.added}/-${panelCopy.deleted}`,
      { ...view.details, copied: panelCopy },
      false,
    );
  }
  // No renderer is wired to this shape yet: the text and its details are the result,
  // and the card is a later task.
  return textResult(view.text, view.details, false);
}

module.exports = {
  executeWorktreeCreate,
  panelChangesSelection,
  resolveCreateBase,
  resolveThread,
  runPortedWorktreeCreate,
  textResult,
  errorResult,
  warpClean,
  slugPart,
};
