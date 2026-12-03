## Code exploration

Match each need to its step in the assigned checkout:
1. `mcp__codegraph__codegraph_explore` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced. Its source counts as read.
2. Only part of a name: `mcp__codegraph__codegraph_search`, then `explore` the match.
3. Literal text: `grep`. File names or patterns: `find`.
4. A directory's entries: `ls`.
5. Who calls a symbol: `mcp__codegraph__codegraph_callers`; confirm with `explore` when the call may go through an injected object or a callback.
6. File text the graph omitted: `read`.

Never use `rg`, `cat`, `sed` or `ls` in `bash` for those lookups.
