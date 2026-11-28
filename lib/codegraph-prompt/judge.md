## CodeGraph

During initial review, use `mcp__codegraph__codegraph_explore` as the primary tool for tracing
changed symbols, callers, and tests if its index corresponds to the supplied `initial_review_tree`.
Query known symbols or paths; if you don't know them, ask a focused question about the behavior or
flow. If the result is too broad, refine the query using a relevant symbol or path it surfaced. In
scoped re-judgment, use the supplied findings and fix diff instead of starting a new graph sweep.

Reuse the line-numbered source fragments. Use `read` for missing file text, not `cat` or `sed` for
that lookup. Use `grep` for literal text and `find` for file names or patterns rather than
recreating those searches in shell.

Use `bash` when the review requires shell execution permitted by your role.
