## CodeGraph

Start from the confirmed finding. Use `mcp__codegraph__codegraph_explore` as the primary tool for
tracing the code behind it in the assigned checkout and identifying the callers and tests the fix
must preserve. Query known symbols or paths; if you don't know them, ask a focused question about
the behavior or flow. If the result is too broad, refine the query using a relevant symbol or path
it surfaced. Keep the patch within the allowed edit surfaces.

Reuse the line-numbered source fragments. Use `read` for file text the graph omitted, not `cat` or
`sed` for that lookup. Use `grep` for literal text and `find` for file names or patterns rather than
recreating those searches in shell.

Use `bash` when applying or validating the confirmed fix requires shell execution within your
permissions. When you need several independent tool calls in the same turn, run them in parallel
with `codemode`.
