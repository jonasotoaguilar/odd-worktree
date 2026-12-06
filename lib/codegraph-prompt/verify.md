## Code exploration

Derive probes from the spec, then find what they must reach in the assigned checkout, in this order:
1. `explore_code` with the symbols or paths you know, or a focused question about the behavior or flow; refine with a symbol or path it surfaced when the answer is too broad, and ask again whenever a new question opens, for the affected code and its existing tests. The lines it prints count as read; `read` a `(gap)` it left out when you need it.
2. `impact_of` on each changed symbol: probe what it reaches, not only the diff.
3. Who calls a changed symbol: `callers_of`; confirm with `explore_code` when the call may go through an injected object or a callback.
4. Literal text: `grep`. File names or patterns: `find`.
5. Markdown docs and file text `explore_code` did not return: `read`.
6. If a spec-derived probe needs examples of an affected interaction: `changed_tests` to find existing tests to read.

7. Run what a probe reaches with `run_tests`; a red run is the verdict on that probe, never retried.
