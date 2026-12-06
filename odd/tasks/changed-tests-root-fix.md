# changed_tests / run_tests: one owner for the test map

Feature: the two tools answer which tests a change reaches, and run them. Both delegated the
reached-test decision to the code index's own heuristic while the package already owns a table of
28 runners. This feature moves that decision to its owner and unifies the traversal.

## Specs

S1. What counts as a test is decided by the package's runner table's shapes, per file, never by
the code index's built-in glob and never by one runner detected for the whole project. A changed
source module whose name merely resembles a test reaches its real test files, and is not reported as
a test; a repository holding two ecosystems keeps every test either one owns.
Evidence: `codegraph affected -q --stdin` on `lib/codegraph-changed-tests.js` returns that file
itself; `codegraph affected -f 'tools/*.test.js'` returns the five real test files. `-f '*'` and
`-f '**'` do not disable the filter, so the loss cannot be undone outside the backend.

S2. The reached files are the union of the index's own file graph (which follows imports a symbol
query cannot: a crate-level `use`, a path alias) and the reach of the changed symbols, and the cases
come from those same symbol answers, so files and cases cannot disagree. `depth` governs the symbol
half; the file graph keeps the depth it always had. Neither half may lose a file the other names.

S3. Degradation widens or says so; it never narrows the answer to an empty list. A file whose
cases cannot be read stays whole with a marker, a failed impact call is reported as partial, and
an index that answered nothing is `reason: 'run'` rather than the claim that nothing reaches.

S4. Every `run_tests` answer names the exact command it ran for each target, so a skipped project
script is visible instead of inferred.

S5. The tool's declared schema and its handler agree: every key the handler reads is declared, and
`refresh` is reachable from the model.

S6. No hand-written count of the registered tools in prose; the code map names every tool the
module registers.

S7. The real projects keep answering what they answer today where the change reaches the same
tests: node-test (odd-worktree, gentle-shell-bridge, herdr-gentle-shell), vitest (pi-lens-gs),
pytest (raguard), cargo (reviewgraph, sentinel). Projects with no identifiable runner still refuse
to run. Where the two answers disagree on a file, the verdict is one per-file question to the index
itself — does that file reach that change (`affected -f <file>`) — so every added or dropped file
is confirmed or refuted instead of assumed.

S8. An empty reach is a fact about the graph, never a claim about the repository. When the graph
attributes no test to a non-empty change, the answer says so and states how many test files the
repository declares for that runner — a count read from git, which needs no graph. For a runner the
table marks `batched` (it cannot be told "run this file": cargo, go), the map answers with that
runner's own targets and marks the widening; `run_tests` never runs a widened set on its own, because
an unattributed change is not a suite result.

S9. `depth` means the same in both halves: the file graph receives it too, so a test beyond the graph's
own default is not silently missing from an answer that claims to list what reaches the change.

## Tasks

| ID | Specs | Route | Evidence |
| --- | --- | --- | --- |
| T1 | S1, S2, S3 | one impact traversal yielding reached files and names; the `affected` path deleted | `lib/codegraph-changed-tests.js` |
| T2 | S1 | runner-aware classification: the table decides, whole-table union when no runner is identified | `lib/test-runner-detect.js` (`looksLikeTest`) |
| T3 | S4, S2 | `run_tests` render names the command per target; `depth` wording follows the unified meaning | `lib/test-run-tests.js`, `lib/codegraph-native-tools.js` |
| T4 | S5 | schema/handler parity: `refresh` declared, the map's detection reused so one call reads the manifests once | `lib/test-run-tests.js`, `lib/codegraph-native-tools.js` |
| T5 | S6 | code-map rows: six tools, no hand-written count | `docs/codebase/code-map.md` |
| T6 | S7 | differential matrix old base vs this branch over the nine real projects | L8, L9, L11 |
| T6b | S7 | every delta judged by one per-file question to the index | L9 |
| T7 | S8, S9 | attribution state, runner-own targets for a batched runner, one depth for both halves | L12 |

Commits, in order: `0065e5b` (T1, T2), `8f753a1` (T3, T4), `ac1c134` (T5), `2d4a941` (T6's
finding: the union, and the reverted weak-shape rule), then T7 below.

## Log

L12 (user, verbatim): "bien, entonces hay que resolverlo, esto es solo de rust u otros lenguajes
tambien? recuerda dienar solucion general, a la raiz del problema, no un parche puntual" — and the gap
itself, isolated (Node `execFile`, no shell, no rtk rewrite): in `rtk` the index says `src/lib.rs` is
"used by 2 files" and a test file "has no other indexed file depending on it", because `tests/**` are
separate crates importing `[lib] name` and the index does not map that name. So the graph attributes
nothing, and the tool published that absence as "No test file reaches those changes". Not Rust-only:
Go's depth cap hides 90 of 477 reached tests (engram), and any ecosystem whose tests name code by module
(C#, Java, Swift) shares the missing-edge shape. Fixed generally: attribution state, a target count read
from git, the runner's own targets for a `batched` runner, and `-d depth` passed to the file graph.
Measured after: rtk answers 77 runner targets marked as a widening and `run_tests` refuses to run them
(`reason: 'unattributed'`); sentinel stays attributed with 10 files; odd-worktree keeps 5 and 5.

L1 (user, verbatim): "quiero que revices y pruebes en este y otros proyectos /home/jona/dev/projects
(puedes crear worktree temporales con cambios y luego borralos) las tools de check_test y run_test,
me dices igual que definen esas tools, sus descripcs y paramentro y que dicen tus reglas sobre cuando
usarlas"

L2 (user, verbatim): "igual revisalas contrasata manual, revisa que su resultado es correcto"

L3 (user, verbatim): "o sea, debe ser un arreglo general recuerda, enteder la raiz, no un parche especifico"

L4 (user, verbatim): "adelante, recuerda testearlo en proyectos realez para asegurar que lo funcional
siga asi y lo que fallo se arreglara, ademas de verificar que sus respuestas sean correctas"

L5 (evidence, this session): `AFFECTED_ARGS` in `lib/codegraph-changed-tests.js` never passed `-f`;
`codegraph affected -q --stdin` on `lib/codegraph-changed-tests.js` answers that file itself while
`-f 'tools/*.test.js'` answers five test files; `run_tests` then reported "No test file reaches those
changes; nothing was run". `affected -f '*'` and `-f '**'` still echo the input, so no outside
configuration can recover the loss.

L6 (evidence, this session): `codegraph impact -j` returns `filePath` on every affected node,
including nodes in test files, so the package can compute the reached files itself and classify them
with its own table.

L7 (implementation, this session): the map now walks one traversal — `node -f <file> --symbols-only`
then `impact <symbol> -f <file> -d <depth> -j` over the symbols a changed line touched — and reads
the reached files off each node's `filePath`. `AFFECTED_ARGS` and the index's test heuristic are
gone. `looksLikeTest` in `lib/test-runner-detect.js` is the whole-table fallback for a project whose
runner is not identified. RED first: the new map and run cases failed on their new expectations, then
passed. `npm test`: 5916 tests, 5910 pass, 0 fail, 5 skipped.

L9 (differential, this session): the full matrix — 25 pairs, none identical — showed the first design
was WRONG in the direction that matters: replacing the index's file graph with a symbol-only
traversal narrowed every answer (gentle-shell 571 → 312 for one file, sentinel 10 → 9, raguard 14 →
14 after the polyglot fix but 6 before it). A test-selection tool may widen, never narrow. The reach
is their union now, classified once by the table: after it, the only files the map drops are the
misclassified source modules the defect was about, and every other project answers what it answered
before.

L11 (delivery, this session): on the real checkout, `changed_tests({files:['lib/test-runner-detect.js']})`
answers the five reaching test files with their selected cases, and `run_tests` on the same change runs
them: 5 files, 5 pass, each line naming the command it ran. The same pair on `lib/codegraph-changed-tests.js`
went from "the file itself, nothing run" to the five real test files. Full suite on the final HEAD:
5922 tests, 5916 pass, 0 fail, 5 skipped.

L10 (differential, this session): a second attempt — counting a shape that matches only through a
parent directory (`tests/`, `test/`) for a runner the project declares — was reverted after it
dropped nine real tests in gentle-shell (`tests/devbinary/*.devtest.ts`,
`tests/maintainer/*.maintest.ts`, `tests/crosslane/cross-lane.mjs`), whose suite names its files
with suffixes the table does not know. The map errs wide; `run_tests` still narrows with the
project's own runner before it runs anything.

L8 (differential, this session): the first matrix (base commit vs this branch, nine projects,
21 differences) caught two regressions the unit tests could not: (a) `raguard` holds `apps/api`
(Python) beside `apps/web` (TSX), and classifying with ONE detected runner (`pytest`, from
`pyproject.toml`) dropped every `.test.tsx` — so the map now classifies per file with the whole
table; (b) `impact -j` states the queried definition in `definitions[].definition` beside
`affected[]`, and reading only `affected` lost the symbol's own name, which turned a case-filtered
run into a whole-file run. Both fixed with a test that failed first. `npm test` after the fix:
5918 tests, 5912 pass, 0 fail, 5 skipped.
