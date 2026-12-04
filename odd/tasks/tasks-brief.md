# Tasks panel: the detail's header, the new-task guide and one deep brief on send

Three changes to the `/tasks` popup: the detail spends one row on the task's identity instead of two,
a new task's Description shows the skeleton of a proposal in the dim role, and `x` dispatches a
deep brief -- the task's own words wrapped in pi-better's "Depth" instruction, whose exploration is
DELEGATED to the read-only explorer and whose closing half turns the findings into an ODD document
to implement -- instead of the task text alone.
The theory behind the third is `pi-better` (`/home/jona/dev/upstream/pi-better`): Felix Rieseberg's
"How to be more ambitious" prompt, rewritten around this package's own journal and subagents.

## Specs

S1. "en task se ve mal el numero en detalle, me referia que se viera sobre status" -- the detail's
header is ONE row, `#<id> · <title>`: the `#<id>` in the panel's dim/label role, the ` · ` dim, the
title in the title role, exactly as the card's own title row reads. It replaces today's two rows
(`#<id>` alone, then the title). Chosen layout: A (`#1 · testf` on one row).
S2. "en new task, venga como con una template, la descripcion no venga vacia sino con seccion como
base para guia, que se puede borrar claro, algo como `# Propose` `# Specs`" -- a new task's
Description shows a guide while the field is empty: FOUR BARE headings, `# Problem Statement`,
`# Proposed Solution`, `# Alternatives Considered`, `# Additional Context`, in the dim role, with
nothing after them (L6: a heading is a title). The four are the ci-cd skill's `feature_request.yml`
verbatim, with neither `Checks` nor `Out of scope`, which are the details the person writes (L7):
the second heading was `# Specs` for a while (L8) and took the template's own name back (L13). The
first keystroke replaces the guide, so it is never typed over and never saved; an existing task's
empty description shows nothing.
S3. "Con send task en vez de mandar solo copy/paste de la task manda un prompt optimizado" -- `x`
dispatches the deep brief: the task's own text stays VERBATIM inside it (title, blank line,
description), so the person's words are never rewritten by the board. The heading in front of it
names the PROPOSAL — `# Proposal #<id> · <title>` — never a task: the tasks are the steps inside
the ODD this send is asking for, while the board, the panel and every journal record keep calling
the card a task (L14).
S4. "que exiga en el prompt delega esta exploracion/investigacion a explore para que no la haga
directo orchestrator sino que lo delegue de inmediato" -- the brief orders the exploration to be
delegated, first, to the read-only explorer subagent, and rules out exploring inline.
S5. "Usamos la idea y prompt que se basa para mejorar el nuestro" -- the brief carries the four
questions of Felix Rieseberg's "Depth" prompt: what a top professional would do that the task does
not ask for; the rawest material instead of the digest; the specific methods and tools; and what,
other than the agent or the person, would show the result is right.
S6. "igual lo de issue seria simple e iria en inico junto a task

# Task #<id> · <title> (ISSUE #N) solo si tiene issue.

lo de parte de the issue sacalo mejor y no le pidas crear la issue, sino que llegue hasta #then,
cerrar preguntras con el humano y luego de esas preguntas seria reescribi la terea como una version
profunda, pero esta reescritura no seria una reescritura como tal sino en base a ello crear el
archivo ODD correspondiente y comenzar su implementacion" -- the card's issue is ONE marker in the
heading, ` (ISSUE #<n>)`, and only when the card carries one; there is no issue section, the prompt
never reads an issue and never asks for one to be created, and nothing about the board appears in
the text (L11). The brief's LAST sentence settles the open questions the exploration raised with
the person, writes the ODD of the proposal and starts working on it (L12, L15) — and says nothing
about how: no path, no format, no plan, and the proposal never called a task. The same holds for
the whole instruction: it carries only what the receiving orchestrator does not already know (L16).

## Tasks

| ID | Specs | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1 | Detail header: one row, id and title, roles, wrap and clip; view tests | `84a2bf2` |
| T2 | S2 | New-task Description guide, its role and its disappearance on the first keystroke; view tests | `84a2bf2`; guide renamed by L13, in the commit that adds this entry |
| T3 | S3-S6 | `lib/tasks-brief.js`, wired into the claim tag; brief, claim-tag and controller tests | `c9985c1`; reopened by L11/L12, in the commit that adds this entry |
| T4 | S1-S6 | `docs/reference.md`, the three codebase docs, the README and this document | the commit that adds this file |

## Delivery slices

Three commits, ~590 authored lines: the panel's rendering (`84a2bf2`: the detail's identity row and
the new-task guide, S1-S2), the send path (`c9985c1`: `lib/tasks-brief.js` and the claim tag, S3-S6),
then this record and the docs (the commit that adds this file, since a commit cannot name itself),
and a fourth slice carrying the verification round's fixes (below). Every `tools/tasks-*.test.js`
case passes (501), and the suites this change never touches keep the failures they already had on
`main`, none of them new.

## Log

L1. "en task se ve mal el numero en detalle, me referia que se viera sobre status, aunque no estoy seguro, ayudame a disenarla, es una tui, ve diseno tui skill.

Tambien agregemos que las task a crear, en new task, venga como con una template, la descripcion no venga vacia sino con seccion como base para guia, que se puede borrar claro, algo como

"
# Propose

# Specs

"

Igual es un ejemplo, investiga como seria una correcta task/propuesta de cambios, algo como un ticket de jira o como seria un buen .md de propuesta para un agente, similar a odd pero mas simple y algo que hace el humano pero lee la ia.

Tambien revisa este repo /home/jona/dev/upstream/pi-better , que lo que hace es como lanzar una exploracion para optimizar el prompt de mi pedido. Usamos la idea y prompt que se basa para mejorar el nuestro.

Con send task en vez de mandar solo copy/paste de la task manda un prompt optimizado, que pida lo que revisa pi-better, investigar los otros puntos. Y que exiga en el prompt delega esta exploracion/investigacion a "explore" para que no la haga directo orchestrator sino que lo delegue de inmediato. Hay que  revisar ese plugin para ver en eque se base, la teoria, que dice y como combinar con el nuestro, aqui nuestra "task" seria como el prompt base que se manda a mejorar, pero que en vez de un fork se pide ahi mismo a una delegacion de explore.

Igual en el prompt si tiene issue asociada el prompt lo incluiye, algo como la task se asocia a esta issue. Si no lo tiene dice task no tiene issue, tras exploracion o mas bien algo como tras definifr bien task crear su issue (luego de exploracion normalmente hace preguntas de algunos puntos encontrados para decidir, seria tras esto pero nose como llamar a este punto, cuando este todo claro ahi crea la issues)."

L2. Layout answer: "A · `#1 · testf` en una fila" -- the id and the title on one row, the id muted, the
separator dim, the title in the title role.

L3. Evidence for the brief's theory, from `/home/jona/dev/upstream/pi-better`: `README.md` names the
"Depth" prompt and the four questions; `helper.md` is the read-only helper's instruction (gather the
raw material, keep every command under 30s, answer the four questions from what it found, rewrite the
prompt, never carry it out). The board keeps the four questions and the "never carry it out" rule
becomes "delegate the exploration, then implement".

L4. Independent verification round (`gentle-ai-verify`, launched for `Risk: item 3`). Verdict: S1,
S4 and S5 met; S2, S3 and S6 called out; no regression in the shared paths. Three real defects, all
fixed here:
    (a) S6 — the brief sent a card with no issue to `alt+i` in the card's form, which cannot work:
    `x` moves the card to `In progress` first and an issue is assigned only in a BACKLOG card's edit
    form. The issue half now says the number is CITED in the work's pull request and commits, and that
    the board takes no issue once the card is in progress. A card WITH an issue now hands that read to
    the explorer explicitly (with the task and the four questions), instead of leaving it as a source.
    (b) S2 — on a short card the form opened with `follow` and a window at the guide's END, hiding
    `# Problem` and the caret. A guide now pins `offset` to 0, never follows the caret and never
    offers `↑/↓ scroll`; pinned by the compact-height test and by `footerOf` not naming the key.
    (c) S3 — "verbatim" overstated it: `agentPrompt` has always trimmed the description's edges and
    the journal keeps hand-edited whitespace. The claim is now scoped to `agentPrompt`'s own bytes,
    in the module comment, `docs/reference.md` and invariant 33.
    Also fixed: the busy-to-idle retry test had stopped asserting "exactly once", and the edit-view
    guide test opened card #1, which HAS a description, instead of the empty one. Both restored.
    Left open and stated: the verifier's independent runtime probe was blocked by a sensitive-path
    guard, so the compact-form surface rests on the view tests alone, not on a second harness.

L5. Second independent round (`gentle-ai-verify`) on the fix commit: S1-S6 met, item 3 met at
runtime, no new result in any shared path, and its own runtime probes reproduced the three defects
on the previous commit and their absence on this one. Two doc wordings it found are fixed: the
reference's `x` key row still described the old payload, and the README said "a card without one
gets created" where the ISSUE is what gets created. Its three durable regression additions were
kept and adapted in `tools/tasks-view.test.js` (exact compact frame, arrows move no guide, the
guide returns when the field empties), `tools/tasks-brief.test.js` (the seed's trim scoping) and
`tools/tasks-controller.test.js` (a sent card refuses an issue assignment and writes nothing).

L6. "Problem - what is wrong today, and the evidence / pusiste liteal eso o me explicaste? porqeu no
tiene sentido ponerlo en titulo seccion considero" -- the guide had been written literally as
`# Problem - what is wrong today, and the evidence`, an explanation riding on a heading. From here
a section heading carries nothing after it.
L7. "checks diria que esta demas, como dije esa task la hace el humano, eso son detalels especifcos.
Diria que seria las seccion Problem Statement, Proposed Solution, Proposed Solution, Additional
Context. me base en /home/jona/.agents/skills/ci-cd-and-automation/assets/github/ISSUE_TEMPLATE/feature_request.yml.
Aunque Specs diria que si va, nose si seria un 5 seccion o cambiar algna" -- `Checks` and
`Out of scope` are out; the guide follows that template's four sections.
L8. "en ves de proposed solution serian specs quizas" -- the second section is `# Specs`, which is
also the board's own vocabulary (S1, S2 numbered specs).

L9. Third round (`gentle-ai-verify`) on `d886544`: S1-S5 met, item 3 met, the guide's four headings
right and never persisted (independent mounted probes at 110x24, 60x10, 40x10, 24x9 and 23x8, plus
`ctrl+s` with and without the confirmation). It called out ONE blocker and it was a spec/code
disagreement, not a behaviour: this document's S6 still said "then linked to the task" while the
brief sends the number into the work, because the board cannot take an issue on an in-progress card
(`only a task in backlog can be edited`, verified again with the journal byte-identical). S6 is
rewritten to what ships, which is also the only thing that can work. Two cleanups it named are in:
a view comment still called the first heading `# Problem`, and the compact create now has a
panel-level case proving the guide is never persisted (the panel harness takes `rows`).

L10. Closing round on `8581ac5`: both findings closed and the set pronounced ready to publish. The
README's bullet now carries the whole issue contract, no live doc or comment sends the agent to link
the new issue, and the compact-create case fails on BOTH injections it was written for — the guide
written into the create record (JSON-escaped: caught by the record's own text) and the guide cleared
again by a later `update` (caught by "exactly one record appended"), where the previous version
passed the second one. Isolated-copy suites: `tools/tasks-*.test.js` 505/505, `npm test` 4,616 pass
and 0 fail. The failures this clone shows belong to `GENTLE_PI_AGENTS_CHILD=1` (a child-session
environment), not to this diff: setting that flag reproduces the same 12 failures on both revisions.

L11. "eso no tiene sentido, lo pusiste asi? porque el agente no conoce el kanban, tareas ni estado.
Solo resive la task pero para el es un prompt mas" — the issue half ended with `The card takes no
issue once it is in progress, so the reference lives in the work and not in the board`, a
justification of the panel addressed to nobody who can use it: the receiving session gets the
prompt alone. The sentence is gone, the instruction it was propping up (`cite its number in this
work's pull request and commits`) stands on its own, and the reason stays in the module comment and
in `docs/reference.md`. The intro's `a seed I wrote in a popup` went with it: `a seed I typed`.
The regression is a negative one — a dispatched brief names no `board`, `card`, `kanban`, `popup`,
`backlog` or `in progress`, built from three different cards so the rule holds with and without an
issue. Fixed in the commit that carries this entry.


L12. "igual lo de issue seria simple e iria en inico junto a task

# Task #<id> · <title> (ISSUE #N) solo si tiene issue.

lo de parte de the issue sacalo mejor y no le pidas crear la issue, sino que llegue hasta #then,
cerrar preguntras con el humano y luego de esas preguntas seria reescribi la terea como una version
profunda, pero esta reescritura no seria una reescritura como tal sino en base a ello crear el
archivo ODD correspondiente y comenzar su implementacion" — the issue half is deleted and the marker
is the whole contract: `# Proposal #<id> · <title> (ISSUE #<n>)` when the card carries one, the plain
heading when it does not, and no ask to create anything. `## Then` becomes the last half and stops
being a rewrite: the open questions settle with the person first, and the deeper version is the ODD
document the work then starts from (L15).

L13. "y mejor cambia en templated lo de specs por  Proposed Solution, cambiale el nombre" — the
guide's second heading takes the ci-cd template's own name back: `# Proposed Solution` in place of
`# Specs` (the L8 choice, reverted), so the four headings are the template's verbatim.

L14. "sera correcto llamarla Task? porque las task serian los pasos, estan dentro del odd. Quizas
seria correcto al menos para el prompt que se titule #Propose. Y en kanban y panel sigue como task,
seria solo para el promt y entendimiento del agente" — the heading the agent reads is
`# Proposal #<id> · <title>`: `Proposal`, not the `#Propose` of the message, because it names what
the agent is reading while `Propose` would read as an order to propose something new. `Proposal`
and the id stay so the agent can point back at the card it came from. The rename is the PROMPT's
alone: the kanban, the panel, the journal and every doc surface keep saying task.

L15. "igual como dije no seria task, eso de poner no la rescribas esta demas, es porner luego de
exploracion y resolver question redactas el odd document de la proporsal y comienza a implementarlo
(lo de task por task esta demas, sabe como implementar odd, es solo decir que en base a ello lo cree
y comieze a trabajarlo" — `## Then` is now three lines and nothing else: settle the open questions,
write the ODD document of the proposal (`odd/tasks/<name>.md`) from what the exploration found, and
start working on it. The "do not rewrite this task" warning is gone (there is nothing to warn
about once the closing half never mentions a rewrite), `task by task` is gone (a session that reads
ODD knows how one is worked), and the word `task` left the whole prompt — intro, delegation,
questions and closing — because the proposal is not a task; `odd/tasks/` stays as the path it is.

L16. "arregla el prompt, que deepseek lo sigue haciendo mal, poniendo obviedades o repitiendo reglas
base de orchestrator, como que siga formato de ODD o cual es el formato, eso ya lo sabe, es
repetirlo. Revisa si algo mas lo hace" — the instruction after the seed is cut from about thirty
lines to twelve, and every sentence that restated a rule the orchestrator already has is gone: the
intro (`Deepen this before you do any of it…`), the `## ` headings, the justification of the
delegation (`The explorer is cheaper than you are here…`), the agent and tool names
(`subagent_run`, `gentle-ai-explore`, `background mode`), `not one read, not one grep, not one
search`, the qualifiers on the questions (`from the repository itself`, `named as this repository
names them`), and — the case reported — `odd/tasks/<name>.md, in the shape this repository gives its
ODD documents`: a path and a format the orchestrator knows better than this prompt does. What stays
is what only the board knows: WHAT to deepen (the seed), THAT the exploration goes to the read-only
explorer first, the four questions, and one closing sentence. The review of the rest: this is the
only text the board dispatches (`taggedPrompt` is the sole `sendUserMessage` of the tasks code), the
claim tag above it is a machine line, and a test now bounds the instruction to twelve lines and
800 characters with no heading, so padding has to be argued for in a diff.

L17. S2 is superseded: `odd/tasks/tasks-form-corrections.md` (S1) turns the guide into real prefilled
text, which is what the person asked for after living with the placeholder. What still holds from S2
is the four headings, their names and their order; what is gone is the guide being painted instead
of typed, replaced by the first keystroke and never saved. The footer entry it printed,
`tab/shift+tab field`, is `tab field` there too (its S4).