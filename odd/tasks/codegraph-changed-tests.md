# codegraph-changed-tests

A sixth native tool, `changed_tests`: it reads the diff itself and answers the test files a change
reaches, refined to the test **cases** that reach it. Package: pi-odd-worktree. Branch:
explore/affected-transitivity (base main@05559d8).

## Specs

S1. The tool and its input. User: "podríamos crear una nueva tool para este plugin que lo que haga
sea devolver el listado de test transtivos de los cambios de un file? o sea recibe de parametro
file o lista de files, si deja vacio calcula de todo el diff (todos los archivos cambiodos), y
debuevle todos los test transtiivos de esos cambios (claro que si son todos los archivos muchos se
repetiran, no se deben poner duplicados)."

S2. Granularity is the case, not the file. User: "o sea no no devuelve el archivo de test sino los
test especificos que los cambios afectan (claro dice el archiv de file pero con el lista de los test
especificos que involucra, no solo el archvi) si involucra a todos los test del archvio ahi si se
deja como el test file completo" and "y consideranro el cambio puntial para lo de .ts y .js que
dijimos". Both languages: the case map must read `.ts` and `.js` test files.

S3. A test file inside the diff is attributed by its own changed lines, not wholesale. User: "si el
archivo de test esta en el diff porque dices correr el archvio completo, no seria ahi sumar solo los
test que cambiaron?"

S4. No test-to-test edge. User: "si cambio un test es mas facil sus diffs, ahi no tiene test
transtivios como lo de funciones, pues ahi un test no llama a otro test, sino que es solo ese test
que cambio el que se reporta". The only shared edges inside a test file are helper/hook/constant to
case, never case to case.

S5. Cross-language check, read-only. User: "podrias de forma aislada tras implementar probar en
otros proyecto de otro lenguaje /home/jona/dev/projects, /home/jona/dev/projects/reviewgraph ese
esta en rust por ejemplo (con worktrees o aislado para no modificar nada), solo como
comprobacion/ prueba extra, no es un test como tal".

S6. Inherited and binding from `odd/tasks/codegraph-affected.md` and the package's invariants: no
tool description, snippet or guideline names the backend; each role text is an ordered workflow
inside its byte ceiling; a path the index does not know is answered by the degradation ladder, never
by silence; a failed run is one plain sentence, never a throw.

## Tasks

- T1 (S2, S4) `lib/codegraph-case-map.js`: the pure case parser, with its fixture suite (10 tests). Commit: 1334aae.
- T2 (S1, S2, S3) `lib/codegraph-changed-tests.js`: bounded git seam, changed symbols, attribution, collapse, with its seam suite (13 tests). Commit: 3fc1291.
- T3 (S1, S2, S6) Registration: the sixth definition in `lib/codegraph-native-tools.js`, `NATIVE_TOOLS` in `lib/codegraph-rules.js`, the card row, and the six suites that enumerate the tools. Commit: 9fdafaf.
- T4 (S1, S6) Role texts: the step that reaches the orchestrator, the worker and verify, inside their byte ceilings (orchestrator 1,291 B). Commit: 9fdafaf.
- T5 (S2, S6) Docs: `docs/reference.md`, `docs/codebase/invariants.md`, `docs/codebase/code-map.md`. Commit: 9cd7eb6.
- T6 (S5) Cross-language probe on an isolated clone of reviewgraph in `/tmp` (55 Rust files, 2,715 nodes): one changed line in `crates/core/src/catalog.rs` answered the 22 Rust test files in one call, every one of them `(all)`. The probe found one defect: a `#[test]` attribute was read as a case site and counted as unresolved, which commit 45c65a6 fixed. Commit: 45c65a6.
- T7 Full suite (`npm test`) on the final tree, after the depth knob: 5,796 tests, 5,790 pass, 0 fail, 5 skipped, 1 todo, exit 0. Commit: 16c9904.

## Log

L1. User: "podríamos crear una nueva tool para este plugin que lo que haga sea devolver el listado de
test transtivos de los cambios de un file? o sea recibe de parametro file o lista de files, si deja
vacio calcula de todo el diff (todos los archivos cambiodos), y debuevle todos los test transtiivos
de esos cambios (claro que si son todos los archivos muchos se repetiran, no se deben poner
duplicados)."

L2. User: "o sea no no devuelve el archivo de test sino los test especificos que los cambios afectan
(claro dice el archiv de file pero con el lista de los test especificos que involucra, no solo el
archvi) si involucra a todos los test del archvio ahi si se deja como el test file completo" and "y
consideranro el cambio puntial para lo de .ts y .js que dijimos".

L3. User: "si el archivo de test esta en el diff porque dices correr el archvio completo, no seria ahi
sumar solo los test que cambiaron?" — accepted; the case is attributed by its own changed lines.

L4. User: "si cambio un test es mas facil sus diffs, ahi no tiene test transtivios como lo de
funciones, pues ahi un test no llama a otro test, sino que es solo ese test que cambio el que se
reporta".

L5. Measured before designing, in this worktree: `codegraph affected lib/codegraph-rules.js` answers
eight test files in one call; `codegraph node -f <file> --symbols-only` answers a line-to-symbol map
in both `.js` and `.ts`; `codegraph impact <symbol> -f <file> -d 5 -j` answers `affected[]` nodes
with `kind`, `name`, `filePath`, `startLine`, and a `filteredOut` flag that turns true when `-f`
matched nothing. A parser prototype over `tools/shell-api/api.test.ts` mapped 5 of 12 cases to
`shellApi` with their descriptions, which is the shape S2 asks for.

L6. Decision recorded: the case refinement is heuristic and always degrades to the file with a
marker, never to an empty answer; `cases: false` restores the file-only answer.

L7. Implementation measured on this worktree: a changed line inside `isShellApi` in `lib/shell-api/api.ts` answered
`tools/shell-api/api.test.ts` with three named cases (:148, :267, :376) and every other reached file as `(all)` —
the `.ts` case refinement the user asked for. `lib/codegraph-case-map.js` 11 tests, `lib/codegraph-changed-tests.js`
13 tests, and the six suites that enumerate the tools 283 tests, all green.

L8. The cross-language probe (S5) ran on a clone in `/tmp`, never on the user's checkout: the reviewgraph tree was
left untouched and the clone was removed afterwards.

L9. Manual check against the user's own drawing (function_a modified: function_b, function_c, then function_d, with
four tests under them and a fifth that shares no edge), plus two control chains. At the default depth the answer was
`Test 1, Test 2, Test 3, Test 4, Chain 5` — every test that reaches `function_a`, and the unrelated `Test 5` absent.
The six-level control chain was absent too, so the boundary is five levels; `depth: 8` returned it. Commit 856d202
makes that boundary a knob, keeping 5 as the default the user asked for.

L10. The fixture used for L9 was committed only to be diffed against and then removed from the branch history; the
tree is clean and the branch holds the feature and the depth fix alone.

L11. User decided `affected_tests` is redundant and must go with no legacy, and asked for the three prompts that
named it to use `changed_tests` instead, plus a separate mention of `run_tests` for running the tests of a change.
Measured first, on this worktree: `affected_tests({files})` and `changed_tests({files, cases:false})` answer the same
list in the same time (96-110 ms warm, 9 files; 5 files; 0 files), so nothing is lost. `changed_tests({files})` with
cases costs 3.4-3.8 s on a wide impact set, and the user judged that detail to be the tool's whole point, so the
description carries no `cases: false` clause.

L12. Retired: lib/codegraph-affected.js and its suite deleted, the tool definition and handler gone, the name removed
from NATIVE_TOOLS, the agent overlay, the card preview and the fixtures. `affected_tests` stays in OWNED_TOOLS as
`RETIRED_AFFECTED_TOOL`, so an overlay an earlier version wrote is still cleaned. `run_tests` took its place in
NATIVE_TOOLS, which is what lets a role text name it at all. Each prompt gained one numbered step rather than a free
paragraph: the gate drops a numbered step naming a tool the session does not hold, and would keep a paragraph, so a
free sentence leaked `run_tests` into an explore-only session (the rules suite now pins that). The run shape became
automatic in the same pass: no `mode`, one process per file, filtered to the selected cases in that process.

L13. Full suite after the retirement: 5,825 tests, 5,819 pass, 0 fail, 5 skipped, 1 todo, exit 0. The eight tests the
deleted suite carried are exactly the difference from the 5,833 before it.
