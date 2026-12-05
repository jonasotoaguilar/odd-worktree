## Code exploration

Match each need to its step in the assigned checkout:
1. `explore_code` with the symbols or paths you know, or a focused question about the behavior or flow; refine with a symbol or path it surfaced when the answer is too broad, and ask again whenever a new question opens; follow call paths from its result. The lines it prints count as read; `read` a `(gap)` it left out when you need it.
2. Only part of a name: `symbol_search`, then `explore_code` the match.
3. Literal text: `grep`. File names or patterns: `find`.
4. Who calls a symbol: `callers_of`; confirm with `explore_code` when the call may go through an injected object or a callback.
5. What a change reaches: `impact_of` on each symbol the task would change; list the files and tests it reaches in the handoff.
6. Markdown docs and file text `explore_code` did not return: `read`.
