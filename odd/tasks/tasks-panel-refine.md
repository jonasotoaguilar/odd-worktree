# tasks-panel-refine

Second polish pass over the tasks panel: card-mark geometry, one confirmation key for every ask,
and PR / issue selectors whose lists start from MY work and can widen to everything. Worktree
`tasks-panel-refine`, branch `fix/tasks-panel-refine`.

## Specs

S1. **The pin is small.** The mark that says "this session's card" paints as a one-column glyph
whose ink is visibly smaller than the status circle it sits next to, and its reserved room does
not grow the card's row. Quote: "el icono de clip quedo muy grande, debe achicarse".

S2. **Both marks keep a margin from the card's right edge.** The status circle and the pin stand
one blank column further left than today, so neither touches the focus border of the focused
card. Quote: "ese icono de clip y el de status en in progress quedaron muy a la derecha como se
ve en focus queda entre medio del borde de focus, falta un poco mas de margen ahi un poquito mas
a la izquierda".

S3. **`enter` is the confirmation key.** While a confirmation is up, both `y` and `enter`
confirm it, and the footer prints ONE entry whose key is `enter` and whose text still names what
will happen (`enter delete #3`, `enter in progress #3`, `enter save #3`), so `y` is never printed.
Every confirmation of the panel follows this: delete, every manual move and reopen, and the new
save confirmations of S6. Quote: "en los atajos para confirmar que aparte de \"y\" sirva tambien
\"enter\" y que en atajo salga solo \"enter\" para confirm, esto para todas las confirmaciones de
tasks."

S4. **The issue view's second key is `c copy`.** The footer entry of the issue selector that
assigns the issue AND copies its title and description into the two fields reads `c copy`, not
`c from issue`. Quote: "en create task, en asing issues, seria mas bien \"copy\" solo con esos se
entiende que es copiar la issue".

S5. **`enter` on the title saves nothing.** In the create view, `enter` while the title field is
focused neither creates the task nor does anything else; it is not offered in the footer. The
task is created by `ctrl+s`, which asks for the confirmation of S6. Quote: "hay un bug que en
create task en focus title enter tambien la crea y no tiene sentido, ahi el enter esta demas".

S6. **Saving asks first, editing included.** `ctrl+s` opens the same inline confirmation
`create` already uses for delete and moves, naming what it does (`create` or `save`), and the
task is written only when it is confirmed (S3); `esc` cancels and changes nothing, keeping the
typed title and description in the view. Quote: "Y para editar igual debe pedir confirmacion."

S7. **The issue list starts from my issues.** The issue selector of the create and edit views
lists the OPEN issues I created plus the open issues assigned to me, merged and deduplicated by
number; one advertised key (`g`, the same key the `/issues` panel uses for its own all toggle)
widens it to every open issue, and the view's heading says which of the two lists is shown. Quote: "en crer task en asignar issue o en editar para asignar una issue, en el lista
muestra las issue creadas por mi+ las que se me asignaron, si quiero verlas todas con atajo
keybinding para verlas todas (como en panel /issues)."

S8. **The PR list starts from my open PRs.** The PR selector of an `In progress` card lists only
OPEN pull requests, and first of all the ones I created plus the ones where my review is
requested, merged and deduplicated by number; one advertised key (`g`, the same key S7 uses)
widens it to every open pull request; no closed or merged pull request is ever listed. The view's
title says which of the two lists is shown (an open-PR list versus all PRs). Quote: "Para asignar pr en in
progrees igual, solo aparecen las pr creadas por mi o las asignadas a mi como revisor, con
opcion al para verlas todas, pero aqui solo las open" and "debe salir ahi en titulo
distintincion, algo como List de PR open y en el otro de All PRs o algo asi".

S9. **A done card takes no PR.** `Done` offers no PR key and no PR selector: once the task is
closed its PR can no longer be assigned or changed, and no closed pull request is read for it.
Quote: "Y para done saca lo de asignar pr, una vez cerrada no se puede modificar (igual es
costoso cargar tantas prs closed)." — this supersedes the earlier line "para done las que no
tiene pr deja agregar/asignar cualquiera".

S10. **The related issue opens.** A task carrying an issue number offers one advertised key on
its card (and in its detail) that opens that issue in the browser, the way `o open pr` already
opens a linked pull request; a task with no issue offers neither the key nor a dead entry.
Quote: "igual si tiene issue asignada, nose si esta, pero el atajo de \"open issue\" igual debe
estar".

S11. **An issue belongs to at most one task.** A task carries one issue at most, and an issue
that already carries a task is not offered for assignment again, whatever column that other task
sits in. The issue selector of the create view and of the edit view therefore lists no issue that
another task of this board already holds, in addition to S7's list and toggle. Quote: "solo se
puede asignar una issue a una tasks y no se puede asignar una task una issue que tiene ya una
task asignada a ella, independiente del status que este (backlog, progress, donde). Ahi las que
ya tiene una task asignada no deberia salir en el listado de issues para asignar."

S12. **The edit view starts from its own issue and can release it.** In the edit view's issue
selector the issue the task already holds is the FIRST row, marked as its current one; choosing
another row replaces it, and a key (and `enter` on that current row) UNASSIGNS it, so the task is
saved with no issue. Quote: "En editar tasks, en atajo issue, deberia salir ahi de primera en el
listado la que tiene actualmente asignada, y puede asignar otra (lo cual la cambiaria la
asignada) o con un atajo (o enter en la issue ya asignada) para desasignar esa issue."

S13. **The detail leads with the number.** The first field of a task's detail is its own ID, the
`#<n>` the kanban already prints, and only then the title and the stamps. Quote: "en detalle el
primer campo deberia ser el ID o 'number' de la task".

S14. **The description has a coloured subtitle.** The detail separates the description from the
stamps with a `Description` heading painted in a colour role (the panel's own label/heading role),
with one blank row before it; the description text itself stays in the body role. Quote: "en
detalle falta ahi el subtitulo en color de 'description'".

## Tasks

| ID | Specs | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1, S2 | tasks-view.js: smaller pin, one more column of margin for both marks | be0e3d4 |
| T2 | S3, S5, S6 | tasks-view.js: `enter` confirms everywhere, no save from the title, save asks first | dca9e20 |
| T3 | S10 | tasks-view.js + tasks-panel.js + tasks-controller.js + odd-worktree-tools.ts: `open-issue` intent for a card's issue | 223b156 |
| T4 | S4, S7, S11 | tasks-view.js + tasks-panel.js + odd-worktree-tools.ts + gh-issues.js: `c copy`, my-issues list with a `g` all toggle, and no issue another task already holds | 61d2ac1 |
| T7 | S12 | tasks-view.js + tasks-panel.js + tasks-board.js: the edit view's own issue leads the list, and an edit replaces or clears it | 7a5956d |
| T5 | S8, S9 | tasks-view.js + tasks-panel.js + tasks-controller.js + odd-worktree-tools.ts + gh-prs.js: open-only PR list, mine + review requests, `g` all toggle, no PR on done | 575ffaa |
| T8 | S13, S14 | tasks-view.js: detail leads with `#<n>` and gives the description a coloured `Description` heading | c88e6e8 |
| T6 | all | docs: code-map, invariants and reference for the keys and lists that changed | 995e23d |

## Log

L1 (verbatim, the user's request):

> [Image#1] task funciona bien pero 2 detalles de diseno, el primer es que el icono de clip quedo muy grande, debe achicarse, lo otro es que ese icono de clip y el de status en in pgrogess quedaron muy a la dercha como se ve en focues queda entre medio del borde de focues, falta un poco mas de margen ahi un poquito mas a la izquierda. Lo otro es que para done las que no tiene pr deja agregar/asignar cualquiera, pero para las in progress solo debe dejarle asignar un pr abierta. [Image#2] y debe salir ahi en titulo distintincion, algo como List de PR open y en el otro de All PRs o algo asi
>
> y en los atajos para confirmar que aparte de "y" sirva tambien "enter" y que en atajo salga solo "enter" para confirm, esto para todas las confirmaciones de tasks.
>
> [Image#3] en create task, en asing issues, seria mas bien "copy" solo con esos se entiende que es copiar la issue. Y hay un bug que en create task en focus title enter tambien la crea y no tiene sentido, ahi el enter esta demas. Y para editar igual debe pedir confirmacion.
>
> En crer task en asignar issue o en editar para asignar una issue, en el lista muestra las issue creadas por mi+ las que se me asignaron, si quiero verlas todas con atajo keybinding para verlas todas (como en panel /issues).
>
> Para asignar pr en in progrees igual, solo aparecen las pr creadas por mi o las asignadas a mi como revisor, con opcion al para verlas todas, pero aqui solo las open. Y para done saca lo de asignar pr, una vez cerrada no se puede modificar (igual es costoso cargar tantas prs closed)."

L2 (verbatim, the follow-up):

> igual si tiene issue asignada, nose si esta, pero el atajo de "open issue" igual debe estar

L3. Evidence from the screenshots: (a) in the focused `In progress` card `#6`, the live-status
circle and the pin end both rows against the focus border with no margin; (b) `Link a PR to #5`
is offered by a Done card and lists merged PRs (`[merged]`, most recent first); (c) the issue
view's footer reads `↑/↓ scroll · enter assign · c from issue · esc back`.

L4. Where the lists actually come from: the tasks panel does NOT read `lib/gh-prs.js` or
`lib/gh-issues.js`; its seam is `extensions/odd-worktree-tools.ts` (`listPullRequests`, a fixed
`gh pr list --state all --limit 30`) and the issue twin (`gh issue list --state open --limit 50`),
filled into the view by `lib/tasks-panel.js`. The `/issues` panel's all toggle key is `g`, with the
lazy tab id `all` (`lib/issues-view.js`), so S7/S8 reuse the key and not a second vocabulary.
The PR key today is offered to an owned `In progress` card and to a `Done` card that has no PR;
S9 deletes the second branch.

L6 (verbatim, the follow-up on the issue binding):

> solo se puede asignar una issue a una tasks y no se puede asignar una task una issue que tiene ya una task asignada a ella, independiente del status que este (backlog, progress, donde). Ahi las que ya tiene una task asignada no deberia salir en el listado de issues para asignar.
>
> En editar tasks, en atajo issue, deberia salir ahi de primera en el listado la que tiene actualmente asignada, y puede asignar otra (lo cual la cambiaria la asignada) o con un atajo (o enter en la issue ya asignada) para desasignar esa issue.

L7 (verbatim, the follow-up on the detail):

> [Image#5] en detalle falta ahi el subtitulo en color de "description" y en detalle el primer campo deberia ser el ID o "number" de la task

L9. Closing evidence.

- Branch `fix/tasks-panel-refine`, eight work-unit commits: be0e3d4 (T1), dca9e20 (T2), 223b156
  (T3), 61d2ac1 (T4), 7a5956d (T7), 575ffaa (T5), c88e6e8 (T8), 995e23d (T6).
- Full suite, `node --test tools/*.test.js`: this branch 4193 tests, 4187 pass, 0 fail, 5 skipped,
  1 todo; `main`@7f23797 in a clean `git archive` copy 4192 tests, 4153 pass, 0 fail, 38 skipped,
  1 todo. No failing test on either side, so nothing outside the panel regressed; the extra skips
  on the base copy are the environment-dependent ones that only skip outside a full checkout.
- Per-suite counts on this branch: tasks-view 164, tasks-panel 55, tasks-controller 62,
  tasks-command 32, tasks-hardening 32, tasks-board 76, all passing.
- Rendered frames recorded by the writers: the focused `In progress` card ends its two rows
  `● ` and `◦ ` with one blank column before the card edge; a board confirmation reads
  `enter delete #1 · esc cancel`; the form's title footer reads
  `tab/shift+tab field · ctrl+s save · alt+i issue · esc cancel`; the save confirmation reads
  `enter create` / `enter save #1`; the issue view reads `c copy` and `g all issues`; the PR view is
  titled `Link a PR to #<id> · my open prs`; the detail opens `#1` / title / stamps / blank /
  `Description` / body.
- Known and deliberately left: docs/codebase/mental-model.md:163 still summarises invariant 33 as
  "back to backlog only with its EXACT owner", which the earlier S15 manual-move rule contradicts;
  docs/codebase/code-map.md:78 still describes `linkPr` with the model's unused done branch. Both
  predate this feature and neither is made wrong by S1-S14.

L8. Reading of L1's first paragraph against L1's last paragraph: the "done takes any PR" line
describes what the panel does today, and the last paragraph is the instruction that replaces it
(S9). No PR can be assigned to, or changed on, a closed task.
