# card-message-fixes
Fixes to the message cards and the card lines of `/gentle:customize` → `Cards`.
Two units: T1 bash card rename (writer), T2 `Card message` design line + assistant card bugs (parent).

## Specs
- S1: "Card activity en vez de eso mejor que sea \"Card tool\" pues son varias tools, en la descrip especificas o detallas algunas" (supersedes the earlier "Card status"). The shell API line key `activity` becomes `tool` (row `Card tool`); the stored choice carries over from the old key; the value label `activity` stays; the design's description names some of the covered tools.
- S2: "cambia el nombre de la bash 'preparing' a 'implementing' mejor, y ponle el icono de lapiz, el mismo que usa edit tool." The bash family `preparing` is named `implementing` everywhere (heading word, family id, docs), and wears the pencil `✎` the edit card uses.
- S3: "Card message quedo mal, era con la api de diseno y que agregara opcion 'default' y la otra le ponemos 'chat'." `Card message` is a shell-API design line with values `default` and `chat` (not an Off/On row); the old stored On/Off carries over.
- S4: "no deberia pintar mensaje intermedios" / "tambien esa pintando los thinkings durante su ejecucion, tampoco deberia, es incorrecto, no es mesnaje" / "pinta hasta cuando aborto o corto ejecuccion, no entiendo" — only a FINISHED final answer is a card: not while streaming, not an aborted/errored/truncated one, not an intermediate one, and never the thinking.
- S5: "el tiempo cambio, nose porque avanza ... Los turno tambien cambian y pinta todos los mensajes ... esta todo bugeado y quema recursos que cambie constantemente algo que debe ser fijo." The clock and `(N turns · XmYYs)` of a card are fixed once the message is complete.
- S6: "si tenia agentes corriendo no contara como mensaje final ... revisa si es posible considerando sesiones nuevas y reanudar sesiones, si no es posible reportarlo."

- S7: "hiciste lo que dije, que ahora sea campo obligatorio lo de preview, para que no deje pie a error." `preview` is a required field of every plugin row, tool design and message design in the shell API: a registration without one is refused (designs) or dropped and recorded (rows), never silently drawn with a placeholder. Every row the shell API builds for itself carries one too, and the "no preview" drawing fallback is gone.

- S8: "o sea, todo viene apagado por defecto de lo que agregamos a customize." Nothing this package adds to `/gentle:customize` selects itself on a first run: `Card tool`, `Card file` and `Card message` stay at `default` until the human picks a value, and the `GITHUB` and `ODD` rail sections default to hidden (`defaultVisible: false`). The one-time carry of a choice stored under an OLD line key stays, so a human who already picked keeps it; a line with nothing stored reads `default`.

- S9: "al pintar el output ahora no puedo copiar los comandos ... asi que lo quitaremos, lo de card message solo pintara el mensaje de input, borra todo sin dejar nada legacy de lo del diseno de output." The assistant answer card is REMOVED entirely: `lib/assistant-message-card.js`, its install/uninstall wiring in the extension, its tests and its docs. `Card message` (`default` | `chat`) still draws the user's own prompt as a card and nothing else, and no export, hook, doc sentence, test or comment about an output/answer card survives.

- S10: "lo de odd para edit ... que pusiera lineas cambiadas como edit normal 'odd · edit codegraph-status.md (+n · -n)'". The skill/ODD file card's `edit` heading states the lines the call added and removed after the path — `📑 odd · edit codegraph-status.md (+3 · -1)` — summed over its replacements, the whole count in the heading's own `warning` role (the one the read's range wears — these cards are painted by `Card tool`, so they borrow no role of the `color` design's diff), in both the collapsed and the expanded heading; a read keeps its `:range` and a call that states no readable change names no count.

## Tasks
- [x] T1 (S1, S2) — worker: lib/bash-activity.js, lib/bash-design.js, tools/bash-*.test.js
- [x] T2 (S3-S5; S6 reported)
- [x] T3 (S7) — worker: lib/shell-api/ + its tests + contract.md; parent: lib/message-card.js previews (done) and the docs

- [x] T4 (S8) — worker: drop the three first-run seeds, the two sections' default, and their tests

- [ ] T5 (S9) — worker: delete the answer card, its wiring and its tests; parent: the docs

- [x] T6 (S10) — parent, inline: lib/skill-odd-card.js `fileCardChangeCounts`, the heading in lib/file-card.js, their tests and docs

## Log
L1: Card message quedo mal, era con la api de diseno y que agregara opcion "default" y la otra le ponemos "chat", para "Card activity" cambiale el nombre a "Card status" [L5: later changed to "Card tool"]. Tambien cambia el nombre de la bash "preparing" a "implementing" mejor, y ponle el icono de lapiz, el mismo que usa edit tool. [...] un bug del diseno de meesagee es que a veces mete ese ultimo thinking dentro y no deberia, no es mensaje/output. otro bug es el tiempo, comparalos, el tiempo cambio, nose porque avanza ... Los turno tambien cambian y pinta todos los mensajes, no solo el de turno final ... Tambien te habia dicho si era posible hacer que si tenia agentes corriendo no contara como mensaje final ... si no es posible reportarlo y arregla solo lo anterior.
L2: no deberia pintar mensaje intermedios
L3: tambien esa pintando los thinkings durante su ejecucion, tampoco deberia, es incorrecto, no es mesnaje
L4: y pinta hasta cuando aborto o corto ejecuccion, no entiendo
L5: Card activity en vez de eso mejor que sea "Card tool" pues son varias tools, en la descrip especificas o detallas algunas

## Evidence
- T1: commit "feat(cards): the bash line is Card tool ..."; worker report green on bash suites.
- T2: second commit; `npm test` 3676 tests, 0 fail; `npm run test:shell-api` 884 tests, 0 fail.
- T5/S8 evidence: the answer card removed (module + suite), `Card message` draws the prompt only; PR #191 merged as 66fbd85 into main; released as v5.0.0.
- T6: `(+n · -n)` in `warning` on both cards (the skill/ODD heading and the `Card file` edit heading), 80 tests across the two suites.
- T4: `npm test` 3668 tests, 0 fail, 5 skipped; `npm run test:shell-api` 893, 0 fail.
- T3: `npm run test:shell-api` 893 tests, 0 fail (1 pre-existing skip); `npm test` 3676, 0 fail, 5 skipped. The worker's 15 "pre-existing" failures were an artifact of running from a temp copy; the worktree run is green.
- S6 verdict: partially derivable. Live and resumed sessions both carry the background start (a `subagent_*` tool result with `details.gentleAgents.mode: background`, status queued/running/waiting) and its end (a later entry for the task id with a finished status). Implemented from the history. Not derivable: a sub-agent that never reports back (counts as running for that turn) and a task started in an earlier turn (never counted).
L6: hiciste lo que dije, que ahora sea campo obligatorio lo de preview, para que no deje pie a error
L7: en Sections, la seccion github y odd me falto mencionar que por defecto vienen off ... y las Cards, las 3 que agregamos por defecto vienen "default" ... o sea, todo viene apagado por defecto de lo que agregamos a customize
L8: al pintar el output ahora no puedo copair los comandos ... queda asi mal, con las lineas. asi que lo quitaremos, lo de card messagee solo pintara el mensaje de input, borra todo sin dejar nada legacy de lo del diseno de output
L9: igual nose si se agreo o sigue mal lo de odd para edit recuerdo perdir que pusiera lineas cambiadas como edit normal " odd · edit codegraph-status.md (+n · -n)" algo asi, pues no se ve asi actualmente

## Release
- v5.0.0 (tag on 91d4104): Card tool, Card message as a design, a required preview, nothing self-selected, the answer card removed, the edit count.
- v5.1.0 (tag on 5c75011): the CodeGraph PR #193, merged after the tag, so it got its own minor release with curated notes.
- npm `latest` = 5.1.0; both GitHub Releases carry curated notes.
