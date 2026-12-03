# codegraph-child-init — un hijo delegado inicializa el índice del checkout que recibe

Worktree `/home/jona/dev/projects/odd-worktree-worktrees/codegraph-child-init`, branch `feat/codegraph-child-init` desde `main@7728f8e`.
Lee hasta `## Log`. Cada tarea cita sus `S#`.

## Specs

S1. "si es el mismo checkkout que el principal esta demas revisar, pues se hizo al iniciar" — un hijo cuya ruta ya tiene `.codegraph` no hace nada con el índice. La existencia del índice es la prueba de que ya se preparó: no se agrega variable de entorno ni se pasa el cwd del padre, y el caso "mismo checkout que el principal" queda cubierto sin estado nuevo.

S2. "si es otro proyecto (no es un worktree) igual deberia hacer un init si le falta codegraph, pues normalmente se manda para explorarlo (como sacar ideas y es mejor con codegraph)" — un hijo delegado a **cualquier checkout git** (`.git` directorio o archivo) sin `.codegraph` lo inicializa con `codegraph init -y`, sea o no worktree enlazado del padre.

S3. "basta con asegurar el init si no existe en esa ruta" y "entoces esta demas" — el hijo sólo asegura `init`/`seed`. No se le agrega `sync` ni `index` (rebuild): un worktree enlazado cuyo main tiene índice sigue usando `seed`, que ya existía.

S4. Gates sin cambios: el rol debe poder escribir (`mayInitiateIndexWrite`: verify y los jueces nunca), el CLI debe existir, `ODD_WORKTREE_CODEGRAPH_INDEX=0` sigue apagando todo, y un directorio que no es checkout git nunca recibe nada.

S5. Nada nuevo en la tool: `worktree_create` mantiene sus parámetros (`odd`, `branch`, `base`, `copy_changes`) y sigue usando `seed` sola cuando el path es un worktree enlazado con el main indexado. No hay flag de CodeGraph por llamada.

S6. Nada de esto se await-ea en `session_start`: corre en background y la primera búsqueda del hijo lo joinea con el presupuesto de 5 s que ya existe.

## Tasks

T1 — `lib/codegraph-index.js`: `childNeedsIndex` deja de exigir worktree enlazado. S1, S2, S3, S4. · `3f8f285`
T2 — `tools/codegraph-index.test.js`: RED y GREEN de los tres caminos del hijo. S1, S2, S3, S4. · `3f8f285`
T3 — Docs: la fila del hijo en `docs/reference.md` y la invariante 19. S1-S6. · `3f8f285`
T4 — Suite completa. · `3f8f285`

## Log

L1 — Pedido del humano, verbatim:

"ya, ahi esta, si es el mismo checkkout que el principal esta demas revisar, pues se hizo al iniciar.

si es otro proyecto (no es un worktree) igual deberia hacer un init si le falta codegraph, pues normalmente se manda para explorarlo (como sacar ideas y es mejor con codegraph).

que piensas?

igual seed lo que hace es copiar el codegraph? no entendi ese comando, y la tool worktree_create usa ese seed? como copia del que nace (y que parametros admitia esa tool?)"

L2 — Autorización, verbatim: "adelante, implementalo".

L3 — Decisión aceptada en la conversación previa: el hijo asegura `init` si falta el índice en su ruta (cualquier checkout git); `sync` y `index` para hijos quedan descartados por sobre-ingeniería, porque el daemon vivo ya mantiene fresco lo que cambia y el rebuild tiene sus propios gates (sin daemon vivo, sin `rebuildInProgress`, lock probado) que en delegación se rechazan de todos modos.

L4 — Evidencia leída antes de escribir: `childWorktreeNeedsIndex` (`lib/codegraph-index.js:672-680`) exigía `worktreeOf(...).worktree`; `planIndexAction` (`:275-280`) devuelve `init` para cualquier checkout git sin `.codegraph` y `none` fuera de git; `worktreeIndexAction` (`:318-322`) devuelve `seed` para un worktree enlazado cuyo main tiene índice. `skipsSession` (`:681-687`) era el único llamador del gate del hijo.

L5 — RED y GREEN observados. RED antes del cambio: el caso "init del checkout ajeno" devolvió `{ action: 'none', ok: true }` donde el test pedía `init`; el resto del archivo en verde. GREEN después: `node --test tools/codegraph-index.test.js` 124/124.

L6 — Un test preexistente cambió de fixture, no de aserción: `S8: a child with no index in its route still warms nothing` usaba un hijo escritor sobre un checkout git sin índice, que es exactamente la conducta que S2 cambia. Se re-expresó el fixture a una ruta fuera de git —el caso que sigue saltando el trabajo de índice— y la aserción quedó idéntica (`log: []`, `warm: 'skipped'`). El aserto S8 es el mismo; el sujeto es otro.

L7 — Suite completa: `npm test` **4096 tests, 4090 pass, 0 fail**, 1 todo ajeno (`tools/prs-t15-independent.test.js:168`, un `test.todo` cuyo cuerpo corre e imprime su assert), exit 0. Nada de eso lo toca este diff.
