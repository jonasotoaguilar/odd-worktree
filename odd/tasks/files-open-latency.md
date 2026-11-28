# files-open-latency

The `/files` panel's open path, measured: 88% of it is spent pre-computing the `all` worktree list that only `a` shows. This ODD makes that read happen on demand.

## Specs

- S1: **The scope step paints without reading the `all` list.** The default rows — `main`, the session's own checkout and the worktrees the session registered — are still read before the step opens (S20/S35, unchanged). The list behind `a` (every worktree of the clone) is read the first time `a` is pressed, not before the first frame. The human's own words for this round: "files panel se demora algo en abrir, podrias revisar si se puede mejorar velocidad/rendimiento", and when the measured finding was put to them, they chose "Diferir la lista `all` hasta el primer `a`": "164 ms → ~20 ms acá. Toca `lib/files-scope-view.js` (hoy recibe la lista ya hecha): el `a` la pide, muestra 'leyendo…' y repinta cuando llega. Es la ganancia grande, y crece con repos grandes."
- S2: **`a` still does what S20 and S35 say it does.** The key is offered exactly when the other list exists to be read, and it still widens the step to every worktree Git reports and back, keeping the cursor on a scope both lists carry. While the on-demand read runs, the step says so in the footer area instead of freezing or drawing a half list; the read is asked once per open and its answer is kept for that open. A read that FAILS leaves the registered list on screen with one line naming the failure, and the key still works on the next press.
- S3: **Nothing else about the surface changes.** `/files` and `alt+p` keep sharing one handler (S36), the picker keeps its own listing read for the chosen scope, the preview stays lazy and bounded, and the orders, badges, ages and insertion form are untouched.

## Tasks

| Task | Specs | Route | Commit |
| --- | --- | --- | --- |
| T1: `lib/files-scope-view.js` takes an on-demand `all` loader; `filesScopeLists` stops building it eagerly; tests for both, plus the docs that describe the `a` toggle | S1, S2, S3 | worker | `e9a5240` |

## Log

- L1 (human, verbatim): "files panel se demora algo en abrir, podrias revisar si se puede mejorar velocidad/rendimiento"
- L2 (parent, measured evidence, in this repository at `5c75011`, 24 checkouts, 438 tracked files): the scope step costs 164 ms over 137 git child processes. Batch 1 — the default rows, `main` + the session checkout — is 16 ms and 9 spawns. Batch 2 — the `all` list, 24 scopes — is 148 ms and 128 spawns, and it re-reads `main`, which batch 1 already read. Fusing the two batches into one `Promise.all` measured 142 ms, so the duplication is not the cost: the whole `all` scan is. Per-scope cost grows with the repository: in a synthetic 5000-file checkout `git ls-files` is 3 ms and `git --no-optional-locks status --porcelain=v1 -z --untracked-files=all` is 18 ms, against 1 ms and 2 ms here. The picker's own read of the chosen scope is 7 ms and 2 spawns here. The git runner is already async, `rev-list` and `log` are already parallel, the preview is already lazy and bounded, and nothing blocks the host event loop.
- L3 (human, decision): chose "Diferir la lista `all` hasta el primer `a`" over the no-behaviour-change option and over doing both.
- L4 (parent, verification): full suite in this worktree — 3668 tests, 3662 pass / 0 fail / 5 skipped / 1 todo (3659 tests and the same todo at the base commit; the nine new ones are T1's). Focused: `tools/files-scope-view.test.js` 50/50, `tools/files-command.test.js` 20/20. Measured on an idle machine, five alternating rounds, 28 checkouts in the clone: the scope step went from 178 ms over 160 git child processes to 16 ms over 9; the deferred read costs 168 ms and only runs when `a` is first pressed.
