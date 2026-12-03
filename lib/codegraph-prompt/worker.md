## CodeGraph

Use it on the assigned change before reading or grepping: one or two calls usually replace a chain of `grep` and `read` turns. Pick by question:
- `mcp__codegraph__codegraph_explore`: how something works or where it lives. Query known symbols or paths, or ask a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced.
- `mcp__codegraph__codegraph_search`: you know only part of a name. Run it before adding code, to find an existing implementation, and for the old name after a rename.
- `mcp__codegraph__codegraph_callers`: who calls one symbol; misses calls through injected objects.
- `mcp__codegraph__codegraph_impact`: what a change to one symbol reaches. Run it before editing shared code.
- `mcp__codegraph__codegraph_node`: a file you will edit: its symbols and who imports it.

Findings do not widen your allowed edit surfaces. Reuse the line-numbered source fragments. When you need the rest of a file, use `read` once, not `cat` or `sed` for that lookup. Use `grep` for literal text and `find` for file names or patterns rather than recreating those searches in shell.

Use `bash` for shell work needed to implement or validate the assigned change within your permissions. When you need several independent tool calls in the same turn, run them in parallel with `codemode`.
