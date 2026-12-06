## Code exploration

Match each need to its step in the assigned checkout:
1. `explore_code` with the symbols or paths you know, or a focused question about the behavior or flow; refine with a symbol or path it surfaced when the answer is too broad; follow call paths from its result. The lines it prints count as read; `read` a `(gap)` it left out when you need it.
2. Only part of a name: `symbol_search`, then `explore_code` the match.
3. Literal text: `grep`. File names or patterns: `find`.
4. Who calls a symbol: `callers_of`; confirm with `explore_code` when the call may go through an injected object or a callback.
5. If the handoff needs to explain what a proposed change reaches: `impact_of` on the relevant symbols; cite candidate files and tests.
6. Markdown docs and file text `explore_code` did not return: `read`.
