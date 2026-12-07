# TypeScript migration, modular reorganization and extension decoupling

Feature: `ts-migration`. Worktree `ts-migration`, branch `feat/ts-migration-architecture`, base `main@20b39f3`.
Baseline before any change: `npm test` 6416 tests / 6410 pass / 0 fail / 5 skip / 1 todo; `npm run test:shell-api` 896 / 895 / 0 / 1. That combined net is the gate for every task.

## Specs

- **S1** — The package stops mixing `.js` and `.ts`: everything under `lib/` and `extensions/` is TypeScript, with no `@ts-nocheck` left on a migrated module.
- **S2** — `lib/` is grouped by module of behavior (`worktree`, `codegraph`, `odd`, `tasks`, `files`, `issues`, `testrunner`, `bash`, `cards`, `usage`, `shared`), plus `shell-api` which stays as its own module and keeps its exported paths stable. No flat dumping ground of loose files.
- **S3** — Prompt text lives under `assets/`, not under `lib/`. `lib/` holds execution only.
- **S4** — `extensions/` holds several extensions grouped by what they do, each independent, and `package.json` `pi.extensions` points at the directory so a new extension needs no manifest change.
- **S5** — An extension that needs the host degrades instead of blocking: what failed to load is reported, the rest still loads.
- **S6** — No extension depends on gentle-pi when its own feature does not need the host; codegraph attaches to the host when present and stays useful without it.
- **S7** — The package keeps its own customize panel; the float/neon design switch keeps working with default `neon` when the host is absent and syncs to the host switch when it is present.
- **S8** — `package.json` carries what a Pi package of this shape needs: `type`, devDependencies for typechecking, a `typecheck` script, `pi.image`/`pi.themes`/`pi.prompts`, `pi.extensions` as a directory, `files` covering `docs/`, and an `engines` range the toolchain can actually honor.
- **S9** — `.gitattributes` normalizes line endings: LF by default, CRLF for Windows scripts, binary assets declared.
- **S10** — Tests are the safety net: every phase keeps the same test count green (6416 + 896 at baseline). A count that drops is a lost test, not a refactor.
- **S11** — Order of work: keep behavior identical first, then migrate to TypeScript, then reorganize/refactor, then the design adjustments (customize panel, host decoupling).

## Tasks

| ID | Task | Specs | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Move the suite from `tools/` to `tests/<module>/`, update `package.json` and CI | S10 | inline | 1 |
| T2 | `.gitattributes`, `tsconfig.json`, devDependencies, `typecheck` script, package.json metadata | S8, S9 | inline | 1 |
| T3 | Relocate `lib/` into module directories as `.ts`, prompts into `assets/prompts/`, repair the tests that inspect the tree | S1-S3, S10 | inline + 1 worker | 2 |
| T4 | Type `codegraph` to zero migration-check errors | S1 | worker | 2 |
| T5 | Type `worktree` to zero migration-check errors | S1 | worker | 2 |
| T6 | Type `issues` to zero migration-check errors | S1 | worker | 2 |
| T7 | Type `files`, `tasks`, `shared`, `testrunner`, `odd` to zero | S1 | workers | 2 |
| T8 | Type `usage`, `bash`, `cards` to zero | S1 | worker | 2 |
| T9 | Wire `tsconfig.migration.json` into `typecheck` and CI once the count is zero | S8 | inline | 2 |
| T10 | Split the single extension into grouped extensions, `pi.extensions` as a directory | S4, S5 | writers | 10 |
| T11 | Host decoupling: capability detection, load report, own customize panel, float/neon switch | S5, S6, S7 | writers | 11 |
| T12 | Rewrite the docs for the new structure | S2, S4 | writers | 12 |
| T13 | Migrate `lib/image-generation/` (18 files) to `.ts` and type it to zero | S1 | worker | 4 |
| T14 | Migrate `lib/video-generation/` (41 files) to `.ts` and type it to zero | S1 | worker | 4 |

## Log

- **L1** — Jona, original request (verbatim):

> porque el plugin meacla .js y .ts? no deberia estar todo en .ts (.ts es mejor diria, auqnue la migracion seria grandee)
>
> igual nose si falta campos al package .json, ejemplo de otro proyecto: [gentle-shell package.json]
>
> Nose si require un pnpm, es mejor pnpm que npm,
>
> igual lon tst faltaria el tsconfig.json [...]
>
> y un gitatributes [...]
>
> Igual este proyecto es un paquete de pi, se que estos en general va todo en lib, pero siento que igual esta o le falta arquitectura, como que deberia agruparse, algo com arquitectura modular, segun modelo, como todo lo de codgrapht, todo lo de worktrees, algunas ya estan asi como la api, image generation. En las tools/ parace que no.
>
> Igual nose si hay .json o contratos, esos irian dentro de .json
>
> los .mjs son runtime creo, deberia ir en raiz en runtime/ quizas.
>
> Las extension no deberia ser solo una, pueden ser varias, como dijimos separadas por modulos, agrupadas segun lo que son.
>
> Con ello tambien separar las tools y exigencias segun la extension, por ejemplo lo Skill+ no necesita gentle-pi, no tenerlo no lo para. Codegraph+ si lo necesita si no lo tiene esa extensio no lo cargaria, y ahi se reportaria cuales no cargaron porque le falto gentle-pi, no bloquear todas. [...] O sea hacer que no dependeda de gentle-pi mejor, sacar dependencia, pero que si lo tiene se acopla a el y su sistmema creo que es mejor diseno, pero diria que eso verlo tras la mibracion y arquitectura, primero asegurar que lo que tenemos siga funciona bien e igual, luego de migrar a .ts reorganizar/refactorizar y luego de eso implementar los ajustes, ir por pasos para no romper nada.
>
> Igual para inregrase muchos se integran a pane customize de gentle-shell, agregaria aparte el nuestro panel customize para las opciones de este plugin [...] pero igual hay que ver opciones que eran nativa de gentle-shell, como el diseno de float/neon que renociamos y usavamos, si no tenemos gentle-shell igual lo necestiamos y habria que agregar opcion switch para elegirlo con default neon [...]
>
> Los prompt irian dentro de assets/ no dentro del lib.
>
> carpeta tools nose de que es o que va ahi.
>
> Y nose si faltan docs, igual despues del cambios habrai que actualizarlas todas.
>
> Igual como dije migrar todo a .ts sera costoso y tardado asi que asegurar test es lo principal para que no se pierda o rompa nada. Pues es migrar, reordenar, reubicar, puede que refactorizar algunas o varias (extensions sobre todo creo y otras).
>
> Algo mas parecido a la arquitectura de gentle-shell /home/jona/dev/upstream/gentle-shell, de ahi saque todo lo que te comento o la mayorai (aparte de la arquitectura esta todo .ts que es lo que decia, no mezcla .js)

- **L2** — Jona authorized the plan: "adelante con el plan, avisame cuando ya este todo terminando". This approves the sequence in the Specs, including the consequence stated in the review that S1/S8 forces `engines` to `^22.19.0 || >=23.6.0` and drops Node 18/20.
- **L4** — T1 and T2 land in one commit: they are one unit (the suite moved, plus the toolchain that runs it and checks it), and both touch `package.json`, so splitting them would have produced two half-manifests instead of one reviewable scaffolding commit.
- **L5** — Decision inside T1: the move broke 34 tests through `__dirname`-built paths, not through `require`; they were repaired by rewriting the path expressions, and two suites were restored to 6416/896 exactly. Decision inside T2: `files` does **not** gain `docs/`, because `tests/skills/package-surface.test.js` pins invariant 8 ("ships only that surface"); that is a deliberate departure from S8, whose reason is that an existing invariant owns that decision. `"type"` is also still absent: `lib/*.js` is CommonJS and `lib/shell-api/*.ts` is ESM, and removing that mix is the module-system migration, not the toolchain step.
- **L6** — T3 landed as a scripted relocation: 129 loose `lib/*.js` became `lib/<module>/<name>.ts` (15 module directories) and the 11 prompt documents became `assets/prompts/<kind>/<file>.md`. Two rewrite bugs of that script are recorded here because they cost two full suite runs: it de-duplicated repeated literals per file, leaving the second `require` of the same target unrewritten, and it rewrote literals that only *look* like module paths (a child-process source string, a `path.join(__dirname, 'fixtures', ...)` argument, and the shell-api import needle inside `tests/fixtures/load-extension.js`). The repair pass now resolves each literal against the real tree before touching it.
- **L7** — `assets` joins the shipped `files` list. Invariant 8 still pins the array, so the pin was updated rather than bypassed: prompts are read at runtime, and a package that ships `lib/` without them is broken.
- **L8** — Two TypeScript configurations, on purpose. `tsconfig.json` is `strict` and includes only `lib/shell-api/` (the module that was already TypeScript and reaches zero strict errors); a module graduates into it when its strict errors reach zero. `tsconfig.migration.json` is the honest intermediate gate: `strict: false`, `moduleDetection: "force"`, CommonJS module output, covering every migrated `.ts` file — 1403 errors at the moment the relocation landed, which is exactly the work T4-T8 close. `moduleDetection: "force"` is required because these files use `module.exports` and no `import`/`export`, so TypeScript would otherwise treat each one as a global script and report the whole package as one colliding scope.
- **L9** — T3-T8 land in ONE commit of 312 files / 2694 added lines, past the ~400-line slice, on purpose and recorded here. 140 of the files are pure renames (`lib/<name>.js` to `lib/<module>/<name>.ts`), and the rest are type annotations written by ten workers on top of those same files, so no intermediate state exists that passes the suite: a commit with the move but without the annotations is byte-for-byte the same files, and a commit with the annotations but without the move does not exist. The review aid is the evidence, not the slicing: per-module `tsc` goes from 1403 to 0, `tsconfig.migration.json` and the strict `tsconfig.json` both report 0, and the suite is 6416 / 6410 pass / 0 fail with the shell API at 896 / 895 / 0, identical to the baseline.
- **L10** — Three defects found while closing T3-T8, each caught by a verifier and not by the author of the change: (1) `libRequire` in `extensions/odd-worktree-tools.ts` loaded modules by BARE FILE NAME (79 distinct names) and the relocation script only rewrote paths, so 26 module loads failed silently; `libRequire` now resolves a bare name against the grouped layout, and a path that exists as given still wins, which keeps the `GENTLE_WORKTREE_LIB_DIR` test override working. (2) `tests/tasks/tasks-cross-process.test.js` evaluates a source string in a child whose cwd is the repo root; the repair pass had made its `require` relative to the test file. (3) `pnpm` with `autoInstallPeers` on installed the three host packages and their whole tree as dependencies and aborted on `protobufjs`; `pnpm-workspace.yaml` turns it off, which leaves the lockfile at `typescript` and `@types/node` only.
- **L11** — `tsconfig.migration.json` lists only the twelve module directories and leaves `extensions/` out: the extension is `// @ts-nocheck`, it adds nothing to the gate, and including it pulled `lib/shell-api/` in transitively under the lax CommonJS settings, which reported 144 errors in code that is clean under `tsconfig.json`. `pnpm typecheck` runs both configs. The extension joins the gate when T10 splits it and its parts lose `@ts-nocheck`.
- **L12** — Delegation rule that cost ten workers and a user interruption: a child's `Allowed edit surfaces` is relative to ITS root, which is the session cwd unless `workspace_root` is passed. Every `subagent_run` to a worktree passes `workspace_root`; `subagent_list_tasks` shows each child's `cwd` and it was checked after launching. The same rule is now step 2 of the `## ODD Worktrees` prompt (commit `8f67210`, branch `fix/odd-worktrees-prompt-delegation-root`).
- **L3** — Measured before any write: `lib/*.js` is CommonJS (153 files with `require`, 0 with `import`); `lib/shell-api/` is 39 `.ts` files already; `extensions/odd-worktree-tools.ts` is 13,376 lines in one file behind `// @ts-nocheck`; `tools/` holds 199 flat `*.test.js` plus 73 `tools/shell-api` test files, no sibling test-to-test requires, 48 tests reach `./fixtures/` and 4 reach `./_support/`.
- **L13** — Mechanism decision for T10b, approved by Jona ("continua", after the proposal and the look at gentle-shell): groups that read state another group writes (`files` seams read by the tasks board, the `Card file` design, the file card and the ODD rail; the `before_agent_start` / `session_start` / `session_shutdown` blocks of comments, identity and usage) cannot be extracted by moving code. Pi loads entries in `readdirSync` order with separate module instances, so there is no "base extension that loads first". gentle-shell shares state through process-wide `Symbol.for` slots created with `??=` (about 25 of them) and signals through `pi.events`. `lib/extension-support/process-slot.ts` is that pattern: `processSlot(name, create)` for shared state, and `registerPiece` / `piecesOf` for ordered contributions (priority, then registration order; re-registering an id replaces the piece, so a reload never doubles one). The core keeps the single handler of each shared event and runs the pieces in priority order, which replaces the factory-order contract the monolith had. The two strict configs: `lib/extension-support/**` joins `tsconfig.json`.
- **L14** — `files` is the first group extracted over the process slot (commit below). Its two mutable loaders, `filesTuiLoader` and `filesAgentLoader`, were read by the tasks board, the `Card file` design, the file card and the ODD rail, so they now live in ONE slot, `odd-worktree/files-seams/v1`, in `lib/extension-support/files-seams.ts`; the monolith re-exports `setFilesTuiLoader` / `setFilesAgentLoader` unchanged and the 15 test call sites did not move. `checkoutState`, `isLiveGitRecord`, `notGitRepositoryLine` and `openExternalSuspended` moved to `lib/extension-support/` because both sides use them. Rule learned, and the way it was caught: a module in `lib/extension-support/` must never call `libRequire`. The fixture imports such a file outside the entry's own graph, so it gets a second `lib-seam` instance whose first call purges the require cache the entry already bound; `tests/odd/odd-panel-wiring.test.js` failed on it. Such a module takes what it needs from its caller. Also: the entries stay `@ts-nocheck`, the fixture composes them into one module, so top-level names must be unique across entries.
- **L15** — Host coupling measured for T11: the package imports nothing from gentle-pi or gentle-shell. Every host surface is reached through `Symbol.for` slots, `pi.events`, env vars or files, each behind a presence guard that degrades and none that throws. What does not exist yet: an own customize panel (every row hangs from the host's `gentle:customize`), an own float/neon switch (the card style is host-owned and only read, `lib/cards/card-style.ts`, falling back to float), and one presence predicate instead of per-site checks.
- **L16** — `skills` is the first group extracted over the piece registry, and the pattern for the rest: the CORE keeps the position. At the exact point the monolith registered each skills `pi.on`, it now registers ONE observation that runs `piecesOf("odd-worktree/skills/<event>")` in priority order, the first answer ending the chain (`tool_call`: the first refusal). The entry registers its handlers as pieces and nothing else, so Pi's `readdirSync` load order no longer matters. Invariant 22 holds (worktree guards before the skill-read guards; the skill `input` guard after `guardTasksClaimedInput`) and `tests/skills/skill-ordering.test.js` proves it by loading the two entries in both orders against one host. The one mutable thing the group shared, `skillTriggerSession`, sits behind the slot `odd-worktree/skill-trigger-session/v1` and is cleared by the core's `session_shutdown`. The entry keeps the shell-API slot gate and the `Skills+` read the monolith had, at the same moment, and imports `lib/shell-api/api.ts` so a first load does not read the switch as absent. Three hook-count pins were re-pointed at the new mechanism with their claim intact.
- **L17** — `comments` and `identity` leave the monolith over the same registry. The core keeps the single `before_agent_start` handler and its two inline blocks (ODD worktrees, CodeGraph + bash) and asks `runPromptPieces` at the two points the other blocks sat, so the four blocks keep their order whatever order Pi loads the entries in (`tests/shared/prompt-blocks-ordering.test.js`, both load orders). Unlike the skills chain, prompt pieces all run and mutate the event; none ends the chain. The `message_end` handling of `gentle-agents.result` was judged the ODD session's, not identity's (it calls `syncOddAssociation` and `refreshOddRailNow`), and stays in the core. `/identity`'s one repaint crosses entries through the plain-holder slot `odd-worktree/prompt-repaint/v1`. Lesson that broke three suites until it was found: an entry whose FIRST `libRequire` runs at event time purges the lib require cache in the middle of a session and drops the seams other suites patched (`setGhRunner`, `setGitRunner`); every entry makes its first `libRequire` at registration.
