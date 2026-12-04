## Code exploration

Match each need to its step in the assigned checkout:
1. `explore_code` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced. Its source counts as read.
2. Only part of a name: `symbol_search`, then `explore_code` the match.
3. Literal text: `grep`. File names or patterns: `find`.
4. Who calls a symbol: `callers_of`; confirm with `explore_code` when the call may go through an injected object or a callback.
5. File text `explore_code` did not return: `read`.
