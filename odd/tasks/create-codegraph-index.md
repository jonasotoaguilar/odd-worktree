# create-codegraph-index — `worktree_create` prepares the created checkout's CodeGraph index

Goal: a checkout that `worktree_create` creates (or claims) gets its CodeGraph index
prepared in the background, by the same decision the rest of the package already uses —
`init`, `seed`, `index` or `sync`, whichever corresponds — so an agent that explores the
new path right after the create finds an index instead of "isn't indexed with codegraph".

## Specs

- **S1** — «encontre un bug, ahi uso worktree create para crear worktree, pero la tool de
  creacion no hizo el init codegraph». Evidence: the checkout the tool created,
  `/home/jona/dev/projects/odd-worktree-worktrees/run-script-tool`, has no `.codegraph`
  directory, while its main checkout does. Today the index decision runs only on
  `session_start` / `session_compact` / `tool_result` through `lib/codegraph-session.js`;
  a worktree created **mid-session** never reaches it, and no panel is opened for it.
- **S2** — «si crea el worktree deberia entre sus hooks hacer asincronamente en esa ruta
  el codegraph init si lo crea». When `worktree_create` creates a new checkout, the
  preparation of that path starts from the create and runs **asynchronously**: the tool
  result never waits for it, and no line about it is added to the create output (the
  create prints no setup line either; see `tools/worktree-tools.test.js`). A preparation
  that fails, or a machine without the CLI, never fails the create.
- **S3** — «si ya existia y en su lugar lo reclama la branch ... lo que hace es hacer el
  codegraph sync o index en la ruta segun corresponda como el codegreaph ready». The
  route is the existing decision, never a new one: a linked worktree that has its own
  `.codegraph` is synced (or rebuilt with `codegraph index -q` when its own status verdict
  asks for a rebuild); a worktree without an index whose main checkout has one is seeded
  from it; anything else is initialised. The action taken is reported by the existing
  notice vocabulary, `CodeGraph ready: init | index | sync | seed`, and never as a generic
  `ready`.
- **S4** — «si no tiene codegrah seria el init claro». A checkout the create produced with
  no `.codegraph` and no main index to seed from is initialised with `codegraph init`.
- **S5** — «revisalo porque no lo esta haciendo actualmente, nose si algun otro hook
  falla». The fix covers the whole create route, not one caller: the agent tool and the
  `/warp` create panel run the same code path, so both prepare the checkout. Whether
  another hook failed is answered by evidence in the report, not by a speculative change.

## Design decisions

- The preparation lives in a new `lib/worktree-codegraph.js`. It is a **worktree** module
  (a post-create step), not session wiring, so `lib/codegraph-session.js` stays the single
  wiring point for a session (invariant 19) and `lib/codegraph-index.js` keeps owning the
  decision, the locks and the seeding. It imports `codegraph-index.js` for
  `prepareProject` / `cliAvailable` / `indexOutcomeNotice`, `codegraph-role.js` for
  `sessionIndexRole` (a read-only role must not start an index write) and
  `codegraph-warmup.js` for the per-checkout daemon warm-up in background mode.
- It is **not** a hook of `lib/worktree-hooks.js`. That chain is awaited, reaches the
  world only through its injected seams, and its records are the create's own result;
  a background index is neither. The chain's header comment must say so in one line, so a
  reader looking for "hooks" finds the step named.
- It fires **after** `runWorktreeHooks` finished and the setup chain was started, so the
  index sees the final tree (copied inputs, linked asset directories) instead of a tree
  still being mutated.
- Gating is the CLI alone (`cliAvailable`), plus everything `autoIndex` already honours:
  the `ODD_WORKTREE_CODEGRAPH_INDEX=0` opt-out, the read-only role rule and the child rule.
  The `Codegraph+` module switch is session wiring (MCP entry, agents, prompts, reminders)
  and does not decide this.
- The tool front supplies no `notify` (an agent's result is its report; pinned by
  `tools/worktree-tools.test.js`), so the tool path stays silent. A caller that did supply
  one — the `/warp` panel — receives the `CodeGraph ready: …` notice.

## Tasks

- **T1** (`S1`, `S2`, `S3`, `S4`) — `lib/worktree-codegraph.js`: `prepareWorktreeCodegraph`
  (never rejects; returns the index outcome plus the notice) and `startWorktreeCodegraph`
  (answers at once with `{ started, settled }`, refuses synchronously without the CLI, and
  never throws). Tests: `tools/worktree-codegraph.test.js`, with injected seams only — a
  new worktree with a main index seeds; a worktree with its own index syncs; a rebuild
  verdict indexes; no index and no main index inits; CLI absent starts nothing; opt-out and
  read-only role start nothing; a failing run never rejects. Done in `c96a510`.
- **T2** (`S5`) — wire it in `extensions/odd-worktree-tools.ts` beside the setup chain it
  already starts, and cover it in `tools/worktree-tools.test.js`: the created path is
  prepared, the exact create output and the empty notification list stay as pinned today.
  Done in `c96a510`.
- **T3** (`S1`, `S5`) — docs: the false sentence "`worktree_create` is not involved: it
  already starts CodeGraph for its checkout" in `docs/codebase/invariants.md` (invariant 19)
  is corrected, `docs/codebase/code-map.md` gains the new module, and the
  `lib/worktree-hooks.js` header names the post-create step. Done in `c96a510`.

## Log

- **L1** — «/home/jona/dev/projects/odd-worktree-worktrees/run-script-tool encontre un bug,
  ahi uso worktree create para crear worktree, pero la tool de creacion no hizo el init
  codegraph / si crea el worktree deberia entre sus hooks hacer asincronamente en esa ruta
  el codegraph init si lo crea, si ya existia y en su lugar lo reclama la branch que creo
  que era el otro caso, de que sis existia ya el wortree, lo que hace es hacer el codegraph
  sync o index en la ruta segun corresponda como el codegreaph ready, si no tiene codegrah
  seria el init claro, revisalo porque no lo esta haciendo actualmente, nose si algun otro
  hook falla»
- **L2** — Evidence read before any write: the created checkout has no `.codegraph`; the
  main checkout has `.codegraph/codegraph.db` (59 MB). `lib/worktree-hooks.js` runs
  `submodules`, `inputs`, `copy_changes`, `symlinks` and nothing else. No caller of
  `prepareProject` / `autoIndex` exists in `extensions/odd-worktree-tools.ts`.
- **L3** — Slice note: `c96a510` holds the whole unit (code, tests and docs of one
  behavior) at 871 authored lines, past the ~400-line slice. Splitting it would separate
  the tests from the behavior they pin, so the review shape is chosen at delivery time.
- **L4** — Verified on the reported checkout, not only in tests: running the new step
  against `/home/jona/dev/projects/odd-worktree-worktrees/run-script-tool` seeded its
  index (`codegraph status -j` answers `initialized: true`, 355 files, 12580 nodes), and
  a second run reported `CodeGraph ready: sync`. The created path's `.codegraph` is
  excluded by the clone's `.git/info/exclude`, so nothing untracked appears there.
- **L5** — The reported 16 failures in the feature worktree did not reproduce: two
  independent full-suite runs, one at `main@89f2170` in a scratch worktree (3676 tests,
  0 fail) and one on this branch (3689 tests, 0 fail), leave the change green. The
  earlier red run was concurrent with another suite on the same machine.
