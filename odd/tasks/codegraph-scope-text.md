# codegraph-scope-text

Fix two wordings of the CodeGraph texts the agents read: the exploration step that caps `explore_code` at one call, and the missing statement that the four tools cover source code only. Ships as 5.13.1.
Worktree `odd-worktree-worktrees/codegraph-scope-text`, branch `fix/codegraph-scope-text`.
Risk: item 1 (text the model reads, no code path, no config, no schema).

## Specs

S1. User, with a screenshot of an agent's table reading "`explore_code` una vez — su fuente cuenta como leída": "tengo dudas y es si es correcto en el prompt eso de que explore se llama solo una vez, diria que no, la limitas que es lo que no quearimos porque la usaba muy poco o no en los casos que era mejor".
S2. User: "lo otro es que tengo entendido que codegraph es solo codigo, creo que en el mapa no incluye docs como .md o nose si otro tipo mas, revisalo ... si es aque funciona asi [...] igual ahi seria mejor codegraph a diferencia de grep y demas, para obtener solo codigo y no mezclar con datos de docs si no las necesitas".
S3. User: "ahi deberia ser en la descripcion de cada tool diria en vez del prompt? o el prompt igual requiere ajusta algo como especifica codigo. sugerencia de cambios con lo conversado".
S4. User: "me parece bien, aplicalo y saca release".

## Tasks

- T1 (S1, S2, S3) Tests first, red before the change. (a) `tools/codegraph-rules.test.js:199` pins the orchestrator step literally; it is updated to the new wording. (b) A test that no role text contains the word `once`. (c) A test that every role text that has a `read` step names Markdown docs there. (d) A test that the descriptions of `explore_code` and `symbol_search` carry the scope sentence and that those of `callers_of` and `impact_of` are unchanged.
- T2 (S1, S2, S3) The texts. `lib/codegraph-native-tools.js`: `explore_code` description gains "It covers source code only: Markdown, JSON and text documents are not in it."; `symbol_search` gains "Symbols come from source code; documents are not searched."; the `explore_code` guideline reads "where code lives" instead of "where something lives"; `callers_of` and `impact_of` are not touched. `lib/codegraph-prompt/{orchestrator,explore,verify,fix,judge,generic}.md`: the `explore_code` step reads "`explore_code` with every symbol or path you know, or a focused question about the behavior or flow; ask again with a symbol or path it surfaced when the answer is too broad or a new question opens. Its source counts as read." (each role keeps the rest of its own step), and the `read` step names Markdown docs ("Markdown docs, skills, ODD and file text `explore_code` did not return: `read`" in the orchestrator; the same without the words a role does not have in the others). `worker.md` has neither the `once` nor that `read` step and is not touched. Role texts stay at or under 1,300 B, keep the `## Code exploration` heading, do not name `codemode` and add no sentence that forbids a tool. README and `docs/` change only where they quote a text changed here.
- T3 (S1-S3) One independent `gentle-ai-verify`, then close.
- T4 (S4) Release 5.13.1: PR, merge, version bump in its own PR, tag, publication, notes curated from the release skill's template, registry read from outside.

## Log

L1. Evidence for S2, read in the upstream checkout and in this repository's index: the extension map of `src/extraction/grammars.ts` has no `.md`, `.mdx`, `.rst`, `.txt`, `.json`, `.toml`, `.html` or `.css`, and it does have `.yaml` and `.yml`; this repository's index holds 410 files, 289 JavaScript, 115 TypeScript and 6 YAML, no Markdown. `codegraph explore "mental model invariants navigation"` returned code from `lib/image-generation/*.js` matched on the word `model` and never `AGENTS.md`. Not checked: whether a project configuration can widen the extension map.
L2. Evidence for S1: the sentence `once with known symbols or paths` comes from `9f4839c`, before the native-tools unit, and was carried into the six role texts; the same step already says to refine with a symbol the first call surfaced, which asks for a second call. The effect on adoption is not measured.
L3. S3 decision: the scope belongs in the tool descriptions, because they travel with the tool in every session that holds it while a role text can be absent; the role text uses the scope only as a destination (documents go to `read`).
L4. The proposal said the worker would "only receive the `read` change" and also that its step 6 stays untouched; the worker text has no `read` step about omitted text, so it is not touched at all.
