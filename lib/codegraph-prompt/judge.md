## CodeGraph

During initial review, if its index corresponds to the supplied `initial_review_tree`:
1. `mcp__codegraph__codegraph_impact` on each changed symbol: review what it reaches that the diff did not show.
2. `mcp__codegraph__codegraph_explore` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced, for the changed area and its tests. Its source counts as read.
3. Who relies on a changed signature: `mcp__codegraph__codegraph_callers`; confirm with `explore` when the call may go through an injected object or a callback.

In scoped re-judgment, use the supplied findings and fix diff instead of starting a new graph sweep.

Use `grep` for literal text and `find` for file names or patterns, never `rg`, `cat`, `sed` or `ls` in shell for those lookups. Use `bash` when the review requires shell execution permitted by your role.
