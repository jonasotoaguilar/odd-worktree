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

- T1 [S6] The suite cannot go silently green: no assertion lives in `test.todo`, and a test fails the suite if a `test.todo` carries a callback. The blind merge at a narrow width (F2) is fixed and its test is a real test. Route: inline. Landed at `85c339e`: `stepRefusal()` in `lib/issues/prs-view.ts` also refuses when the last painted frame did not name the captured pull request in full (covers close, merge and comment); `tests/shared/no-silent-green.test.ts` fails the suite for any `test.todo` with a body; `tests/issues` 1012/1012, `tsc` clean.
- T2 [S3,S7,S6] The bash heading never repeats a word: reproduce the duplicated `bash` against the host's real row, RED first, then fix `lib/bash/bash-design.ts`; invert the pin at `tests/bash/bash-design.test.ts:73` to the rule that holds. Route: inline. Landed at `642ae8f`: `applyHeading` never draws the generic word in front of text that already begins with it (`$ bash bash build.sh` on a first pass, `$ bash bash …` on a second pass). The pin at `:73` still holds (generic stays `$ bash <command>`), so it was kept, not inverted. NOT proven: why the live host passes the same row through the heading twice; the real-pty attempt produced no bash card.
- T3 [S1,S5,S6] The ODD and GITHUB rail sections reach the painted sidebar on a real session; the test starts a real `pi` in a pty (or the host's real rail code) and asserts the header rows `GITHUB` and `ODD`; the Tools modules of S5 are checked live in the same harness. Route: writer. Landed at `44c05f4`: Pi runs the widget factory BEFORE gentle-shell publishes its rail map (measured on a real 140x45 pty session, `lastOutcome: no-sidebar-state`), so the one interception attempt never wired; `armSidebar` now retries (100 ms, 50 attempts, `unref`, stops on success). Real host with the fixed build: `GITHUB` and `ODD` cards painted; all four Tools modules live (S5). shell-api suite 912 tests, 911 pass, 0 fail, 1 skipped.
- T4 [S4,S6] read/write/edit file cards are coloured by the loaded theme: the highlighter slot is filled by the extension on its own, and a test starts from the EMPTY slot and asserts highlighter escapes in the pane. Route: writer. Landed at `040bf17`: ONE root cause shared with T5, proven on this machine: the package reached Pi's module with a runtime `import("@earendil-works/pi-coding-agent")`, a specifier that does not resolve from a plugin's install (`~/.pi/agent/npm/node_modules/@earendil-works` is empty), so the highlighter slot stayed `{}` and every pane drew in one colour. `lib/extension-support/files-seams.ts` now finds the module the running host launched from (argv[1] → package.json → declared entry), bare specifier as fallback. RED from the EMPTY slot, GREEN.
- T5 [S2,S6] The `chat` message design applies on a live session: find what keeps the selected design from painting (F5) and fix it with a test that renders through the real host seam. Route: writer. Landed at `8bdf255`: the prompt card's default host loader is that same reader, so `UserMessageComponent` is the host's own class and the selected `chat` design paints the USER's prompt. The invariant «the assistant's answer is never a card» is untouched: if the user wants the assistant's text carded too, that is a design decision, not a bug fix.

## Log

- L1: «[Image#1] como probaste que todo siguiera funcionando igual porque las transicion a .ts lleno de bugs, tengo que andar adivinandoo descrubriendo que rompiste, por ejemplo ahi, al iniciar sesion abri pi no se ve en sidebar los ODD y Github panel y estan activos.»
- L2: «[Image#4] el de mensaje tambien lo rompiste tengo activo el diseno y no se aplica a ninguna sesion nueva ni antiguas»
- L3: «[Image#5] aunque activos nose si realmente estan funcionando ahora igual eso»
- L4: «[Image#6] el diseno bash igual lo pasaste mal, se duplico el nombre, de verdad no entiendo como pasaste mal tantas cosas»
- L5: «[Image#7] las tools read, writre, edit el diseno activo de files, no esta coloreando segun el tema, tambien quedo mal»
- L6: «que paso con los tensting, que todo estos fallos pasaron como si nada»


## Verification at close (2026-12-09, Node v26.8.1, `set -o pipefail`, logs read)

- Full suite: 6531 tests, 6525 pass, 0 fail, 6 skipped, 0 todo, exit 0 (before: 6524 tests with one red assertion hidden inside a `test.todo`). shell-api: 912 tests, 911 pass, 0 fail, 1 skipped. `tsc` exit 0. `scripts/build-package.mjs` exit 0 (264 files).
- Slice boundary: 7 commits, ~965 authored lines, past the ~400-line slice; delivery shape (one PR or a chain by T1-T5) is the human's decision. Nothing pushed.
- Open and NOT fixed: (a) the real reason the live host passes a bash row through the heading twice is unproven (T2 fixes the property, the symptom is reproduced with a plain `bash build.sh`); (b) bare `require("@earendil-works/pi-tui")` in about ten files resolves here only because `/home/jona/node_modules/@earendil-works/pi-tui` exists, a clean install would fail the same way as T4; `extensions/warp.ts:805` already falls back to the session's own constructor and is not broken; (c) `tests/shared/user-identity.test.ts:575` failed once for a writer and not in two full runs: possibly unstable, unconfirmed; (d) no test drives a real `pi` end to end, the real-host proofs were run by hand.
