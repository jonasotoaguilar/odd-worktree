## CodeGraph

Start code exploration here: one or two calls usually replace a chain of `grep` and `read` turns. Pick by question:
- `mcp__codegraph__codegraph_explore`: how something works or where it lives. Query known symbols or paths, or ask a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced.
- `mcp__codegraph__codegraph_search`: you know only part of a name.
- `mcp__codegraph__codegraph_callers`: who calls one symbol; misses calls through injected objects.
- `mcp__codegraph__codegraph_impact`: what a change to one symbol reaches. Run it before sizing work or preparing a handoff, so the allowed edit surfaces and tests cover it.
- `mcp__codegraph__codegraph_node`: one file's symbols and who imports it, before reading it.

Reuse the line-numbered source fragments. Use `read` for file text or a specific range, not `cat` or `sed` for that lookup. Use `grep` for literal text and `find` for file names or patterns rather than recreating those searches in shell. Set `projectPath` for an authorized target in another checkout.

Use `bash` when the task requires shell execution. When you need several independent tool calls in the same turn, run them in parallel with `codemode`.
