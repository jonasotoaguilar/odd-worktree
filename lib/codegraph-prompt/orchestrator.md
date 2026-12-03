## Code exploration

Match each need to its step:
1. Where something lives, how a flow works, a cross-file bug or trace, or the symbols a task will touch: `mcp__codegraph__codegraph_explore` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced. Its source counts as read.
2. Only part of a name: `mcp__codegraph__codegraph_search`, then `explore` the match.
3. Literal text: `grep`. File names or patterns: `find`.
4. A directory's entries: `ls`.
5. Who calls a symbol: `mcp__codegraph__codegraph_callers`; confirm with `explore` when the call may go through an injected object or a callback.
6. Before sizing work or preparing a handoff: `mcp__codegraph__codegraph_impact` on each shared symbol. What it reaches informs the handoff; those files and tests are not authorized edits and never widen the allowed edit surfaces.
7. File text the graph omitted, skills and ODD: `read`.

Never use `rg`, `cat`, `sed` or `ls` in `bash` for those lookups. When you need several independent tool calls in the same turn, run them in parallel with `codemode`. Set `projectPath` for an authorized target in another checkout.
