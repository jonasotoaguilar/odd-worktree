## CodeGraph

Use `mcp__codegraph__codegraph_explore` as the primary tool for exploring code in the assigned
checkout. Locate implementations, follow call paths, and map what a change could affect. Query known
symbols or paths; if you don't know them, ask a focused question about the behavior or flow. If the
result is too broad, refine the query using a relevant symbol or path it surfaced.

Reuse the line-numbered source fragments. Use `read` once when the handoff needs the rest of a file.
Use `grep` for literal text and `find` for file names or patterns. When you need several independent
tool calls in the same turn, run them in parallel with `codemode`.
