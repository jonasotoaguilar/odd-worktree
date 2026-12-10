# restore-live-rendering — what the TypeScript migration broke on screen

Branch: fix/restore-live-rendering · Delivery: reviewable commits per task, no push · Tests: `node --test $(find tests \( -name '*.test.js' -o -name '*.test.ts' -o -name '*.test.mts' \) -not -path 'tests/shell-api/*')` and `pnpm test:shell-api`; run with `set -o pipefail` and read the log, never `| tail` alone.

## Specs

- S1: «al iniciar sesion abri pi no se ve en sidebar los ODD y Github panel y estan activos.»
- S2: «el de mensaje tambien lo rompiste tengo activo el diseno y no se aplica a ninguna sesion nueva ni antiguas»
- S3: «el diseno bash igual lo pasaste mal, se duplico el nombre»
- S4: «las tools read, writre, edit el diseno activo de files, no esta coloreando segun el tema»
- S5: «aunque activos nose si realmente estan funcionando ahora igual eso» — the Tools modules (Codegraph+, Worktrees+, Skills+, Comments+) are set On and must be proven live, not assumed.
- S6: «que paso con los tensting, que todo estos fallos pasaron como si nada» — every fix lands with a test that goes RED on the broken behaviour and asserts what is PAINTED (the frame, the rows, the theme colours), through the public seam and not through a fake that answers what the code wants to hear.
- S7: the existing bash spec still holds: «las genericas no reconocidas las deja como "$ bash"» (`odd/tasks/card-bash.md` S2). The bug is the DUPLICATED word, not the generic heading.

## Findings that scope the work (measured 2026-12-09, Node v26.8.1)

- F1: a fresh `pi` session in this repo (pty capture, 140 columns) draws `AGENTS / CHANGES / STATS / INTEGRATIONS` and no `GITHUB` or `ODD` (count 0), while Customization lists both as `shown` and `bridge-sections.json` stores `odd-worktree.issues` and `odd-worktree.odd-rail` as `true`. The host Pi loads is gentle-shell 5.2.1 from git (`settings.json` packages), not gentle-pi 4.3.0; the explorer's 4.3.0 theory is DISCARDED. Both sections declare `defaultVisible: false` (`lib/odd/odd-rail-section.ts:505`, `lib/issues/issues-section.ts:1055`).
- F2: `test.todo(name, fn)` on Node 26 RUNS the body; an assertion failure inside it prints a full diff and is counted as `todo`, exit code 0. `tests/issues/prs-t15-independent.test.ts:163` hides a real defect: at 24 columns `ctrl+s` still dispatches `merge` with the captured subject and body (expected `[]`).
- F3: `lib/bash/bash-design.ts:370-376,453-455` inserts the generic word, and `tests/bash/bash-design.test.ts:73` pins `$ bash <command>`; the host (gentle-shell `lib/tool-call-title.ts:49-57`) already strips a leading `cd … &&`. The source of the SECOND `bash` is not yet reproduced: do it against the host's real row.
- F4: file/read cards paint through `lib/shared/diff-design.ts:242-257` using a highlighter seam filled only by `extensions/cards.ts:459-462`, whose `.catch(() => {})` leaves the seam `{}` and the pane monochrome; no test starts from the empty slot.
- F5: the `chat` message design is only read by the USER prompt card (`lib/cards/user-prompt-card.ts`), armed by prototype shim at `extensions/cards.ts:270-300` only after the bash design registers (`:206-215`); `bridge-message-designs.json` is absent on this machine; the assistant's answer is never a card by invariant (`docs/codebase/invariants.md:1194-1196`).

## Tasks

- T1 [S6] The suite cannot go silently green: no assertion lives in `test.todo`, and a test fails the suite if a `test.todo` carries a callback. The blind merge at a narrow width (F2) is fixed and its test is a real test. Route: inline. Landed at `85c339e`: `stepRefusal()` in `lib/issues/prs-view.ts` also refuses when the last painted frame did not name the captured pull request in full (covers close, merge and comment); `scripts/no-todo-reporter.mjs` (wired into the `test` and `test:shell-api` scripts and CI) fails the run when the runner reports ANY test as todo; it replaced a text scanner that five verification rounds kept finding new spellings for; `tests/issues` 1012/1012, `tsc` clean.
- T2 [S3,S7,S6] The bash heading never repeats a word: reproduce the duplicated `bash` against the host's real row, RED first, then fix `lib/bash/bash-design.ts`; invert the pin at `tests/bash/bash-design.test.ts:73` to the rule that holds. Route: inline. Landed at `642ae8f`: `applyHeading` never draws the generic word in front of text that already begins with it (`$ bash bash build.sh` on a first pass, `$ bash bash …` on a second pass). The pin at `:73` still holds (generic stays `$ bash <command>`), so it was kept, not inverted. NOT proven: why the live host passes the same row through the heading twice; the real-pty attempt produced no bash card.
- T3 [S1,S5,S6] The ODD and GITHUB rail sections reach the painted sidebar on a real session; the test starts a real `pi` in a pty (or the host's real rail code) and asserts the header rows `GITHUB` and `ODD`; the Tools modules of S5 are checked live in the same harness. Route: writer. Landed at `44c05f4`: Pi runs the widget factory BEFORE gentle-shell publishes its rail map (measured on a real 140x45 pty session, `lastOutcome: no-sidebar-state`), so the one interception attempt never wired; `armSidebar` now retries (100 ms, 50 attempts, `unref`, stops on success). Real host with the fixed build: `GITHUB` and `ODD` cards painted; all four Tools modules live (S5). shell-api suite 912 tests, 911 pass, 0 fail, 1 skipped.
- T4 [S4,S6] read/write/edit file cards are coloured by the loaded theme: the highlighter slot is filled by the extension on its own, and a test starts from the EMPTY slot and asserts highlighter escapes in the pane. Route: writer. Landed at `040bf17`: ONE root cause shared with T5, proven on this machine: the package reached Pi's module with a runtime `import("@earendil-works/pi-coding-agent")`, a specifier that does not resolve from a plugin's install (`~/.pi/agent/npm/node_modules/@earendil-works` is empty), so the highlighter slot stayed `{}` and every pane drew in one colour. `lib/extension-support/files-seams.ts` now finds the module the running host launched from (argv[1] → package.json → declared entry), bare specifier as fallback. RED from the EMPTY slot, GREEN.
- T5 [S2,S6] The `chat` message design applies on a live session: find what keeps the selected design from painting (F5) and fix it with a test that renders through the real host seam. Route: writer. Landed at `8bdf255`, then CORRECTED at `51803ff` and `6d0844c`: a verifier showed that the package entry's `UserMessageComponent` is not the class the running Pi 1.9.0 bundle instantiates, so the card now takes the class from a prompt the LIVE conversation holds (through the `tui` the shell API captured), hooks `addChild`, and the file card's highlighter prefers that instance's own `highlightCode` (live theme); the build could not reach the tui through `libRequire("repaint.js")` (emitted as `.mjs`), now a static import, with a packed-tarball test. The invariant «the assistant's answer is never a card» is untouched: if the user wants the assistant's text carded too, that is a design decision, not a bug fix.

## Log

- L1: «[Image#1] como probaste que todo siguiera funcionando igual porque las transicion a .ts lleno de bugs, tengo que andar adivinandoo descrubriendo que rompiste, por ejemplo ahi, al iniciar sesion abri pi no se ve en sidebar los ODD y Github panel y estan activos.»
- L2: «[Image#4] el de mensaje tambien lo rompiste tengo activo el diseno y no se aplica a ninguna sesion nueva ni antiguas»
- L3: «[Image#5] aunque activos nose si realmente estan funcionando ahora igual eso»
- L4: «[Image#6] el diseno bash igual lo pasaste mal, se duplico el nombre, de verdad no entiendo como pasaste mal tantas cosas»
- L5: «[Image#7] las tools read, writre, edit el diseno activo de files, no esta coloreando segun el tema, tambien quedo mal»
- L6: «que paso con los tensting, que todo estos fallos pasaron como si nada»


## Verification at close (2026-12-10, Node v26.8.1, `set -o pipefail`, logs read)

- Four independent `gentle-ai-verify` rounds ran with `Risk: item 5`. EACH found a real defect that the green suite did not: (1) scanner blind to a comment after the todo name, bash dedupe blind to a tab, rail retry outliving its session; (2) scanner blind to `test['todo']` and `${}` names, replaced widget still reading its tui, and the prompt class taken from the package entry instead of the running bundle; (3) the built `cards` entry unable to reach the tui (`libRequire` of an `.mjs`); (4) the options spelling `{ todo: true }`. Each was fixed with a RED test first. The fourth round still returned FAIL; see Open.
- Gates after the last commit are in the final report (full suite, shell-api, `tsc`, build, all exit 0, 0 fail, 0 todo).
- Slice boundary: 17 commits, ~1800 authored lines, far past the ~400-line slice; the delivery shape (one PR or a chain by T1-T5) is the human's decision. Nothing pushed.

## Open and NOT fixed

- (a) S5 and the live parts of T3/T5 are UNVERIFIED LIVE by the verifiers: their clean profiles never reproduced the user's configured gentle-shell session (GITHUB 0, ODD 0 with a clean profile). T3 was observed fixed in a real session by a writer (`GITHUB` and `ODD` cards painted with the fixed scratch build); T4/T5 were measured against the real Pi 1.9.0 bundle but not watched in the user's session.
- (b) Clean-install portability, a decision: bare `createRequire`/`import` of `@earendil-works/pi-tui` (about fifteen sites) resolves on this machine only through `/home/jona/node_modules/@earendil-works/pi-tui` (measured from `~/.pi/agent/npm/node_modules/pi-odd-worktree/dist/lib/extension-support`); on an install where it does not, `lib/extension-support/card-metrics.ts` caches the failure and the selected designs fall back to native rows with no message. The same dependency exists at the baseline. `@earendil-works/pi-coding-agent` does NOT resolve here, which is what T4/T5 route around.
- (c) CLOSED: the text scanner was replaced by a structural guard, `scripts/no-todo-reporter.mjs`: any test the runner reports as todo fails the run, whatever its spelling (checked on Node 22.23.4, 24.20.0, 26.8.1). It guards the npm scripts and CI; a bare `node --test file` without those flags does not carry it.
- (c2) `tests/codegraph/codegraph-lock.test.ts` "S3 real: sessions asking at the same instant" failed once in a full `npm test` run under load and passed 3/3 in isolation and in every other full run; no failure message was kept, so it is recorded as intermittent, not fixed.
- (d) With two overlapping loads of the cards entry, an old load's shutdown removes the newer hook (`extensions/cards.ts` shutdown unbind); Pi 1.9.0's `/reload` awaits the old shutdown before the new start, so it was reproduced only by a probe.
- (e) The real reason the live host passes a bash row through the heading twice is unproven; T2 fixes the property.
- (f) Rail retry: an arm made from inside a tui getter, a throwing `clearInterval` and two package copies sharing diagnostics were left unfixed (contrived or pre-existing).
- (g) `worktree.mjs` needs `@earendil-works/pi-ai` at load (static import); plain Node cannot load it, Pi's loader does (16/16). Pre-existing.
- (h) The assistant's answer is never a card by invariant; a human decision, not a bug.
