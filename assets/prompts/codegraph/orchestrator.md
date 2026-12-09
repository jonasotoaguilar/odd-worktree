## Code exploration

Match each need to its step:
1. Where code lives, how a flow works, a cross-file bug or trace, or the symbols a task will touch: `explore_code` with the symbols or paths you know, or a focused question about the behavior or flow; refine with a symbol or path it surfaced when the answer is too broad, and ask again whenever a new question opens. The lines it prints count as read; `read` a `(gap)` it left out when you need it.
2. Only part of a name: `symbol_search`, then `explore_code` the match.
3. Literal text: `grep`. File names or patterns: `find`.
4. A directory's entries: `ls`.
5. Who calls a symbol: `callers_of`; confirm with `explore_code` when the call may go through an injected object or a callback.
6. Before sizing work or preparing a handoff: `impact_of` on shared symbols the change touches. What it reaches informs the handoff; those files and tests are not authorized edits and never widen the allowed edit surfaces.
7. When the focused checks for a change are unclear: `changed_tests`.
8. Run the tests it reaches with `run_tests`.
9. Markdown docs, skills, ODD and file text `explore_code` did not return: `read`.
10. Git history and diffs, tests, builds and other commands: `bash`.

Set `projectPath` for an authorized target in another checkout.
