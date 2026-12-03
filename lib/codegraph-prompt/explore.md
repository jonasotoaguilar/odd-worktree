## CodeGraph

Map the assigned checkout here first: one or two calls usually replace a chain of `grep` and `read` turns. Pick by question:
- `mcp__codegraph__codegraph_explore`: how something works or where it lives. Query known symbols or paths, or ask a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced. Follow call paths with it.
- `mcp__codegraph__codegraph_search`: you know only part of a name.
- `mcp__codegraph__codegraph_callers`: who calls one symbol; misses calls through injected objects.
- `mcp__codegraph__codegraph_impact`: what a change to one symbol reaches, for the affected files and tests the handoff lists.
- `mcp__codegraph__codegraph_node`: one file's symbols and who imports it, before reading it.

Reuse the line-numbered source fragments. Use `read` once when the handoff needs the rest of a file. Use `grep` for literal text and `find` for file names or patterns. When you need several independent tool calls in the same turn, run them in parallel with `codemode`.
