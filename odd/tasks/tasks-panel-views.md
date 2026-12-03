# tasks-panel-views

The tasks panel: card marks split across the two rows, a session gate on `In progress`, and
the task creator, PR selector and issue selector as VIEWS of the same panel instead of modal
boxes. A task gets a title and a description, both sent to the agent; the detail keeps exact
dates only. Worktree `tasks-panel-views`, branch `fix/tasks-panel-views`.

## Specs

S1. **Card marks never sit side by side.** On a kanban card the live-status circle (`●`, gray
when the session is not live, warm/orange when it is) sits at the FAR RIGHT of the card's
FIRST line; the pin (`\uf08d`, this session's own related card) sits at the FAR RIGHT of the
card's SECOND line. The two marks are never adjacent and never share a line. Quote:
"el icon ode stauts, (gris/naranjo va en la primnera linea derecha, el pin va en la segunda a
la derecha, no pegados como se ve ahi".

S2. **No session, no `In progress`.** When this Pi session has no session id yet (Pi opened on
an empty chat, before any session exists), the tasks panel offers neither `x` (send) nor `>`
(in progress) on a backlog card, and the action itself is refused with one line and writes
nothing. A task can never reach `In progress` without a session, so `⚠ no session` can never
appear on an `In progress` card. Quote: "al abrir pi me abre en chat vacion, ahi no existe/crea
sesion aun, no deberia dejarme mover a in progress pues no le asignaria sesion, esta mal eso,
comos se ve en la imagen ahi me dejo manual y quedo sin sesion (bug)".

S3. **One panel, several views.** The task creator, the PR selector and the issue selector are
VIEWS of the same tasks panel, exactly as the task detail already is: the panel's body is
replaced by the view, the frame (`Tasks · <project>`, its title rule, its footer and its bottom
rule) stays, the footer lists only that view's keys, and no second box, overlay or popup is
created for any of them. Quote: "te dije claramento que tanto el creado de tasks, el selector de
pr y el selector de issues fueran el mismo panel de tasks ... como cuando pasas a ver el detalle
de una task, se cambia el panel al detalle, no se crea otro, es el mismo".

S4. **Title and description are two fields.** A task has a title and a description, edited as
two distinct fields in the create/edit view; the description accepts several lines. A task is
"como una issue": neither field is a line of one plain text blob. Quote: "deberia dejarme poner
el title y la descripcion, actualmente es texto plano nomas" and "La task es como una issue
tiene titulo y descripcion".

S5. **Relative age belongs to the kanban only.** A card's meta row keeps its `now`/`3m`/`5h`/
`1d`/`2w` creation age. The task detail shows exact dates only (`Created`, `Started`, `Done`)
and appends no relative age or elapsed duration to any of them. Quote: "te dije que hace cuanto
es solo en las vista kanban, nunca te dije menterlo al detalle, si ahi sale las fechas exactas,
el detalle".

S6. **Both fields reach the agent.** When a task is sent (`x`), the text dispatched to the agent
carries the task's title AND its description. Quote: "se manda ambos al mandar la tasks al
agente".

S7. **Assigning an issue has two outcomes.** Inside the create/edit view, `alt+i` opens the issue
selector as a panel view. `enter` ASSIGNS the highlighted issue to the task and leaves the
title and the description untouched; `c` assigns the issue AND copies the issue's own title and
description into the two fields, replacing whatever they held, then returns to the create view
so the person reviews it and confirms the creation or discards it. Quote: "en asignar issue
puedo asignar o construirla en base a la issue, la seguna le asigna la issue y copia lo de la
issue en task (reemplzando lo que tenia), ahi volvemos a la vvista de creacion para revisarlo y
confirmar creacion o descartar (vista create task)".

S8. **The create/edit view's keys.** `tab`/`shift+tab` switch the focused field; `enter` on the
title saves the task and `enter` inside the description inserts a new line; `ctrl+s` saves from
either field; `esc` discards. The footer lists those keys and `alt+i issue`, and nothing else.

S9. **The card's age cell follows its column.** On a kanban card the relative age is
measured from the stamp that column means: Backlog shows how long ago the task was CREATED
(`createdAt`), In progress shows how long it has been WORKED ON (`startedAt`), and Done shows how
long ago it was FINISHED (`doneAt`). A card that lacks that stamp paints no age cell at all —
never another column's stamp. The detail keeps exact dates only (S5). Quote: "las en in progrss
de ben tener el detalle de la fecha/hora de cuando se paso a in progress, y en vista kanban hace
cuanto paso (hace cuanto que se trabaja en ella, emepzo a trabajar). o sea backlog sale hace
cuanto se creo, in progreess hace cuanto que se trabaja y done hace cuanto se termino, esto solo
en vista kanban, en detalle sale solo formato fecha/hora claro".

## Tasks

| ID | Specs | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1 | tasks-view.js: pin to the meta row's right edge, circle to the title row's | 63fd7e0 |
| T2 | S2 | tasks-view.js footer + tasks-controller.js refusal: no session, no in-progress | 63fd7e0, 4dd66f9 |
| T3 | S5, S9 | tasks-view.js: detail drops every relative age and duration; the card's age follows its column | 63fd7e0 |
| T4 | S3, S4, S8 | tasks-view.js: create/edit as a panel view with title and description fields | 63fd7e0 |
| T5 | S3 | tasks-view.js: PR selector as a panel view | 63fd7e0 |
| T6 | S3, S7 | tasks-view.js + tasks-panel.js: issue selector as a panel view, `enter` assign / `c from issue` assign+copy | 63fd7e0 |
| T7 | S6 | tasks-board.js: agentPrompt carries the title and the description | 4dd66f9 |
| T8 | all | docs: code-map and the invariants the change touched | |

## Log

L1 (verbatim, the user's request):

> [Image#1] bug en task, el icon ode stauts, (gris/naranjo va en la primnera linea derecha, el pin va en la segunda a la derecha, no pegados como se ve ahi).
>
> [Image#2] al abrir pi me abre en chat vacion, ahi no existe/crea sesion aun, no deberia dejarme mover a in progress pues no le asignaria sesion, esta mal eso, comos se ve en la imagen ahi me dejo manual y quedo sin sesion (bug).
>
> [Image#3] el creador de task sigue mal, pesimo, te dije claramento que tanto el creado de tasks, el selector de pr y el selector de issues fueran el mismo panel de tasks. [Image#4] como cuando pasas a ver el detalle de una task, se cambia el panel al detalle, no se crea otro, es el mismo. Ademas task esta mal, deberia dejarme poner el title y la descripcion, actualmente es texto plano nomas.
>
> [Image#5] te dije que hace cuanto es solo en las vista kanban, nunca te dije menterlo al detalle, si ahi sale las fechas exactas, el detalle, nose porque te inventas diseno no solicitado y mal pensando, tiene unas skills de diseno yh lo haces mal.
>
> La task es como una issue tiene titulo y descripcion, y se manda ambos al mandar la tasks al agente. I al copiar la issue como task es facil, se copia el title e descripcio nde la issue, si es igual, y se le asigna. Y ahi en asignar issue puedo asignar o construirla en base a la issue, la seguna le asigna la issue y copia lo de la issue en task (reemplzando lo que tenia), ahi volvemos a la vvista de creacion para revisarlo y confirmar creacion o descartar (vista create task)

L3 (verbatim, the user's follow-up):

> [Image#6] las en in progrss de ben tener el detalle de la fecha/hora de cuando se paso a in progress, y en vista kanban hace cuanto paso (hace cuanto que se trabaja en ella, emepzo a trabajar). o sea backlog sale hace cuanto se creo, in progreess hace cuanto que se trabaja y done hace cuanto se termino, esto solo en vista kanba, en detalle sale solo formato fecha/hora claro

L2. Evidence from the screenshots: (a) card `#3 · test 3` draws `●` and the pin adjacent at the
end of its title row; (b) `#3` sits in `In progress` with `ses: ⚠ no session` after a manual
move from an empty chat; (c) `New task` is a floating modal box inside the board area, not a
panel view; (d) the detail of `test 4` prints `Done 2026-12-03 16:30 · 4h`, a relative duration
next to an exact date.

L4. Evidence recorded while closing:

- Rendered frames (a 100-column mount, `lib/tasks-view.js` through `render()`): the title row
  ends with `●` (U+25CF) and the meta row ends with the pin (U+0F08D), never on the same row;
  Backlog in progress ages read `2h` from `startedAt` and Done `1h` from `doneAt`; the detail
  prints `Created 2023-11-14 22:13` with no relative suffix; the create view is the body of the
  panel (one top rule, one bottom rule, `New task` heading, `› Title` / `Description` fields,
  caret `▏`, footer `tab/shift+tab field · enter save · ctrl+s save · alt+i issue · esc cancel`,
  and `enter newline` once the description is focused); the issue and PR selectors draw inside
  the same body with their own footers; a panel mounted with `sessionId: ''` offers neither
  `x send` nor `> in progress`.
- Suites: `node --test tools/tasks-*.test.js` 440 tests, 440 pass; the guard suites
  (`worktree-guard`, `worktree-write-guard`, `user-identity`, `skill-read-guard`,
  `prs-t15-independent`) report 163 pass / 0 fail on both the base checkout and this worktree,
  so the failures a full-suite run reports under parallelism are not this change.
- Commits: 4dd66f9 (S6, S2 controller half) and 63fd7e0 (S1, S3, S4, S5, S7, S8, S9, S2 view
  half).
