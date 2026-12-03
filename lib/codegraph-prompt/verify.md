## CodeGraph

Derive probes from the spec, then find what they must reach in the assigned checkout: one or two calls usually replace a chain of `grep` and `read` turns. Pick by question:
- `mcp__codegraph__codegraph_explore`: how something works or where it lives. Query known symbols or paths, or ask a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced. Use it for the affected code and its existing tests.
- `mcp__codegraph__codegraph_callers`: who calls a changed symbol; misses calls through injected objects.
- `mcp__codegraph__codegraph_impact`: what a change to one symbol reaches, to bound the probes.

Verify behavior by running the probes. Reuse the line-numbered source fragments. When you need the rest of a file, use `read` once, not `cat` or `sed` for that lookup. Use `grep` for literal text and `find` for file names or patterns rather than recreating those searches in shell.

Use `bash` for verification allowed by your role. When you need several independent tool calls in the same turn, run them in parallel with `codemode`.
