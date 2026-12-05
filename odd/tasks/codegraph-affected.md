# codegraph-affected

Add `affected` as a fifth CodeGraph tool, wired into the workflow of orchestrator, worker and verify,
and remove the upstream `codegraph` tool surface this package still observes although that tool no
longer exists. Package: pi-odd-worktree. Branch: feat/codegraph-affected (base main@1f6289e).

## Specs

S1. The tool, its roles and how the prompts carry it. User: "implementemos esa nueva tool, que seria
para orchestrator, worker y verify, habria que agregarla a su pormpt (siguiendo reglas y conexto no
meter asi de la nada, ajustar la redaccion, pasos o paso nuevos, que quede bien redactado y para llm
como lo esta actualmente y como un workflows y usando la terminologia base y ajustado siguiendo su
workflow y reglas base, igua lrevisa que este bien eso)".

S2. What it is for, and how it differs from `impact_of`. User: "recuerdo que se recomendo para worker y
verify, para que la usarian? en que paso, diferencia con impact". Answer recorded in the log: `affected`
takes changed source files and returns the test files that reach them; `impact_of` takes a symbol and
returns what it reaches.

S3. Remove the deprecated surface, not keep it as legacy. User: "ademas de corregir y sacar eso de las
tools nativas de codegraph de gentle-shell que upstream depreco, no dejarlo legacy".

S4. Inherited and binding: the native `codegraph` tool with `query`/`explore` operations no longer
exists. User, in `odd/tasks/codegraph-mcp-only.md` S1: "explore ya no es como antes que decia del uso de
codegraph se elimino por completo, hay que ajustarlo, ahora en todos la unica tool de codegraph es mcp,
ya no existe query o explore hay que ajustarlo en orchestrar prompt y demas".

S5. Inherited and binding from `odd/tasks/codegraph-more-tools.md` (S7, S23, S25): a role text is an
ordered workflow, never a description of what a tool does; no role text names `codemode`; no prohibition
sentence in a role text; each role text stays inside its byte ceiling and keeps the heading
`## Code exploration`; `agents/*.md` are managed assets and are never edited, tool availability reaches
the agents through `tools.json`.

S6. Order of delivery. User: "pero primero la pr y merge del ajuste a odd worktrees, luego de eso sigues
con esto nuevo de codegraph." That PR is #262, merged as 1f6289e.

## Tasks

- T1 (S1, S2) `affected` as a native tool: its declaration, the CLI runner behind it, registration and
  the `tools.json` overlay for the three roles. Commit: pending.
- T2 (S1) Orchestrator text: one more step in the existing ordered workflow, inside 1,300 B.
  Commit: pending.
- T3 (S1) Worker text: the step that picks the focused tests before handing off. Commit: pending.
- T4 (S1) Verify text: the step that chooses the evidence commands. Commit: pending.
- T5 (S3, S4) Remove the dead `codegraph` surface: `NATIVE_CODEGRAPH_TOOL`, `SEARCH_OPERATIONS`, the
  observed native `init` (`initHookDecision`, `isNativeInitResult`, `syncAfterNativeInit`,
  `postInitSyncNotice`) and the card rows that draw `codegraph · <tool>`. Commit: pending.
- T6 (S3) Docs and invariants for both changes. Commit: pending.
- T7 Full suite, affected-suite runs and the work-unit commits. Commit: pending.

## Log

L1. User: "implementemos esa nueva tool, que seria para orchestrator, worker y verify, habria que
agregarla a su pormpt (siguiendo reglas y conexto no meter asi de la nada, ajustar la redaccion, pasos o
paso nuevos, que quede bien redactado y para llm como lo esta actualmente y como un workflows y usando la
terminologia base y ajustado siguiendo su workflow y reglas base, igua lrevisa que este bien eso)" and
"ademas de corregir y sacar eso de las tools nativas de codegraph de gentle-shell que upstream depreco,
no dejarlo legacy", with the order "pero primero la pr y merge del ajuste a odd worktrees, luego de eso
sigues con esto nuevo de codegraph".

L2. Deferral this unit closes, `odd/tasks/codegraph-more-tools.md` L4(c): "`codegraph affected` for
verify and the judges (their rule allows only commands the parent authorized)". Closed by S1 (the tool
reaches the three roles named there) and by S3 (a tool, not a CLI command, so the verify agent's
command-authorization rule does not decide it). The judges are out of scope: the user named orchestrator,
worker and verify.

L3. Measured on this repository before designing (222 test files, `codegraph` 1.6.5): one changed file
(`lib/codegraph-session.js`) returns `tools/codegraph-session.test.js` in 145 ms; a shared file
(`lib/worktree-git.js`) returns 21 test files; the six commits before the measurement returned 28. The
branch that produced PR #262 changed four source files and returned exactly the three test files that
had to be run. The earlier worry in L4(c) that the answer is too wide does not hold at this size.

L4. `affected` is CLI only, never an MCP tool: `codegraph affected [options] [files...]`, with
`--stdin` (one path per line), `-q` (paths only), `-j` (JSON: `changedFiles`, `affectedTests`,
`totalDependentsTraversed`), `-d <depth>` (default 5), `-f <glob>` and `--cross-tier`. It takes the file
list from its caller and never computes a diff of its own: with no arguments it answers "No files
provided. Use file arguments or --stdin." Its input is `git diff --name-only`.

L5. User approved the role audits: "bien, implementa todos esos cmabios a sus prompt." Apply the six
named variants only. `affected_tests` helps the orchestrator select unclear focused checks, helps a
worker report a gap in planned checks, and helps verify find existing tests to read for a spec-derived
probe. Explore, fix and judge keep navigation tied to the handoff, finding and regression hypothesis
respectively. Leave the generic variant unchanged in this prompt revision. The new role assertion failed
before the copy changes. The focused prompt and native-tool suites passed 78/78 afterward; `npm test`
exited 0 with 4,897 passing, 5 skipped and 1 existing TODO.
