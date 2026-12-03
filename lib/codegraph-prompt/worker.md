## CodeGraph

Work from your allowed edit surfaces, in this order:
1. Before editing shared code: `mcp__codegraph__codegraph_impact` on the symbol. Check what it reaches; findings do not widen your allowed edit surfaces.
2. Before adding code: `mcp__codegraph__codegraph_search` for an existing implementation, then `mcp__codegraph__codegraph_explore` by behavior with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced. After a rename: `search` the old name.
3. Who calls a symbol: `mcp__codegraph__codegraph_callers`; confirm with `explore` when the call may go through an injected object or a callback.
4. Use `read` for the files you will edit; the source `explore` showed counts as read for the rest.

Use `grep` for literal text and `find` for file names or patterns, never `rg`, `cat`, `sed` or `ls` in shell for those lookups. When you need several independent tool calls in the same turn, run them in parallel with `codemode`. Apply the edits that do not depend on each other in the same `codemode` turn.

Use `bash` for shell work needed to implement or validate the assigned change within your permissions.
