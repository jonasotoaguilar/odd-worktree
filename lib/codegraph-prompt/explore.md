## Code exploration

Map the assigned checkout in this order:
1. `mcp__codegraph__codegraph_explore` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced; follow call paths from its result. Its source counts as read.
2. Only part of a name: `mcp__codegraph__codegraph_search`, then `explore` the match.
3. Literal text: `grep`. File names or patterns: `find`.
4. Who calls a symbol: `mcp__codegraph__codegraph_callers`; confirm with `explore` when the call may go through an injected object or a callback.
5. What a change reaches: `mcp__codegraph__codegraph_impact` on each symbol the task would change; list the files and tests it reaches in the handoff.
6. A source file: `mcp__codegraph__codegraph_node` with `file`. Use `read` for non-source files.

When you need several independent tool calls in the same turn, run them in parallel with `codemode`.
