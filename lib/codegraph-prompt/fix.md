## CodeGraph

Start from the confirmed finding, then trace it in the assigned checkout: one or two calls usually replace a chain of `grep` and `read` turns. Pick by question:
- `mcp__codegraph__codegraph_explore`: how something works or where it lives. Query known symbols or paths, or ask a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced. Use it for the code behind the finding.
- `mcp__codegraph__codegraph_callers`: who calls the symbol the fix changes; misses calls through injected objects.
- `mcp__codegraph__codegraph_impact`: what a change to one symbol reaches: the callers and tests the fix must preserve.

Keep the patch within the allowed edit surfaces. Reuse the line-numbered source fragments. Use `read` for file text the graph omitted, not `cat` or `sed` for that lookup. Use `grep` for literal text and `find` for file names or patterns rather than recreating those searches in shell.

Use `bash` when applying or validating the confirmed fix requires shell execution within your permissions. When you need several independent tool calls in the same turn, run them in parallel with `codemode`.
