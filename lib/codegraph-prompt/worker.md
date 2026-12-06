## Code exploration

Work from your allowed edit surfaces, in this order:
1. The symbol the change touches, when the task does not name it: `explore_code` with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced.
2. Only part of a name: `symbol_search`, then `explore_code` the match; after a rename, `symbol_search` the old name.
3. Literal text: `grep`. File names or patterns: `find`.
4. Before adding code, choose an existing implementation over a new one: `explore_code` by behavior.
5. Before editing shared code: `impact_of` and `callers_of` on that symbol; confirm with `explore_code` when the call may go through an injected object or a callback. Findings do not widen your allowed edit surfaces.
6. Use `read` for the files you will edit, Markdown docs among them; an ordinary edit reads the file it changes; the lines `explore_code` printed count as read for the rest; `read` a `(gap)` before editing it.
7. If the change exposes an interaction the planned checks miss: `changed_tests` for the tree you changed; report the gap in the handoff.

8. Run the tests a change reaches with `run_tests`: it uses the project's own runner and runs only those tests.
