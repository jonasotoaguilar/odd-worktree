# Tasks board (`/tasks`)

A per-project kanban popup (Backlog / In progress / Done) shared by every session of the same git clone, whose tasks are sent to the agent and closed by the PR the session opens.
pi-tasks is only the visual/flow reference, never a dependency.

## Specs

S1. "listado de tareas por proyecto (o sea se comparte entre todas las sessiones del mismo proyecto git en simultaneo)"
S2. "yo quiero que sea en tipo popup como el de files o customize"
S3. "solo 3 vistas, donde a la izquierda estan las tareas listado creadas, el \"backlog (n)\" luego a la derecha estan las \"In progress (n)\" y a la derecha el ultimo las \"done (n)\""
S4. "todas las tareas creadas van a backlog, y con un keybinding se manda esa tarea al agente ... y ahi pasa a \"In progress\" con abajo en gris el id de la sesion o mejor el nombre de la sesion que lo trabaja (se guarda por detras el id pero se muestra el nombre)"
S5. "para pasar a done se debe capturar que termino, y eso se captura cuando se detecta que se la sesion asociada a esa task crea una pr (ahi captura el bash), cuando la crea pasa a done y abajo en gris ademas de la sesion sale la \"pr #N\" que lo cerro"
S6. "si una done pierde su sesion (deja de existir) se borra y se dejara null nomas, ya no se muestra sesion asociada"
S7. "si se elimina la session asociada y quedo en in progress hay que ver si se queda ahi sin sesion asociada, si va a backlog, si atajo para reclamar o cambiar la sesion asociada a la actual"
S8. "otro atajo para moverlas manual, mover de backlog a in progress, de in progess a backlog y donde y de donde a in progress"
S11. "igual que para task pondria un titulo y descripcion, y al agente se le manda la descripcion, y en el panel \"kanban\" se ve el tittle, y con una tecla o algo vemos el detalle"
S12. "Tambien ocpion para editarla las de backlog (las in progress y done no)"
S13. "el keybindin atajos solo mostrar los disponibles en base a focus, si no puede editarla no muestra edit por ejemplo"
S10. "lo nombres algunos no los setea el agente y quedan muy largos, consideralo, para acortarlo o algo asi"
S9. "la opcion para agregar manual la pr asociada (tenemos un panel de prs o un mecanimos para obtener las prs del proyecto, aqui podria asignarle una aberta o cerrada a la tarea)"

S14. "cuando una sesion usa un backlog esta pasa a in progress y se asocia a la session, esa sesion lo reclama y solo esa puede devolverlo a backlog"
S15. "cualquiera puede eliminarla. se puede eliminar cualquiera de entre los 3 stados"
S16. "Las que estan en done se queda ahi, no se pueden sacar, cualquier detalle o fix seria una nueva task"
S17. "Si la sesion de una in progress desaparecce/elimina esta task vuelve a backlog"

S14-S17 (L10) supersede S7 and S8 where they disagree: no claim key, no moving a task out of done, and an orphan in progress is not kept but returned to backlog.

Decisions (L2): D1 command `/tasks`, shortcut `alt+t` (env override). D2 storage `<git-common-dir>/pi-tasks-board.jsonl`, an append-only journal folded on read (L8 supersedes the locked JSON document). D3 send with `x`: direct when the agent is idle, else paste into the input and move to In progress only when the person sends. D4 (SUPERSEDED by D12 and D14) orphaned In progress stays with a "no session" mark, `c` claims it, `<` returns it to Backlog. D5 a session forked by `/warp` counts as the owner's descendant and takes over the task. D6 the board works without `gh`; only the PR picker and open-in-browser need it. D7 the session label under a card is the session name when it has one (clamped to one line with an ellipsis), else the short id (first 8 characters); never the first message. The full id is always what is stored (S10, L4). D8 the prompt sent to the agent is the task's description, or its title when it has none (S11). D9 only a backlog task can be edited (S12). D10 the footer lists only the keys the focused task can use (S13).

Decisions (L10): D12 ownership: a backlog task is moved by any session; an in-progress task is moved (back to backlog, to done, or closed with a PR) only by its owner session or its `/warp` lineage; a done task is moved by nobody; any task in any column can be deleted by anyone. D13 removed: the `c` claim key, `<` out of done, "Remove the linked PR", and `p` on a done task; done is terminal and a fix or detail is a NEW task. D14 an in-progress task whose session is absent from a successful, non-empty session listing returns to backlog, matched by the exact `{id, sessionId, status, startedAt}` snapshot taken before the listing plus the instant that snapshot was read, and only after a 5 minute grace since the snapshot's `startedAt` judged at the snapshot's instant — a re-send takes a new `startedAt`, so a listing slower than the grace never ages a send it read fresh (a session that has not sent a message has no file yet); a done task still drops a deleted session to null. D15 a task owned by an ancestor of the current session is re-pointed to the current session when the panel opens, so a `/warp` fork never orphans it. D16 this closes the in-flight send window: while a send is in flight nobody but the owner can return the card to backlog.

## Tasks

| ID | Specs | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1, S6, S7, S8, S12 | Store and model: shared document, atomic versioned write, pure transitions (edit only in backlog), tests | `7893f4f` |
| T2 | S3, S4, S5, S11, S13 | Kanban view: three columns, counts, title on the card, grey session/PR line, detail view, footer showing only the focused task's available keys, tests | `c29dbf3` |
| T3 | S2, S4, S7, S8, S11, S12 | `/tasks` command, `alt+t`, overlay mount, create/edit form (title + description, edit only in backlog), send (`x`), claim, manual moves | `e701004` |
| T4 | S5, S9 | PR capture from `gh pr create` bash result and the PR picker (`p`) | `71b2af7` |
| T6 | S1, S5 | Document the accepted limits (conservative PR misses, a hung writer blocking updates) in the feature document and invariant 33 | |
| T5 | S6, S7, S10 | Session resolution: live names with short-id fallback and clamping, deleted sessions, `/warp` descendants; docs and invariants | `c28b0da` |
| T10 | S14, S15, S16, S17 | Ownership model: only the owner session returns an in-progress task to backlog, done is terminal, any task can be deleted, an orphan in progress returns to backlog; drop the claim key and every move out of done | `7e464e8`, `eb2f014`, `07b7f9b` |

## Delivery slices

Ten commits, ~4200 authored lines: one feature, cut for review as one PR with these slices in
order — model and store (`7893f4f`), view (`c29dbf3`), command and controller (`e701004`),
PR capture and picker (`71b2af7`), sessions and docs (`c28b0da`), then the three hardening
commits (`134e619`, `ba687c7`, `423541b`) and this document (`088fc56`).

## Log

L1. "/home/jona/dev/upstream/pi-tasks me gustaria agregar un nuevo panel de que el funcionamiento sea como pi task, donde puedo crear un listado de tareas por proyecto (o sea se comparte entre todas las sessiones del mismo proyecto git en simultaneo). En ese ejemplo de pi task el panel es abajo pero yo quiero que sea en tipo popup como el de files o customize. Y que la presentacion sea como estilo kanban el panel de la tui design, ... pero la nuestra tendera solo 3 vistas, donde a la izquierda estan las tareas listado creadas, el \"backlog (n)\" luego a la derecha estan las \"In progress (n)\" y a la derecha el ultimo las \"done (n)\". Y haremos que funcione asi, todas las tareas creadas van a backlog, y con un keybinding se manda esa tarea al agente, se pega en input y manda mensaje (o manda directo nose como funciona), y ahi pasa a \"In progress\" con abajo en gris el id de la sesion o mejor el nombre de la sesion que lo trabaja (se guarda por detras el id pero se muestra el nombre), y por ultimo done, para pasar a done se debe capturar que termino, y eso se captura cuando se detecta que se la sesion asosiada a esa task crea una pr (ahi captura el bash), cuando la crea pasa a done y abajo en gris ademas de la sesion sale la \"pr #N\" que lo cerro. Igual como dije guarda/asocia la task a una sesion, pero puede que el usuario borre la sesion, ahi hay que ver como manejarlo, si una done pierde su sesion (deja de existir) se borra y se dejara null nomas, ya no se muestra sesion asociada, hay que ver como, lo dificil es in progress, ahi si se elimina la session asociada y quedo en in progress hay que ver si se queda ahi sin sesion asociada, si va a backlog, si atajo para reclamar o cambiar la sesion asociada a la actual. Igual otro atajo para moverlas manual, mover de backlog a in progress, de in progess a backlog y donde y de donde a in progress. Igual en donde la opcion para agregar manual la pr asociada (tenemos un panel de prs o un mecanimos para obtener las prs del proyecto, aqui podria asignarle una aberta o cerrada a la tarea). Al menos esa es mi idea en general, ayudame a encaminarla"
L3. "[Image#2] lo nombres algunos no los setea el agente y quedan muy largos, consideralo, para acortarlo o algo asi" (image: the session picker, where an unnamed session shows its whole first message). Appended as S10/D7.
L4. "o quizas ni mostrar el nombre, quizas el id es mas corto, o ninguno y guarda id por detras nomas, la idea es que se vea bien" Resolved as D7: name when set, else short id, clamped; full id stored.
L5. "igual que para task pondria un titulo y descripcion, y al agente se le manda la descripcion, y en el panel \"kanban\" se ve el tittle, y con una tecla o algo vemos el detalle. Tambien ocpion para editarla las de backlog (las in progress y done no), igual el keybindin atajos solo mostrar los disponibles en base a focus, si no puede editarla no muestra edit por ejemplo" Appended as S11-S13, D8-D10.
L2. Proposal answered with "si, adelante" after the user clarified "pi tasks es ejemplo te dije, no lo tengo ni instalare, no es dependencia". Defaults D1-D6 above were proposed and accepted.

L6 (verification rounds, T6). Three independent verification rounds ran against the implementation. Fixed and pinned by `tools/tasks-hardening.test.js`: lock ownership by pid (an alive holder is never displaced, a dead one is reclaimed at once), a failed token write releasing the lock, a write refused when the lock or the file changed underneath, the delete confirmation bound to its task id, session-listing candidates captured per listing before the await, the busy paste carrying the fresh text and refusing a task edited since (title included), stale moves carrying the expected column, a damaged board with duplicate ids or a bad counter refused, wide names clamped by columns, and the footer offering only keys that work without a session id.

Accepted limits, deliberately:
- A `gh pr create` the capture cannot prove leaves the task in progress and the person links it with `p`: a piped create (`| tee`), one behind `||`, and one that is not the last command are all refused, because a FALSE completion is worse than a missed one.
- The journal only grows: nothing compacts it. A task board pays for that and a log of this size tolerates it; a repair after a torn append is manual (back up the file, then fix or drop only the last fragment).

L7 (T7, user decision). The fourth independent verification proved the lease lock can still lose an acknowledged write when a holder is paused immediately before the rename, and that a recycled pid can block the board. The human chose an append-only journal over keeping the lease or adding an OS lock (D11): every change is appended as one line and the board is folded from the journal, so no write is overwritten and no lock exists. Accepted cost: the file grows with use and is read whole; a task board is small.

L8 (T8). The final gate proved the journal ALONE is not enough, because a record is still computed from a snapshot: sixteen processes creating at once all took id 1 and fifteen vanished, a paused move undid an acknowledged one, a paused deleted-session release cleared a newer owner and its PR, and a blank tail accepted by one read poisoned the next append. The store therefore reads BACK what it wrote and replays the transition against the fresh board until its own values are the folded state, which is what makes two simultaneous creates take two different ids; a replay the model refuses is reported as that refusal. Blanks are skipped wherever they sit, and a journal whose last line has no newline is refused rather than appended onto.

L9 (T9). The gate after L8 proved two more holes: a create whose task had been edited or deleted by another session was replayed, so an acknowledged delete came back as a second task; and a condition could be missing, empty or absent-valued, so some records applied when they should not. Now the fold records which record tokens it APPLIED, and a write is done when its own records applied — a later record legitimately superseding them is not a reason to replay. Every update and delete must carry a non-empty condition, `set` may not rewrite an id, a cleared field travels as `unset`, and absent and null compare equal. Accepted limit: sending and moving by hand on the same card at the same moment is a person's own race (the agent may receive a prompt for a task they just returned).

L10. "pero es no es un bug, es un fallo en el diseno, hay que arreglarlo.

lo que haremos sera que cuando una sesion usa un backlog esta pasa a in progress y se asocia a la session, esa sesion lo reclama y solo esa puede devolverlo a backlog. Lo que si es que cualquiera puede eliminarla. se puede eliminar cualquiera de entre los 3 stados.

Las que estan en done se queda ahi, no se pueden sacar, cualquier detalle o fix seria una nueva task.

Si la sesion de una in progress desaparecce/elimina esta task vuelve a backlog."

L11 (T10). The ownership model landed as two commits: the behaviour with its tests (`7e464e8`) and the documentation (`eb2f014`). What earlier rounds had recorded as an accepted limit — the person sending and moving the same card at once — is gone by construction, not by a new rule: while a send is in flight nobody but the owner can return the card to backlog, and before the task is sent there is no owner at all. Three consequences are worth stating because they retire old text: D4 (an orphaned card is kept, marked and claimed) is superseded by D12/D14, there is no claim transition left to test, and the journal's own `when` already refuses a stale actor, so a non-owner's move appends nothing at all rather than being undone afterwards.

L12 (T10). The first version of D14 matched a snapshot by `{id, sessionId, status}` alone and then judged the grace against the clock read AFTER the listing returned, which let a listing slower than the grace return a brand-new send to backlog: the owner returned the card and sent it again while the listing ran, and the fresh pair matched the old one. The pair now also carries the `startedAt` it was read with, and a release applies only while the card still has that exact start (a re-send always takes a new one and cannot be aged by the wait), with the grace judged between the snapshot's `startedAt` and the instant the snapshot was read. The journal needs no new rule: the release's record already carries `status`, `sessionId` and the old `startedAt` in its `when`.
