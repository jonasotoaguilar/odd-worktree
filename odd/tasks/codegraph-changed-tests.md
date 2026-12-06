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

- T1 (S2, S4) `lib/codegraph-case-map.js`: the pure case parser, with its fixture suite. Commit: pending.
- T2 (S1, S2, S3) `lib/codegraph-changed-tests.js`: bounded git seam, changed symbols, attribution, collapse, with its seam suite. Commit: pending.
- T3 (S1, S2, S6) Registration: the sixth definition in `lib/codegraph-native-tools.js`, `NATIVE_TOOLS` in `lib/codegraph-rules.js`, the card row, and the six suites that enumerate the tools. Commit: pending.
- T4 (S1, S6) Role texts: the step that reaches the orchestrator, the worker and verify, inside their byte ceilings. Commit: pending.
- T5 (S2, S6) Docs: `docs/reference.md`, `docs/codebase/invariants.md`, `docs/codebase/code-map.md`. Commit: pending.
- T6 (S5) Read-only cross-language probe on `/home/jona/dev/projects/reviewgraph` (Rust). Commit: none.
- T7 Full suite (`npm test`) and the work-unit commits. Commit: pending.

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
