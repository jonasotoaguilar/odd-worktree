## CodeGraph

Derive probes from the spec. Use `mcp__codegraph__codegraph_explore` as the primary tool for
exploring affected code in the assigned checkout. Trace callers and locate existing tests to inform
your probes; verify behavior by running the probes. Query known symbols or paths; if you don't know
them, ask a focused question about the behavior or flow. If the result is too broad, refine the
query using a relevant symbol or path it surfaced.

Reuse the line-numbered source fragments. When you need the rest of a file, use `read` once, not
`cat` or `sed` for that lookup. Use `grep` for literal text and `find` for file names or patterns
rather than recreating those searches in shell.

Use `bash` for verification allowed by your role. When you need several independent tool calls in
the same turn, run them in parallel with `codemode`.
