## CodeGraph

During initial review, if its index corresponds to the supplied `initial_review_tree`, use CodeGraph for changed symbols, callers and tests: one or two calls usually replace a chain of `grep` and `read` turns. Pick by question:
- `mcp__codegraph__codegraph_explore`: how something works or where it lives. Query known symbols or paths, or ask a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced.
- `mcp__codegraph__codegraph_callers`: who calls a changed symbol; misses calls through injected objects.
- `mcp__codegraph__codegraph_impact`: what a change to one symbol reaches, to find affected code the diff did not show.

In scoped re-judgment, use the supplied findings and fix diff instead of starting a new graph sweep.

Reuse the line-numbered source fragments. Use `read` for missing file text, not `cat` or `sed` for that lookup. Use `grep` for literal text and `find` for file names or patterns rather than recreating those searches in shell.

Use `bash` when the review requires shell execution permitted by your role.
