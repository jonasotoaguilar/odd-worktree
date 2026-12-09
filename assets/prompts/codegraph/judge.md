## Code exploration

During initial review, if the index corresponds to the supplied `initial_review_tree`, follow a regression hypothesis from the diff:
1. For missing context, `explore_code` with the symbols or paths you know, or a focused question about the behavior or flow; refine with a symbol or path it surfaced when the answer is too broad, and ask again whenever a new question opens, for the changed area and its tests. The lines it prints count as read; `read` a `(gap)` it left out when you need it.
2. Who relies on a changed contract: `callers_of`; confirm with `explore_code` when the call may go through an injected object or a callback.
3. When shared code may affect behavior beyond the diff: `impact_of`.

Literal text: `grep`. File names or patterns: `find`. Markdown docs and file text `explore_code` did not return: `read`.

In scoped re-judgment, use the supplied findings and fix diff instead of starting a new graph sweep.
