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

Decisions (L2): D1 command `/tasks`, shortcut `alt+t` (env override). D2 storage `<git-common-dir>/pi-tasks-board.json`, atomic write plus a `version` for concurrent sessions. D3 send with `x`: direct when the agent is idle, else paste into the input and move to In progress only when the person sends. D4 orphaned In progress stays with a "no session" mark, `c` claims it, `<` returns it to Backlog. D5 a session forked by `/warp` counts as the owner's descendant and takes over the task. D6 the board works without `gh`; only the PR picker and open-in-browser need it. D7 the session label under a card is the session name when it has one (clamped to one line with an ellipsis), else the short id (first 8 characters); never the first message. The full id is always what is stored (S10, L4). D8 the prompt sent to the agent is the task's description, or its title when it has none (S11). D9 only a backlog task can be edited (S12). D10 the footer lists only the keys the focused task can use (S13).

## Tasks

| ID | Specs | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1, S6, S7, S8, S12 | Store and model: shared document, atomic versioned write, pure transitions (edit only in backlog), tests | `7893f4f` |
| T2 | S3, S4, S5, S11, S13 | Kanban view: three columns, counts, title on the card, grey session/PR line, detail view, footer showing only the focused task's available keys, tests | `c29dbf3` |
| T3 | S2, S4, S7, S8, S11, S12 | `/tasks` command, `alt+t`, overlay mount, create/edit form (title + description, edit only in backlog), send (`x`), claim, manual moves | `e701004` |
| T4 | S5, S9 | PR capture from `gh pr create` bash result and the PR picker (`p`) | `71b2af7` |
| T5 | S6, S7, S10 | Session resolution: live names with short-id fallback and clamping, deleted sessions, `/warp` descendants; docs and invariants | `c28b0da` |

## Log

L1. "/home/jona/dev/upstream/pi-tasks me gustaria agregar un nuevo panel de que el funcionamiento sea como pi task, donde puedo crear un listado de tareas por proyecto (o sea se comparte entre todas las sessiones del mismo proyecto git en simultaneo). En ese ejemplo de pi task el panel es abajo pero yo quiero que sea en tipo popup como el de files o customize. Y que la presentacion sea como estilo kanban el panel de la tui design, ... pero la nuestra tendera solo 3 vistas, donde a la izquierda estan las tareas listado creadas, el \"backlog (n)\" luego a la derecha estan las \"In progress (n)\" y a la derecha el ultimo las \"done (n)\". Y haremos que funcione asi, todas las tareas creadas van a backlog, y con un keybinding se manda esa tarea al agente, se pega en input y manda mensaje (o manda directo nose como funciona), y ahi pasa a \"In progress\" con abajo en gris el id de la sesion o mejor el nombre de la sesion que lo trabaja (se guarda por detras el id pero se muestra el nombre), y por ultimo done, para pasar a done se debe capturar que termino, y eso se captura cuando se detecta que se la sesion asosiada a esa task crea una pr (ahi captura el bash), cuando la crea pasa a done y abajo en gris ademas de la sesion sale la \"pr #N\" que lo cerro. Igual como dije guarda/asocia la task a una sesion, pero puede que el usuario borre la sesion, ahi hay que ver como manejarlo, si una done pierde su sesion (deja de existir) se borra y se dejara null nomas, ya no se muestra sesion asociada, hay que ver como, lo dificil es in progress, ahi si se elimina la session asociada y quedo en in progress hay que ver si se queda ahi sin sesion asociada, si va a backlog, si atajo para reclamar o cambiar la sesion asociada a la actual. Igual otro atajo para moverlas manual, mover de backlog a in progress, de in progess a backlog y donde y de donde a in progress. Igual en donde la opcion para agregar manual la pr asociada (tenemos un panel de prs o un mecanimos para obtener las prs del proyecto, aqui podria asignarle una aberta o cerrada a la tarea). Al menos esa es mi idea en general, ayudame a encaminarla"
L3. "[Image#2] lo nombres algunos no los setea el agente y quedan muy largos, consideralo, para acortarlo o algo asi" (image: the session picker, where an unnamed session shows its whole first message). Appended as S10/D7.
L4. "o quizas ni mostrar el nombre, quizas el id es mas corto, o ninguno y guarda id por detras nomas, la idea es que se vea bien" Resolved as D7: name when set, else short id, clamped; full id stored.
L5. "igual que para task pondria un titulo y descripcion, y al agente se le manda la descripcion, y en el panel \"kanban\" se ve el tittle, y con una tecla o algo vemos el detalle. Tambien ocpion para editarla las de backlog (las in progress y done no), igual el keybindin atajos solo mostrar los disponibles en base a focus, si no puede editarla no muestra edit por ejemplo" Appended as S11-S13, D8-D10.
L2. Proposal answered with "si, adelante" after the user clarified "pi tasks es ejemplo te dije, no lo tengo ni instalare, no es dependencia". Defaults D1-D6 above were proposed and accepted.
