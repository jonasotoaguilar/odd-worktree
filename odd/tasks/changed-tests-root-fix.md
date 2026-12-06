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

S10. A project is not one runner. The runner of a FILE is the one declared by the nearest directory at or above
it, up to the project root: one repository can hold a pytest backend beside a vitest frontend, a Cargo workspace
of crates, or a Go module beside a Node tool, and each of those runs its own tests its own way. A unit therefore
carries its runner AND its working directory, and a run executes each unit's targets from that directory with
that runner. A directory whose manifest names no runner this table drives falls through to its parent.

S11. A change in a language this package has no runner for is answered as exactly that — "no test runner is
implemented for <language> in this package" naming the language and the file — and never as "no test reaches
this change". The two facts have different remedies and are never the same sentence. A manifest that names an
ecosystem the table has no row for (a `meson.build` with tests) is `unsupported` too, never a crash and never a
guess.

S12. Where an ecosystem can state its own test→source graph, that graph is asked instead of inferred, because for
those languages a file graph is the wrong granularity: a Go test compiles inside its package, so any change in
the package can reach it whatever its imports name, and a Rust test target lives in its crate. `go list -e -json
-test ./...` answers with each test binary's whole dependency set; `cargo metadata --no-deps` answers with each
package's test targets and its path dependencies. Both are one more widening of the reach, run from the unit's
own directory; where a toolchain enumerated a unit's targets, that enumeration is also what keeps a helper out
(`tests/common/mod.rs`, `src/test_util.rs`), since the toolchain never runs one. A toolchain that cannot answer
is counted as a gap in the answer, never read as "nothing reaches".

S13. A runner that collected nothing ran nothing: pytest's documented exit code 5 is a skip, not a failure, so
a helper beside the suite is never reported as a broken test.

S14. A dependency the index can express lives inside one language. An import does not cross from TypeScript to
Python, so a reached file in another language is the symbol graph matching a name — a false positive — and is
dropped.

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
| T8 | S10, S11 | per-file unit (nearest manifest, own directory) and the language table, unsupported named | `lib/test-units.js`, `lib/test-languages.js` |
| T9 | S12 | the ecosystem's own graph: `go list`, `cargo metadata`, per unit | `lib/test-unit-graph.js` |
| T10 | S10, S11 | the map and the run carry units: reach unioned with the toolchain's, each unit run from its own directory with its own runner, unsupported answered before an empty reach | `lib/codegraph-changed-tests.js`, `lib/test-run-tests.js` |
| T11 | S13, S14 | collected-nothing is a skip; a cross-language reached file is dropped | `lib/test-run-tests.js`, `lib/codegraph-changed-tests.js` |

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

L13 (user, this session, verbatim): "Igual viste ejemplo de rust y demas, pero hay que probar para todos los
lenguajes contemplatos, todo…" — the Rust hole was one instance: the question is whether every language the
table names is covered end to end, not whether one language works.

L14 (research, official docs, four scopes): of the 28 runners, only two can state a test→source graph of their
own — Go (\`go list -deps -test\`, "exactly how test binaries are constructed") and Cargo (\`cargo metadata\`, test
targets plus path dependencies). Everything else is a name or glob filter (surefire \`-Dtest\`, gradle \`--tests\`,
rspec \`file:line\`, phpunit \`--filter\`, mix \`file:line\`, busted \`--filter\` as a Lua pattern, prove \`.t\`, dune
\`@runtest\`, testthat \`test_file\`, \`dotnet --filter FullyQualifiedName~\`). jest \`--findRelatedTests\` and vitest
\`related\` exist but are the project's own static resolver, and vitest documents the limit: static imports only,
dynamic ones missed. So the design conclusion is: ask the ecosystem where it can answer, and never pretend a
name filter is a graph.

L15 (measured, this session): \`go list\` on engram answers 461 test files for a change in
\`internal/store/runner.go\`; the index's file graph answered 395 at depth 5 and 401 at every depth from 8 to 100
— its cap is not the cause, it simply has no edge from a package's non-test files to the test files beside them.
With the provider the same change answers 462 (461 plus one index widening), 0 missing. Rust: sentinel 8 = 8
exact and reviewgraph 39 = 39 exact, where the index alone could not map \`[lib] name\` at all.

L16 (measured, this session): the first run of the unit design answered \`apps/web/src/api/chat.ts\` with
\`apps/api/tests/integration/test_chat_release_gates.py\` among its tests — a TypeScript file reaching a Python
test, which no import can express. It was the index matching the symbol name \`chat\`. S14 drops it: 8 targets
became 7, and every remaining one is TypeScript.

L17 (measured, this session): before S12's enumeration was trusted for the unit it covers, the same Rust answer
carried \`src/test_util.rs\` and \`tests/common/mod.rs\` — helpers the toolchain compiles into other targets and never
runs. Trusting the enclosure for its own unit removed both: sentinel 10 → 8, reviewgraph unchanged at 39.

L18 (measured, this session — the toolchain sweep, every row of the table): one tiny real project per runner, and
the argv the tool's own `commandsFor` builds, executed by the toolchain. All 28 rows pass except the one limit
written below: node-test, bun, deno, jest, vitest, mocha, ava, playwright, pytest, go-test, cargo, maven, gradle,
sbt, dotnet, rspec, phpunit, mix, swift, dart, busted, prove, dune, bazel, forge-test, testthat — and unittest,
which no manifest can declare and is therefore reachable only by naming the runner.
Toolchains installed for this, user-space and without sudo: maven 3.10.2 and gradle 9.9.3 and sbt 2.1.2 and
r-base/r-testthat (mise), bazel 9.3.3 (mise), forge 1.10.1 (foundryup), jest/vitest/mocha/ava/playwright
(npm), dotnet SDK 9.0.321 (dotnet-install.sh), php 8.5.8 + phpunit 11 (static-php + composer), busted 2.3.0
(luarocks built from source), dune 3.25.0 (bootstrapped from source with the OCaml already present), swift
6.0.3 (official tarball, with two library sonames symlinked for this distro).

L19 (defect the sweep found, S16): `testthat::test_file("<f>")` alone does not load a package, so a real R
package's test failed with `could not find function "rate"` — a red test that was really a missing environment.
The row now loads the package when a DESCRIPTION is present and runs exactly the same file; a plain script
project is unchanged.

L20 (limit, not fixed, stated instead): `ctest` runs where its test set is configured. A CMake project that
builds out of source keeps its `CTestTestfile.cmake` in `build/`, and this package does not guess a build
directory. From the unit directory such a project answers "No tests were found!!!" while exiting 0 — which S13
reports as SKIP, never as a passing suite. Configured in place (`cmake .`), the same row passes.

## Delivery

This feature is 1836 authored changed lines across 14 commits on `fix/changed-tests-reachability` (lock files
excluded), so it is past one reviewable slice. The boundary, in the order the commits already have:

| Slice | Commits | Lines | What it makes true |
| --- | --- | --- | --- |
| 1. the map decides per file | `0065e5b`, `8f753a1`, `ac1c134`, `2d4a941`, `a7ef8fd` | ~500 | the runner table owns "what is a test"; the reach is the union; `run_tests` states its argv |
| 2. an empty reach says why | `deac5d1` | 140 | attribution state, the declared count, a batched runner answering its own targets |
| 3. a unit per file | `493b89b`, `5577bd4` | 530 | S10/S11 (nearest manifest, language table) and S12 (go list, cargo metadata) |
| 4. the map and the run carry units | `cce13df`, `2fd3f38`, `e865e38` | 412 | S10/S12/S14 wiring, per-unit cwd and runner, the docs |
| 5. what a real toolchain proved | `5a950b8`, `4f4be18` | 172 | S13/S15/S16 and the sweep record |

Slices 3 and 4 are the pair that must be read together: the modules slice adds the readers, and the wiring
slice is what makes every answer use them. Publishing as a chain is the shape; the chain itself is the user's
call.

L21 (user, this session, verbatim): "igual sino no tien test que o fueron prubas aparte de los test dejasl documetnado
igual" — the manual verification is a deliverable too: it has to live in the repository, not only in this session.

L22: the sweep is now `docs/verification/toolchain-sweep.js` (self-contained: it writes its own throwaway
projects under the system temp directory, runs the tool's own `unitOf` and `commandsFor`, and reports a missing
toolchain as `missing`, never as a pass). `docs/reference.md` states what the suite cannot prove, the rows it
covers, and the three facts it settled: `unittest` is reachable only by naming the runner, `ctest` needs its
test set configured where it runs (SKIP otherwise), and `playwright` needs its browsers installed first. It is
not part of `npm test`, because a test may not spawn a real toolchain.
