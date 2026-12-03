# tasks-panel-polish

Corrections to the `/tasks` kanban panel: the create/edit/PR flows become popups, the board
gains session-relative ordering with two status marks, done tasks become reopenable and
issue-aware, and the list gets the spacing and header the human asked for.

## Specs

S1. The task creator must not be drawn below the board. It must be a popup, like the task
panel itself, similar to how the detail view is entered. The same holds for the tasks' PR
selector: it must not be an inline area below the board either; it is a popup too.

S2. The `n new` action must be offered only on backlog focus, and that is where a task is
created.

S3. Scrolling must accept `ctrl+j` and `ctrl+k` as well as `ctrl+shift+j` and `ctrl+shift+k`
(on Linux) — both are equivalents. They are compatibility only and must NOT appear among the
footer shortcut hints.

S4. In the `In progress` column, the tasks related to the active session come first (at the
top), each carrying at the far right an icon (pin/clip) that identifies it as that session's
task; after those, the normal order — most recent first.

S5. The vertical gap currently put between tasks is too large; it must be subtle.

S6. A `done` task can be reopened: it can be moved to backlog, and that asks for confirmation
because it takes away its session and its associated PR.

S7. In the done detail the panel must show how long ago the task was closed (`2w`, `5m`,
`3h`, …).

S8. A `done` task can get a PR associated, only when it has none associated.

S9. A small margin is missing between the `Tasks` title and the list; the two are stuck
together.

S10. Creation must allow assigning a related issue. A task already created that has no issue
must be assignable one, in backlog only. Creation must also offer converting an issue into a
task (adapting the issue's title and description into the task's title and description), and
the menu must show the issue related to a task when it has one.

S11. An issue can be unassigned in backlog, as an option inside edit task.

S12. Edit must be like create task: a popup, not below.

S13. At the top, beside `Tasks` and in gray, the project must be shown: `Tasks · <project-name>`.

S14. In `In progress` a second icon must show whether the session is working on the task: a
circle like the herdr ones — the session active/open (working) draws the circle in the
`warning` role colour, a session that is not open draws it in the gray role (idle). Only
those two states; a finished task moves to done.

S16. Moving a `done` task back to backlog is spelled `reopen` (the shortcut/action name), and it
keeps the task's original date record while adding its own reopen date field (`reopenedAt`).

S15. Any session may move a task manually, and every manual move asks for confirmation always: an
`in progress` task to backlog, an `in progress` task to done, and a `backlog` task to
`in progress` (this last one is a separate manual flow).

S17. Every column shows the task's identifier in the TITLE line, as `#<id> · <title>` (the
number backlog already showed). Because the id no longer sits on the second line, that meta line
carries the creation age instead — how long ago it was created, same vocabulary as S7
(`2w`, `5h`, …) — plus the related issue when it has one. The session and PR cells those
columns already show stay.

S18. The session cell of the meta line is labelled so it reads as a session, as in
`ses: <session name>` (a short prefix or abbreviation, not a bare name).

## Tasks

| ID | Specs | Work | Route | Commit |
| --- | --- | --- | --- | --- |
| T1a | S1, S2, S12 | Create/edit as a modal inside the board; `n` only on backlog | inline | d4cf142 |
| T1b | S1 | PR selector as a modal inside the board | inline | 355864a |
| T2 | S5, S9, S13, S3, S17, S18 | Card spacing, title gap, `Tasks · <project>` header, ctrl+j/k scrolling, `#id · title` and the labelled created-age/issue/session meta line | inline | 1d6bab3 |
| T3a | S4, S14 | In progress: this session's cards first with a pin at the right, then the rest newest first; the live-status circle | inline | 1f61c58 |
| T3d | S7, S8 | Done: closed age in the detail, and a PR linkable on a done card that has none | inline | cd31f71 |
| T3 | S6 | Done: reopen to backlog, asking for confirmation | inline | e91a167 |
| T3c | S16 | `reopen` action name back to backlog, original dates kept, `reopenedAt` added | inline | e91a167 |
| T3b | S15 | Manual confirmed moves: in progress→backlog, in progress→done, backlog→in progress, from any session | inline | e91a167 |
| T4 | S10, S11 | Issue assignment, unassignment, and issue→task conversion with a shared issue picker | inline | — |

## Log

L1 (human, verbatim):

> correcioces para task panel.
>
> [Image#2] primero el creador no debe ser abajo [Image#3] debe ser un popup igual que el task panel parecido a como entramos a detail [Image#5], lo mismo para el selector de prs para la tasks, debe salir solo abajo. El de new deberia salir solo en backlog focus, ahi se crea. Recuerda que los scroll son con ctrl+j/k y ctrl+shift+j/k (linux) pero no se pone en atajo, es solo comptabilidad de ambos.
>
> [Image#7] tambien el orden de las taks en in progress y donde son segun donde se abra la sesion, pues debe poner siempre arriba/primero las relacionadas a la session activa, y a su derecha del todo ponerle un icono simbolo que la identifique que es de esa session, como un icono de "pin" "clip", luego de las relacionadas el orden normal de las mas recientes primero.
>
> [Image#8] tambien vi que como que pusiste un margen entre las tasks, pero es demasiado espaciado, debe ser sutil.
>
> Permite poder reabrir task done, que se puedan pasar a backlog (pero que pida confirmacion, esto claro le saca sesion y pr asociada). [Image#9] en done igual en el detalle que salga hace cuanto se cerro (hace 2w, 5m, 3h, etc). A las done igual permite asociale un pr (solo si no tiene ninguna asociada).
>
> [Image#10] si agrega un margen con el titulo, estan pegada el titulo y la lista, pequeno margen falta.
>
> Agrega a creacion de task que se pueda asignar una issue relacionada, tambien que las ya creadas si no tienen issue se le pueda asignar una (solo backlog). Y agrega tambien en creacion la opcion de convertir una issue en una task (adaptando formato titulo/descripcion de issue, y en el menu debe salir su issue relacionada si tiene).
>
> Igual se le puede desasignar issue en backlog (opcion dentro de edit task). Edit igual debe ser como create task, en popup, no abajo.
>
> [Image#11] arriba a lado de task en gris debe salir el proyecto "Tasks · <project-name>"
>
> [Image#12] en in progress debe salir otro icono si la sesion lo esta trabajando o no, [Image#13] un circulo como los de herdr, si la sesion esta activa/abierta (esta trabajando) sale el circulo de color rol warning, si no esta abierta sale color rol gris (que seria como idle). Serian esos 2 nomas, pues la terminada pasa a done.

L2 (human, verbatim):

> igual permite que cualquier sesion pueda sacar una de in progress a backlog, pero que pida siempre confirmacion. Igual para mover de in progress a donde. O de backlog a in progress (pues es un flujo aparte manual esto)

L3 (human, verbatim):

> para pasar de donde a backlog el atajo se llamaria reopen o algo asi, que la pasa a backlog, igual guarda el registro oribinal de fecha y un campo adicional de fecha "reopen" o algo asi

L5 (human, verbatim):

> [Image#15] igual en todas agregales un id, numero, como sale en backlog que es la tercera, pero que se vea ese identificador en todas, podria ser en el titulo "#3 · test 3", como en backlog 2 linea ya no saldria la numeracion ponle ahi la fecha de creacion, formato hace cuanto se creo (2w, 5h, etc) ademas de la issue si tiene claro

L6 (human, verbatim):

> [Image#16] igual ponle algo al titulo, para que se sepa que es session, como "ses: task panel corrections", una letra, o abreviacion

L7 (decisions taken while implementing, all visible in the diff):
- S5: the gap is gone entirely — cards are two rows with no blank row between them, told
  apart by the title row against the dimmer meta row. If the human wants a lighter
  separator, that is one constant.
- S4/S14: the pin is the Nerd Font thumbtack U+F08D in the `accent` role, and the live
  circle is one filled U+25CF — `warning` while the session is open, `dim` while it is
  not. A card with no session carries no circle: the orphan state already has words.
- S10/S11: the issue keys are ALT CHORDS (`alt+i`, `alt+u`) because the form is a text
  area where a bare letter is text; the conversion titles the task `#<n> <issue title>`
  and puts the issue body in the description; assigning and clearing are saved with the
  form, so `esc` still writes nothing.
- S15/S16: every manual move shares the delete's inline `y` confirmation; the automatic
  paths are marked `manual` at the call site so their rules never moved.

L4 (decision, S14): the host exposes no session-liveness seam, so "the session is open/working" is
read from the presence store this repo already consumes in `lib/worktree-session-guard.js`:
`<agentHome>/gentle-agents/presence/<sha256(sessionId)>.<incarnation>.header.json`, whose
`heartbeat` is refreshed every 5 s and counts as fresh for 15 s (`PRESENCE_FRESH_MS`). A header
matching the task's session id and fresh at paint time draws the `warning` role circle; anything
else draws the gray/idle role. One bounded directory read per refresh, never per frame, and no
path from another package is invented.
