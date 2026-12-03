## Code exploration

Derive probes from the spec, then find what they must reach in the assigned checkout, in this order:
1. `mcp__codegraph__codegraph_explore` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced, for the affected code and its existing tests. Its source counts as read.
2. `mcp__codegraph__codegraph_impact` on each changed symbol: probe what it reaches, not only the diff.
3. Who calls a changed symbol: `mcp__codegraph__codegraph_callers`; confirm with `explore` when the call may go through an injected object or a callback.
4. Literal text: `grep`. File names or patterns: `find`.
5. A directory's entries: `ls`.
6. File text the graph omitted: `read`.

Verify behavior by running the probes. Never use `rg`, `cat`, `sed` or `ls` in `bash` for those lookups. When you need several independent tool calls in the same turn, run them in parallel with `codemode`.
