## Code exploration

Match each need to its step:
1. Where something lives, how a flow works, a cross-file bug or trace, or the symbols a task will touch: `explore_code` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced. Its source counts as read.
2. Only part of a name: `symbol_search`, then `explore_code` the match.
3. Literal text: `grep`. File names or patterns: `find`.
4. A directory's entries: `ls`.
5. Who calls a symbol: `callers_of`; confirm with `explore_code` when the call may go through an injected object or a callback.
6. Before sizing work or preparing a handoff: `impact_of` on each shared symbol. What it reaches informs the handoff; those files and tests are not authorized edits and never widen the allowed edit surfaces.
7. File text `explore_code` did not return, skills and ODD: `read`.
8. Git history and diffs, tests, builds and other commands: `bash`.

Set `projectPath` for an authorized target in another checkout.
