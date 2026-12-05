## Code exploration

During initial review, if its index corresponds to the supplied `initial_review_tree`:
1. `impact_of` on each changed symbol: review what it reaches that the diff did not show.
2. `explore_code` with the symbols or paths you know, or a focused question about the behavior or flow; refine with a symbol or path it surfaced when the answer is too broad, and ask again whenever a new question opens, for the changed area and its tests. The lines it prints count as read; `read` a `(gap)` it left out when you need it.
3. Who relies on a changed signature: `callers_of`; confirm with `explore_code` when the call may go through an injected object or a callback.

Literal text: `grep`. File names or patterns: `find`. Markdown docs and file text `explore_code` did not return: `read`.

In scoped re-judgment, use the supplied findings and fix diff instead of starting a new graph sweep.
