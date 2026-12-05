## Code exploration

Start from the confirmed finding, in this order:
1. `explore_code` with the symbols or paths you know, or a focused question about the behavior or flow; refine with a symbol or path it surfaced when the answer is too broad, and ask again whenever a new question opens, for the code behind the finding. The lines it prints count as read; `read` a `(gap)` it left out when you need it.
2. When a fix changes what callers rely on: `callers_of`; confirm with `explore_code` for an injected object or a callback.
3. When a fix touches shared code: `impact_of` to find candidate dependents and tests.
4. Literal text: `grep`. File names or patterns: `find`.
5. Use `read` for the files you will edit, Markdown docs among them.
