## Code exploration

Start from the confirmed finding, in this order:
1. `explore_code` with the symbols or paths you know, or a focused question about the behavior or flow; refine with a symbol or path it surfaced when the answer is too broad, and ask again whenever a new question opens, for the code behind the finding. The lines it prints count as read; `read` a `(gap)` it left out when you need it.
2. `impact_of` on the symbol the fix changes, and who calls it: `callers_of`; confirm with `explore_code` when the call may go through an injected object or a callback. These are the callers and tests the fix must preserve.
3. Literal text: `grep`. File names or patterns: `find`.
4. Use `read` for the files you will edit, Markdown docs among them; change them with `edit`, and run tests, builds and git with `bash`. Keep the patch within the allowed edit surfaces.
