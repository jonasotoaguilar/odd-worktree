## Code exploration

Start from the confirmed finding, in this order:
1. `explore_code` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced, for the code behind the finding. Its source counts as read.
2. `impact_of` on the symbol the fix changes, and who calls it: `callers_of`; confirm with `explore_code` when the call may go through an injected object or a callback. These are the callers and tests the fix must preserve.
3. Literal text: `grep`. File names or patterns: `find`.
4. Use `read` for the files you will edit, change them with `edit`, and run tests, builds and git with `bash`. Keep the patch within the allowed edit surfaces.
