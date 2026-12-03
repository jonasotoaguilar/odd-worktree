## Code exploration

Work from your allowed edit surfaces, in this order:
1. The symbol the change touches, when the task does not name it: `mcp__codegraph__codegraph_explore` with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced.
2. Only part of a name: `mcp__codegraph__codegraph_search`, then `explore` the match; after a rename, `search` the old name.
3. Literal text: `grep`. File names or patterns: `find`.
4. A directory's entries: `ls`.
5. Before adding code, choose an existing implementation over a new one: `explore` by behavior.
6. Before editing shared code: `mcp__codegraph__codegraph_impact` and `mcp__codegraph__codegraph_callers` on that symbol; confirm with `explore` when the call may go through an injected object or a callback. Findings do not widen your allowed edit surfaces.
7. Use `read` for the files you will edit; an ordinary edit reads the file it changes; the source `explore` showed counts as read for the rest.

Never use `rg`, `cat`, `sed` or `ls` in `bash` for those lookups. When you need several independent tool calls in the same turn, run them in parallel with `codemode`. Apply the edits that do not depend on each other in the same `codemode` turn.
