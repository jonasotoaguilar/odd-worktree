# codegraph-more-tools

Expose five CodeGraph MCP tools through the entry this package writes, and rewrite the per-role `## CodeGraph` texts around them.
Worktree `odd-worktree-worktrees/codegraph-more-tools`, branch `feat/codegraph-more-tools`.
Risk: item 3 (the `mcp.json` entry is a config contract that Pi and codegraph read), so one independent verifier runs before close.

## Specs

S1. User: "en mcp.json pon el codegraph exposure \"direct\" en vez de cada tool, para mas simple."
S2. User: "implementa el plan, igual despues lo que tienes duda si agregar midelo luego, y ver si lo agregas, modificas o sacas."
S3. User: "REcuerda el system prompt hacerlo para llm, investiga lo optimo, y segun skill improver y skill diet /home/jona/dev/upstream/skill-diet , que sea funcional para modelos frontier y mas pequenos, e importante, optimizar tokens, no hacerla exesivamente extenso."
S4. User: "Ademas ya revisaste cada agente, se debe integrar bien al system prompt base del orchestrator y cada agente, no repetir deficiones/reglas e utilizar los terminos/conceptos de cada unos, y seguir su reglas, en base a lo que haces, o donde trabajan (por ejemplo worker desiver con que trabajar, que files, eso lo puede usar para codegrpah), igual pensar bien donde o cuando calza codegraph en cada agente/situacion, no forzar porque si sino porque es mejor que las otras tools nativas de exploracion (grep,glob,find, etc) la idea de reemplzar por codegrpah es mejorar velocidad, analisis, reducir consumos de tokens y turnos (en vez de muchos greeps a veces basta con 1 o 2 codegraph, menos turnos)."
S5. Approved plan (L2): the `codegraph` entry of `mcp.json` carries `env.CODEGRAPH_MCP_TOOLS=explore,search,callers,impact,node`, so the server lists exactly those five tools; a value the user already set is kept.
S6. Approved plan (L2): the role text is omitted when the session's directory is neither inside an indexed project (`.codegraph/codegraph.db` at or above it) nor a git root that would be initialised.

## Tasks

- T1 (S1, S5) Entry shape: `exposure: "direct"` replaces the per-tool `toolExposure`, plus the `env` allowlist; tests first. Route: inline. Commit: `feat(codegraph): list five CodeGraph tools through the MCP entry`.
- T2 (S2, S3, S4) The seven role texts rewritten around the five tools, in each agent's own terms. Route: inline. Commit: `feat(codegraph): rewrite the role texts around five tools`.
- T3 (S6) Omit the section outside an index scope; the extension passes the session cwd. Route: inline. Commit: `feat(codegraph): omit the role text where there is no index to use`.
- T4 (S1-S6) Invariants 18 and 19, `docs/reference.md`, README. Route: inline, committed with the unit it describes.
- T5 (S1-S6) One independent `gentle-ai-verify`, then close with the deferred list recorded.

## Log

L1. Request: "bien, entonces implemneta lo cambios, que seria al que revisa y ajusta el mcp.json de codegraph. Ademas de ajustar los prompt system con las nuevas tools, tienes gentle shell para ver cada agente /home/jona/dev/upstream/gentle-shell y que tools ocuparia o le sirve, (si todas o algunas especificas de codegraph), y las reglas de orchestrator."
L2. Approved plan: five tools (`explore`, `search`, `callers`, `impact`, `node`) through MCP; no native tool, no prefetch, no guard, no reminder; role texts per agent; omit the text without an index. Evidence: tools tested against grep on this repo (callers 4-7x smaller than explore, impact reaches a 2nd hop, node gives a file outline plus importers, search is 816 B where explore is 13,742 B for a name fragment); `CODEGRAPH_MCP_TOOLS` listed the tools through a live daemon.
L3. S1 above, S2-S4 above.
L4. Deferred, to measure later and then add, change or drop (user: "lo que tienes duda si agregar midelo luego"): (a) dedupe against an AGENTS.md block via `event.systemPrompt` (not present on this machine; chaining semantics unverified); (b) a `maxFiles` of at most 4 line (needs the 20 KB truncation frequency); (c) `codegraph affected` for verify and the judges (their rule allows only commands the parent authorized); (d) per-agent exact tool names in the overlay, to avoid paying the long `node` description in roles that do not use it.
L5. Constraint recorded: gentle-shell ships no CodeGraph guidance (odd/tasks/remove-codegraph-from-shell.md, S4), so all of it stays in this package.
