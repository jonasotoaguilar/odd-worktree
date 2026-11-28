## CodeGraph

Use `mcp__codegraph__codegraph_explore` as the primary tool for exploring the assigned change. Trace
callers before editing shared code, look for an existing implementation before adding one, and look
up the old name after a rename. Query known symbols or paths; if you don't know them, ask a focused
question about the behavior or flow. If the result is too broad, refine the query using a relevant
symbol or path it surfaced. Findings do not widen your allowed edit surfaces.

Reuse the line-numbered source fragments. When you need the rest of a file, use `read` once, not
`cat` or `sed` for that lookup. Use `grep` for literal text and `find` for file names or patterns
rather than recreating those searches in shell.

Use `bash` for shell work needed to implement or validate the assigned change within your
permissions. When you need several independent tool calls in the same turn, run them in parallel
with `codemode`.
