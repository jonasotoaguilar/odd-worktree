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

- T1 (S2) `lib/test-runner-detect.js`: manifests to a runner spec, with its fingerprint (9 tests). Commit: bba8dc8.
- T2 (S2) `lib/test-runner-cache.js`: the per-project record, read and written once (8 tests). Commit: bba8dc8.
- T3 (S1, S3) `lib/test-run-tests.js`: changed_tests to argv to a parallel run to one report (16 tests). Commit: 2370960 and 1eac50d.
- T4 (S1, S5) Registration, the overlay sets, and the suites that enumerate tools. Commit: 0f00b15.
- T5 Docs: `docs/codebase/{invariants,code-map}.md` (the orchestrator text is at its ceiling, so the tool reaches the model through its own description). Commit: c33f1b9.
- T6 (S4) Real-project proof: this repository answered `node-test` from `package.json#scripts.test` and ran the one test file a change reached; an isolated clone of reviewgraph answered `cargo` from `Cargo.toml` and ran its 22 test targets. Commit: none.
- T7 Full suite (`npm test`) on the final tree: 5,830 tests, 5,824 pass, 0 fail, 5 skipped, 1 todo, exit 0. Commit: 5fa1d29.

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

L4. Measured on the real Rust clone (S4): 22 `cargo test --test <target>` processes took 95-123 s, because every
invocation pays cargo's own check again; batching them into one `cargo test --test a --test b ...` took 70 s cold and
65 s warm, which is the floor of running 22 Rust test binaries. The node side is not affected: this repository's test
file answered in about a second.

L5. Two defects the real runs found, both fixed with a regression test: `affected` can answer a source file whose name
merely contains `test` (the index classifies it as a test file), so the run now keeps only the shapes its runner calls a
test; and `run_tests` never defaulted the git seam used to locate the runner record, so nothing was ever written.

L6. User: "debe cubrir la gran mayoria, son varios, muchos lenguajes." The six-row detector became a table of 28
runners (JavaScript and TypeScript, Python, Rust, Go, the JVM, .NET, Ruby, PHP, Elixir, Swift, Dart, Lua, Perl,
OCaml, R, Solidity, and the build systems that name a target rather than a file), each row owning its argv for one
file and for one exact case, and `null` where a runner has no case to name. Commit f06d121.

L7. Verified by reading five real trees under /home/jona/dev/projects: odd-worktree answers node-test from
package.json#scripts.test, reviewgraph and sentinel answer cargo from Cargo.toml, raguard answers pytest from
pyproject.toml even though it also carries a package.json, and gentle-shell declares a runner of its own
(`node scripts/run-test-suite.mjs`), which is now carried in the unidentified answer as its remedy.

L8. Full suite after the table: 5,833 tests, 5,827 pass, 0 fail, 5 skipped, 1 todo, exit 0.

L9. User asked what `mode` means, and judged `runner` and `refresh` unnecessary. `refresh` was removed: the record
now carries `version: 2`, so a record an older table wrote is never reused, and a changed fingerprint or a broken
run still re-detects — three automatic routes, no parameter. `runner` stays, because a polyglot checkout (raguard
answers pytest while its JS side needs vitest) and a project with a script of its own (gentle-shell) have no other
way in; it is one schema field and no new code. Commit 034e3b3.

L10. Final suite after the parameter change: 5,833 tests, 5,827 pass, 0 fail, 5 skipped, 1 todo, exit 0.
