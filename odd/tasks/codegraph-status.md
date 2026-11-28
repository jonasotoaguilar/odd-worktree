# CodeGraph: status-driven index decision (C1) + daemon por ruta (C2)

Feature document. Worktree `odd-worktree-worktrees/codegraph-status`, branch `feat/codegraph-status` desde `main@bd4642b`.
Lee hasta `## Log`. Cada tarea cita sus `S#`.

## Specs

S1. "al iniciar sesion en el cwd revisa si es proyecto git o worktree, si lo es luego pasa a revisar codegraph" — al abrir sesión, el cwd se considera sólo si es un checkout git (`.git` directorio, o `.git` archivo en un worktree enlazado). Un directorio que no lo es **nunca se reconstruye** (`index`); si ya tenía `.codegraph` se lo sincroniza como antes (comportamiento previo, no una acción nueva de esta entrega), así que nunca se inicializa ni se reconstruye fuera de un checkout.

S2. "si no esxiste .codegraph hace init"

S3. "si existe revisa lo de status ver que este conicidiendo con la version del mcp de codegraph o cli, si es mas antigua, por ejemplo es de la 1.6.0 y tengo la 1.6.5 hcace el idex" — con `.codegraph/` presente se consulta `codegraph status -j`; si el índice lo construyó un engine anterior (`builtWithVersion` / `builtWithExtractionVersion` ≠ `currentExtractionVersion` / `reindexRecommended: true`) o quedó truncado (`state: "failed"` | `"partial"`), la acción es `index` (rebuild total), no `sync`.

S4. "si coincide la version hace un sync"

S5. La reconstrucción corre sólo cuando es seguro (diseño aceptado en L1): sin daemon vivo en ese checkout, `state` distinto de `"indexing"`, sin `rebuildInProgress`, con el lock de init disponible. Cuando no es seguro no se toca el índice: se informa.

S6. "Y el mensaje es claro de lo que hace no un "Codegraph ready" generico sino un "Codegraph ready: init/index/sync" que salga que hizo" — el aviso de cierre nombra la acción realmente ejecutada (`CodeGraph ready: init` | `: index` | `: sync`), y los caminos que no escribieron dicen qué pasó en vez de un "ready".

S7. "Esto igual asincrono, que no retrase arranque de pi" — nada de esto se await-ea en `session_start`; el host recibe el handler y sigue.

S8. "calentar el daemon por ruta, y que si hay varios agentes en misma ruta use solo un daemon y esto aplica para delegaciones y sesiones principales" — el warm-up es por ruta, en sesión principal y en children, y reusa el daemon vivo del registro en vez de crear otro.

S9. "quiza ya tiene un proxy/daemon para esto o algo asi por ruta compartida entre sesiones y estamos sobreingenierisando" — verificado en upstream `src/mcp/daemon.ts:1-40`: ya existe un daemon detached por project root con N clientes MCP concurrentes sobre un socket, un solo `MCPEngine` (un watcher, un writer SQLite), refcount por cliente y linger de 300 s tras el último; el proxy es por proceso de host y es un pipe delgado. No se agrega proxy propio: sólo warm-up por ruta.

S10. **DROPPED — no autorizada.** El entry de `mcp.json` se queda con `toolExposure.codegraph_explore: "direct"`. Ver L8.

## Tasks

T1 — `lib/codegraph-status.js`: parseo defendido de `status -j` y clasificación pura (`complete` | `rebuild` | `unsafe` | `unknown`) + test. S3, S5.
T2 — `lib/codegraph-index.js`: la rama `sync` consulta status y elige `index`/`sync`, con los gates de seguridad y el run acotado. S3, S4, S5.
T3 — Avisos: `CodeGraph ready: init|index|sync` y las variantes honestas (reconstruido, no seguro, falló). S6.
T4 — `prepareProject`: warm por ruta cuando el índice ya existe, incluso si el trabajo de índice se saltea (children y principal). S8.
T5 — Docs (`docs/reference.md`, invariantes) junto al comportamiento. S1-S9.
T6 — **DROPPED.** `exposure` a nivel server en el entry MCP: el humano dijo que no (L8). El código y los tests quedaron revertidos a `toolExposure`.

Commit 1: T1+T2+T3+T5 (C1). Commit 2: T4+T5 (C2).

## Log

L1 — Pedido del humano, verbatim:

"pero pon eso entonces, al iniciar sesion en el cwd revisa si es proyecto git o worktree, si lo es luego pasa a revisar codegraph, si no esxiste .codegraph hace init, si existe revisa lo de status ver que este conicidiendo con la version del mcp de codegraph o cli, si es mas antigua, por ejemplo es de la 1.6.0 y tengo la 1.6.5 hcace el idex que dices, si coincide la version hace un sync. Y el mensaje es claro de lo que hace no un "Codegraph ready" generico sino un "Codegraph ready: init/index/sync" que salga que hizo. Esto igual asincrono, que no retrase arranque de pi. Eso para C1.

Para c2 esta bien, calentar el daemon por ruta, y que si hay varios agentes en misma ruta use solo un daemon y esto aplica para delegaciones y sesiones principales, diria que habria que hacer un proxy compartido al que se suscriban las sesiones de pi, que ahi revise la sesion ruta si hay un daemon y lo registra la sesion cosa de que hay 2 sesiones a un daemon si la que lo creo/inicio para/se baja, la otra no lo pierda. Y lo mismo con delegacion, si delega a otro cwd el proxy lo levanta el daemon si no tiene ese cwd y suscribe la sesion/delegacion, asi si hay varios delegados en misma ruta comparten daemon, y cuando mueren todas las de ese cwd ahi se baja el daemon de ese cwd. Asi igual optinmizamos el consumo de ram/cpu al no tener muchos daemon, y ver y agilizamos la primera consulta al tenerlo ya levantado, aunque hay que ver ahi lo de como lo levanta el mcp, que detecte que ya existe en esa ruta, bueno ahi tienes el repo de codegraph para revisar todo esto y disenar una idea, quiza ya tiene un proxy/daemon para esto o algo asi por ruta compartida entre sesiones y estamos sobreingenierisando."

L2 — Hechos verificados antes de escribir código (evidencia, no memoria): `codegraph status -j` en el CLI instalado trae `index.builtWithVersion`, `builtWithExtractionVersion`, `currentExtractionVersion`, `reindexRecommended`, `state`, `pendingRefs` y `worktreeMismatch`; costo medido 142-152 ms sobre 351 archivos / 63 MB. `codegraph index [path]` acepta `-q`, exige estar inicializado y niega home/root sin `-f` (`src/bin/codegraph.ts:1006-1016`). El server MCP declara UNA tool (`codegraph_explore`), medido con `tools/list` sobre 1.6.5.

L3 — C2 corregido por evidencia: el daemon compartido por root con refcount, linger 300 s, backstop 30 min y proxy por host ya es de upstream (S9). Lo único que falta de nuestro lado es calentar por ruta.

L4 — Pedido del humano sobre el entry MCP, verbatim:

"me parece igual otro ajuste agrega

        \"codegraph\": {
            \"enabled\": true,
            \"args\": [
                \"serve\",
                \"--mcp\"
            ],
            \"command\": \"codegraph\",
            \"toolExposure\": {
                \"codegraph_explore\": \"direct\"
            }
        },

acualmente es asi pero diria mejor que sea asi

        \"codegraph\": {
            \"enabled\": true,
            \"args\": [
                \"serve\",
                \"--mcp\"
            ],
            \"command\": \"codegraph\",
            \"exposure\": \"direct\"
        },

asi el mcp completo queda direct, por si agregan mas tools"

L5 — Cambio de requisito registrado: dos spec viejas quedan superadas. (1) "the decision is by path: an existing .codegraph is synced" pasa a: se lee `status -j` antes de escribir (S3/S4/S5), y (2) "direct callability is the per-tool toolExposure map, never an entry-level exposure" pasa a `exposure: "direct"` (S10). Sólo se reescribieron esas dos: el resto del contrato de esos módulos queda igual.

L6 — Evidencia para la decisión de S3 (no semver, extracción): este mismo repo tenía `builtWithVersion: 1.6.0`, `builtWithExtractionVersion: 25`, `currentExtractionVersion: 29`, `reindexRecommended: true` con el CLI en 1.6.5, o sea que el upgrade SÍ pidió rebuild. `isIndexStale()` en upstream es `extractionVersion < EXTRACTION_VERSION` (`src/index.ts:2299-2304`), así que una diferencia de versión de paquete sin cambio de extracción NO se reconstruye: se reporta y se sincroniza.

L7 — Suite: `npm test` 3680 tests, 3673 pass, 1 fail (una expectativa de `mcp.json` que seguía pidiendo `toolExposure`), 1 todo ajeno. Corregida esa expectativa; `tools/codegraph-agent-tools.test.js` 19/19 y `tools/codegraph-mcp-config.test.js` 13/13.

L8 — Corrección del humano, verbatim: "te dije que c3 no / que no entediste?" y "lo de c3 no lo necesitamos, ya esta bien lo que teniamo de toolexposure". C3 nunca estuvo autorizado: el picker se canceló y el mensaje siguiente autorizó sólo C1 y C2. Revertido: `git reset --soft bd4642b` + restauración de `lib/codegraph-mcp-config.js`, sus dos tests y las líneas de docs, que vuelven a `toolExposure.codegraph_explore: "direct"`. T6 y S10 quedan DROPPED.

L9 — Hallazgo crítico del verificador independiente, y arreglado en esta rama: `codegraph index` **reemplaza** la base que recibe. Con `ulimit -f 64` sobre CodeGraph 1.6.5 real, un `index -q` de arranque falla y deja el índice viejo (196608 bytes usables) convertido en 36864 bytes corruptos, con `codegraph status -j` saliendo 1 por `no such table: project_metadata`; el `sync` de la misma rama no toca nada. `rebuildIndex` ahora copia el índice a `.codegraph/.rebuild-backup` antes de reconstruir, lo repone si el rebuild no vuelve, y **no arranca** si la copia no se puede hacer (`unprotected`). El pipe de stdout capturado se destruye al terminar, también en timeout.

L11 — Segunda vuelta del verificador sobre c6a1a19: 156/156 y surface 26/26; con `ulimit -f 64` el DB de 196608 bytes sobrevive porque la copia falla y el rebuild se saltea (`unprotected:true`), y con `ulimit -f 256` + 250 archivos nuevos el rebuild real falla, `restored:true`, hash idéntico y `status` posterior sale 0. Pero quedaba un agujero real en el camino de fallo: se consultaba `codegraphBusy` y, si respondía sí, se **descartaba** la copia (`lib/codegraph-index.js:790-792`); con un marcador inyectado durante la toma del lock, el proceso que muere todavía lee como escritor vivo y el DB quedaba en 4096 bytes. Arreglado en `c0d6aec`: un rebuild fallido se repone **sin condición** — la copia existe para deshacer el fallo de esta corrida, y un rebuild ajeno que realmente esté corriendo reescribe la base igual. Un rebuild sigue sin *arrancar* si otro escritor tiene el índice. Test nuevo: fallo con lock vivo durante el run → `restored:true`, bytes idénticos, `joined` indefinido.

L12 — Tercera vuelta del verificador (sobre c6a1a19, antes de c0d6aec) y lo que se arregló acá: (1) **S1** — un directorio que no es checkout git con `.codegraph` ya no se reconstruye: se sincroniza como siempre; el rebuild exige `.git`. (2) **S3** — un reporte que sólo trae los dos stamps (`builtWithExtractionVersion` < `currentExtractionVersion`, o sin stamp) también pide rebuild, y un veredicto explícito del CLI no se revisa nunca. (3) **S5** — al reponer se borran primero los archivos que la copia no tiene (un WAL que escribió el run fallido, que SQLite reproduciría sobre la base restaurada) y la copia **no se descarta** si la reposición falla (un ENOSPC en el restore dejaba sin backup y sin índice). (4) **S6** — un `run` que lanza es un rebuild fallido: se repone el índice y no escapa excepción. (5) **S8** — el opt-out documentado (`ODD_WORKTREE_CODEGRAPH_INDEX=0`) tampoco calienta daemon, y no se calienta mientras otro run es dueño del índice (joined/coalesced/queued/unavailable). Sigue **pendiente y a propósito**: el gate "sin daemon vivo" (L9/L11) y el reuso de `run` inyectado como seam de test, que en producción nunca ocurre (session.js no pasa `run`).

L14 — Cuarta vuelta del verificador y lo que cerró: quedaba un TOCTOU real (se miraba el lock de CodeGraph antes de tomar el nuestro y copiar, y **no se volvía a mirar antes de lanzar**: un escritor que aparecía en esa ventana igual veía correr `index -q`) y el lock de la propia package **fallaba abierto** ante un error distinto de `EEXIST`, dejando entrar dos rebuilds a la vez. Arreglado: el retorno no probado del lock ahora se distingue (`unproven:true`, sin cambiar la semántica de init/sync) y un rebuild no arranca sin prueba de exclusividad (`lockUnproven`, con su aviso); y se re-chequea el escritor de CodeGraph **después** de copiar y antes de lanzar. Tests nuevos: escritor que aparece durante la toma del lock → no se lanza nada; lock no probado → no se lanza nada.

L13 — Suite final de esta rama: \(npm test\) **3690 tests, 3684 pass, 0 fail**, 1 todo ajeno; \(node --test tools/codegraph-index.test.js tools/codegraph-status.test.js\) 131/131.

L10 — Corte de entrega: el hook de commits marcó **797 líneas autoradas en 2 commits** sobre `origin/main`, pasado el corte de ~400. La forma de entrega (un PR o dos encadenados) se decide al publicar; esta rama no se pusea ni se abre PR sin decisión del humano.
