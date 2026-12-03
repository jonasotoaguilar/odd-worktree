## Code exploration

Start from the confirmed finding, in this order:
1. `mcp__codegraph__codegraph_explore` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced, for the code behind the finding. Its source counts as read.
2. `mcp__codegraph__codegraph_impact` on the symbol the fix changes, and who calls it: `mcp__codegraph__codegraph_callers`; confirm with `explore` when the call may go through an injected object or a callback. These are the callers and tests the fix must preserve.
3. Literal text: `grep`. File names or patterns: `find`.
4. A directory's entries: `ls`.
5. Use `read` for the files you will edit. Keep the patch within the allowed edit surfaces.

Never use `rg`, `cat`, `sed` or `ls` in `bash` for those lookups. When you need several independent tool calls in the same turn, run them in parallel with `codemode`.
