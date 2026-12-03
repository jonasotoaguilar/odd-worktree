## CodeGraph

Explore code in this order:
1. Behavior, a bug, an area, or symbols you are about to change: `mcp__codegraph__codegraph_explore` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced. Its source counts as read.
2. Only part of a name: `mcp__codegraph__codegraph_search`, then `explore` the match.
3. Who calls a symbol: `mcp__codegraph__codegraph_callers`; confirm with `explore` when the call may go through an injected object or a callback.
4. Before sizing work or preparing a handoff: `mcp__codegraph__codegraph_impact` on each shared symbol. What it reaches informs the handoff; those files and tests are not authorized edits and never widen the allowed edit surfaces.
5. A source file: `mcp__codegraph__codegraph_node` with `file`. Use `read` for non-source files.

Use `grep` for literal text and `find` for file names or patterns, never `rg`, `cat`, `sed` or `ls` in shell for those lookups. When you need several independent tool calls in the same turn, run them in parallel with `codemode`. Set `projectPath` for an authorized target in another checkout.

Use `bash` when the task requires shell execution.
