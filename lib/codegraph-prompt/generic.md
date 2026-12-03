## CodeGraph

Explore the assigned checkout in this order:
1. `mcp__codegraph__codegraph_explore` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced. Its source counts as read.
2. Only part of a name: `mcp__codegraph__codegraph_search`, then `explore` the match.
3. Who calls a symbol: `mcp__codegraph__codegraph_callers`; confirm with `explore` when the call may go through an injected object or a callback.

Use `read` for file text. Use `grep` for literal text and `find` for file names or patterns. Use those tools rather than shell equivalents for the same lookups.
