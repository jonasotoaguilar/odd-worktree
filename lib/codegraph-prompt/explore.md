## CodeGraph

Map the assigned checkout in this order:
1. `mcp__codegraph__codegraph_explore` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced; follow call paths from its result. Its source counts as read.
2. Only part of a name: `mcp__codegraph__codegraph_search`, then `explore` the match.
3. Who calls a symbol: `mcp__codegraph__codegraph_callers`; confirm with `explore` when the call may go through an injected object or a callback.
4. What a change reaches: `mcp__codegraph__codegraph_impact` on each symbol the task would change; list the files and tests it reaches in the handoff.
5. A source file: `mcp__codegraph__codegraph_node` with `file`, which adds who imports it. Use `read` for non-source files.

Use `grep` for literal text and `find` for file names or patterns. When you need several independent tool calls in the same turn, run them in parallel with `codemode`.
