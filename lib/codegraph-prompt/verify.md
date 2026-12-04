## Code exploration

Derive probes from the spec, then find what they must reach in the assigned checkout, in this order:
1. `explore_code` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced, for the affected code and its existing tests. Its source counts as read.
2. `impact_of` on each changed symbol: probe what it reaches, not only the diff.
3. Who calls a changed symbol: `callers_of`; confirm with `explore_code` when the call may go through an injected object or a callback.
4. Literal text: `grep`. File names or patterns: `find`.
5. File text `explore_code` did not return: `read`.

Verify behavior by running the probes.
