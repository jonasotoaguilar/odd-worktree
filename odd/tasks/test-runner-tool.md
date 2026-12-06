# test-runner-tool

A seventh tool, `run_tests`: it asks `changed_tests` which tests a change reaches and runs exactly those,
with the project's own runner detected once and cached. Package: pi-odd-worktree. Branch:
explore/affected-transitivity (base main@05559d8).

## Specs

S1. The tool and what it composes. User: "ahora tengo otra idea, que sea otra tool la para ejecutar esos
test, una tool como run_test, que lo que haga sea usar esta funcion para obtener test transtivivos y
luego los ejecuta, solo esos test obtengidos." and "lo que hace es obtener usar la de obtener test
transtivios y luego ejecuta solo esos test".

S2. One runner per project, detected once and remembered. User: "aqui igual hay que ver lo de testing si
hay alguna manera de obtener el motor de testing de cada proyecto, el comando que usa para ejecutar los
test, si necesatiariamos algo para identificarlo segun el lenguaje/framework, y guarda es motor/comando
de testing por proyecto (que baste con buscarlo/identificarlo una vez y se guarda asociado al proyecto,
luego se reutiliza a menos que falle, ahi se busca denuevo por fallla porque cambio o algo, si no se
identifica se marca como para que tool arroje error al usar algo como error no identidifaco)."

S3. Exact cases when the runner can filter, files otherwise. User: "necesitamos reconocerlo y configurar
el comando para ejecutar los test individuales exactos (no por archivo ni suite completa, sino exacto)
quizas podria ser los test individuales por archivo pero ejecutar los de todos los archivos en parelolo
y agrupar, ahi nose que sea mejor, depende del motor quizas que limites tenga".

S4. Real-project proof. User: "bien, implementala luego pruebala en con ejemplos reales de proyecto como
lo hismos con la otra tool".

S5. Inherited and binding: `changed_tests`'s own contract (S1-S4 of `odd/tasks/codegraph-changed-tests.md`),
no tool description names the backend, a failed run is one plain sentence and never a throw, and the
orchestrator text stays inside its 1,300 B ceiling (it has 9 B free, so this tool reaches the model
through its own description and guideline, not through a new step).

## Tasks

- T1 (S2) `lib/test-runner-detect.js`: manifests to a runner spec, with its fingerprint. Commit: pending.
- T2 (S2) `lib/test-runner-cache.js`: the per-project record, read and written once. Commit: pending.
- T3 (S1, S3) `lib/test-run-tests.js`: changed_tests to argv to a parallel run to one report. Commit: pending.
- T4 (S1, S5) Registration, the overlay sets, and the suites that enumerate tools. Commit: pending.
- T5 Docs: `docs/reference.md`, `docs/codebase/{invariants,code-map}.md`. Commit: pending.
- T6 (S4) Real-project proof: this repository (node:test) and an isolated Rust clone (cargo). Commit: none.
- T7 Full suite and the work-unit commits. Commit: pending.

## Log

L1. User: "ahora tengo otra idea, que sea otra tool la para ejecutar esos test, una tool como run_test,
que lo que haga sea usar esta funcion para obtener test transtivivos y luego los ejecuta, solo esos test
obtengidos." Plus S2 and S3 in the same message, and "bien, implementala luego pruebala en con ejemplos
reales de proyecto como lo hismos con la otra tool."

L2. Decisions taken from the design the user approved by saying "implementala": the name is `run_tests`;
the default execution mode is one process per test file in parallel (measured in this repository: 8 cases
run in 95 ms, so per-case processes rarely pay); the cache lives at `<git-common-dir>/gentle-ai/test-runner.json`
(shared by every worktree of the clone, never committed) with the agent directory as the fallback outside git.

L3. Measured before designing: `package.json#scripts.test` here is `node --test tools/*.test.js`; adding a
file list to it is impossible, so the runner table builds its own argv and uses the manifest only as the
signal. `node --test --test-name-pattern=<title>` filters one case, and the pattern is a regex over the
composed `suite title` name, so a title is escaped before it travels.
