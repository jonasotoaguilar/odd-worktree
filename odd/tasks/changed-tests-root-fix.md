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

S2. The reached files and the reached cases come from ONE traversal, so they cannot disagree, and
`depth` governs both. Evidence: before this feature `affected` answered the files and
`impact -j` answered the case names, at different depths; `depth: 1` changed nothing about the
file list.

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
to run.

## Tasks

| ID | Specs | Route | Evidence |
| --- | --- | --- | --- |
| T1 | S1, S2, S3 | one impact traversal yielding reached files and names; the `affected` path deleted | `lib/codegraph-changed-tests.js` |
| T2 | S1 | runner-aware classification: the table decides, whole-table union when no runner is identified | `lib/test-runner-detect.js` (`looksLikeTest`) |
| T3 | S4, S2 | `run_tests` render names the command per target; `depth` wording follows the unified meaning | `lib/test-run-tests.js`, `lib/codegraph-native-tools.js` |
| T4 | S5 | schema/handler parity: `refresh` declared, the map's detection reused so one call reads the manifests once | `lib/test-run-tests.js`, `lib/codegraph-native-tools.js` |
| T5 | S6 | code-map rows: six tools, no hand-written count | `docs/codebase/code-map.md` |
| T6 | S7 | differential matrix old base vs this branch over the nine real projects | this document, L8 |

## Log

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

L8 (differential, this session): the first matrix (base commit vs this branch, nine projects,
21 differences) caught two regressions the unit tests could not: (a) `raguard` holds `apps/api`
(Python) beside `apps/web` (TSX), and classifying with ONE detected runner (`pytest`, from
`pyproject.toml`) dropped every `.test.tsx` — so the map now classifies per file with the whole
table; (b) `impact -j` states the queried definition in `definitions[].definition` beside
`affected[]`, and reading only `affected` lost the symbol's own name, which turned a case-filtered
run into a whole-file run. Both fixed with a test that failed first. `npm test` after the fix:
5918 tests, 5912 pass, 0 fail, 5 skipped.
