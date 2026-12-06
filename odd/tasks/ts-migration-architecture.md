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
| T3 | Migrate `shared` module to TypeScript | S1, S2 | writers | 3 |
| T4 | Migrate `cards` + `bash` + `usage` modules to TypeScript | S1, S2 | writers | 4 |
| T5 | Migrate `files` + `tasks` + `odd` modules to TypeScript | S1, S2 | writers | 5 |
| T6 | Migrate `issues` + `testrunner` modules to TypeScript | S1, S2 | writers | 6 |
| T7 | Migrate `worktree` module to TypeScript | S1, S2 | writers | 7 |
| T8 | Migrate `codegraph` module to TypeScript | S1, S2 | writers | 8 |
| T9 | Move prompts to `assets/prompts/` and unify module directories | S2, S3 | writers | 9 |
| T10 | Split the single extension into grouped extensions, `pi.extensions` as a directory | S4, S5 | writers | 10 |
| T11 | Host decoupling: capability detection, load report, own customize panel, float/neon switch | S5, S6, S7 | writers | 11 |
| T12 | Rewrite the docs for the new structure | S2, S4 | writers | 12 |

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
- **L3** — Measured before any write: `lib/*.js` is CommonJS (153 files with `require`, 0 with `import`); `lib/shell-api/` is 39 `.ts` files already; `extensions/odd-worktree-tools.ts` is 13,376 lines in one file behind `// @ts-nocheck`; `tools/` holds 199 flat `*.test.js` plus 73 `tools/shell-api` test files, no sibling test-to-test requires, 48 tests reach `./fixtures/` and 4 reach `./_support/`.
