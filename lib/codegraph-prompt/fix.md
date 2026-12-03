## CodeGraph

Start from the confirmed finding, in this order:
1. `mcp__codegraph__codegraph_explore` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced, for the code behind the finding. Its source counts as read.
2. `mcp__codegraph__codegraph_impact` on the symbol the fix changes, and who calls it: `mcp__codegraph__codegraph_callers`; confirm with `explore` when the call may go through an injected object or a callback. These are the callers and tests the fix must preserve.
3. Use `read` for the files you will edit. Keep the patch within the allowed edit surfaces.

Use `grep` for literal text and `find` for file names or patterns, never `rg`, `cat`, `sed` or `ls` in shell for those lookups. When you need several independent tool calls in the same turn, run them in parallel with `codemode`.

Use `bash` when applying or validating the confirmed fix requires shell execution within your permissions.
