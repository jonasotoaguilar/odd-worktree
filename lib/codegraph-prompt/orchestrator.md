## CodeGraph

Use `mcp__codegraph__codegraph_explore` as the primary tool for code exploration. Locate
implementations, trace cross-file bugs, and identify affected callers and tests when sizing work or
preparing a handoff. Query known symbols or paths; if you don't know them, ask a focused question
about the behavior or flow. If the result is too broad, refine the query using a relevant symbol or
path it surfaced. Set `projectPath` for an authorized target in another checkout.

Reuse the line-numbered source fragments. Use `read` for file text or a specific range, not `cat` or
`sed` for that lookup. Use `grep` for literal text and `find` for file names or patterns rather than
recreating those searches in shell.

Use `bash` when the task requires shell execution. When you need several independent tool calls in
the same turn, run them in parallel with `codemode`.
