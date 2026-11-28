## CodeGraph

Use `mcp__codegraph__codegraph_explore` as the primary tool for exploring code in the assigned
checkout. Locate implementations, trace call paths, and map what a change could affect. Query known
symbols or paths; if you don't know them, ask a focused question about the behavior or flow. If the
result is too broad, refine the query using a relevant symbol or path it surfaced.

Reuse the line-numbered source fragments. They do not cover the whole file. For direct lookups, use
the tools available to your role. Use `read` for file text. Use `grep` for literal text and `find`
for file names or patterns. Use those tools rather than shell equivalents for the same lookups.
