# tasks-issue-flag — the form's writer, a required title, and a task that creates its issue

Goal: the create/edit view of `/tasks` stops turning keys into text and refuses to save an empty
title; a task can be marked as one that must CREATE its issue, and that instruction rides in the
prompt a send dispatches, whose prose moves to a `.md`. The `odd-prompt` folder is renamed.

## Specs

- **S1** — «bug en panel tasks y es que si apreto feclha para abajo en vez de moverme a
  description se escribe ese caracter, pasa con otros flechas y nose si pasara con otras teclas.»
  and «LO de tile pone caracteces pasa con combinaciones y demas como con ctrl+c y otros, asi que
  es un bug como funcion en general ese escritor, tambien pasa en description con combinaciones.»
  The writer that puts a keystroke into a field accepts TEXT only: a keystroke carrying a control
  character (the `ESC` of a terminal sequence, the `\x03` of `ctrl+c`, any C0/C1 byte), a named
  key, a modified key (`ctrl+…`, `alt+…`, `meta+…`) or a function key is never written, in the
  `Title` field and in the `Description` field alike. `↓` on the `Title` moves the focus to the
  `Description`; `↑`, `←`, `→`, `home` and `end` on the `Title` do nothing and are never written.

- **S2** — «Si le doy create task, le doy save cuando no asigne titulo me deja crearlo pero en
  realidad no se crea, ahi deberia salir error de que falta titulo, y asi lo pongo y ahora le doy
  savbe y si se crea bien». A confirmed save whose title is empty writes NOTHING, keeps the view
  and everything typed in it, puts the focus back on the `Title` and shows the board's own line
  `a task needs a title` inside the view until a title is typed. The line disappears by itself
  once the title is no longer empty.

- **S3** — «Ademas agrega opcio en create task, con alt+i me muevo a issue y dentro tendra otro
  atajo keybinding de "create", que lo que hace es tras usarlo asignar que esa task debe crear la
  issue, tras darle ahi vuelve al principal de create task , pero le pone arriba un tag puede en
  "New task (creara la issue)" algo asi, que diga que la tag tambien tiene la instruccion de crear
  la issue.» In the issue view opened with `alt+i` from the CREATE flow, `alt+c` (`alt+c create`)
  marks the form's task as one that must create its issue, clears any related issue number, and
  returns to the create view, whose heading then reads `New task (creates the issue)`. The mark is
  the task field `createIssue`, stored as `true` and absent on a task that does not carry the
  instruction. `alt+u` (`alt+u unassign`) clears the mark as it clears a related issue, and
  assigning an issue with `enter` (or `c copy`) clears the mark, because a task relates an
  existing issue or creates its own, never both. Both keys are create-flow only.

- **S4** — «Y las task con esa instruccion se le suma al prompt que se manda con send al final, en
  el utlimo parra que decia algo del odd, que tras refinarla y question cree el odd "y la issue
  relacionada".» For a task whose `createIssue` is `true`, the closing paragraph of the dispatched
  brief reads «Once it is back, settle the open questions with me, write the ODD of this proposal
  from what it found, create the related issue and start working on it.» For every other task
  that paragraph is byte-identical to the one dispatched today.

- **S5** — «Igual es prompt si puedes extraelo como los demas a un .md, para que sea de facil
  lectura como los demas de codegraph, worktree, etc». The instruction a send dispatches is prose
  in `lib/tasks-prompt/tasks-brief.md`, read at load the way `lib/odd-worktrees-prompt.js` and
  `lib/user-identity.js` read theirs, with one placeholder (`{{issue}}`) filled with S4's clause
  and a short inline fallback used only when the file cannot be read. `lib/tasks-brief.js` keeps
  composing the seed, the separator and that text.

- **S6** — «Y el prompt de @lib/odd-prompt/odd-worktrees.md, cambiale el nombre de la carpeta a
  worktree-prompt. Es un detalle menor, es solo para orden, pero sumalo.» `lib/odd-prompt/` becomes
  `lib/worktree-prompt/` (the file keeps its name), the loader points at the new folder, the
  current docs and the suite that pins that path move with it, and `npm test` passes.

## Tasks

- [x] T1: the form's writer, `↓` on the title, the blank-title refusal, and the create view's
  `alt+c create` with its heading tag (S1, S2, S3 view half). Route: worker (view + its tests).
  Commit `1434ab5`.
- [x] T2: the `createIssue` field, the save contract, the brief's clause and its `.md` (S3 model
  half, S4, S5). Route: worker (board, store, controller, panel wiring, brief + their tests).
  Commit `7dc18e6`.
- [x] T3: the `odd-prompt` → `worktree-prompt` rename and the docs of every spec above (S6, docs).
  Route: parent. Commits `7472859` (rename) and `12ab47d` (docs).

Contract both workers implement, so their halves meet with no shared file:

1. The task field is `createIssue`, a boolean stored as `true` and ABSENT on a task without the
   instruction. `TASK_FIELDS` carries it; `isTaskShape` accepts it.
2. The view's confirmed save hands over `{ type: 'save', id, text, issue, createIssue }`, where
   `createIssue` is `true` or `false`.
3. The panel calls `controller.saveText(action.id, action.text, env, action.issue,
   action.createIssue)`.
4. `saveText(id, text, env, issue, createIssue)` builds `{ ...fields, issue, createIssue }` for a
   CREATE (`id === null`) and `{ ...fields, issue }` for an edit (the mark is create-only).
5. `board.createTask` stores `createIssue: true` only when `input.createIssue === true`.
6. `briefPrompt(task)` fills the brief's `{{issue}}` with `, create the related issue` when
   `task.createIssue === true`, and with nothing otherwise.

## Log

**L1** (the request, verbatim): «[Image#1] bug en panel tasks y es que si apreto feclha para abajo
en vez de moverme a description se escribe ese caracter, pasa con otros flechas y nose si pasara
con otras teclas.

Si le doy create task, le doy save cuando no asigne titulo me deja crearlo pero en realidad no se
crea, ahi deberia salir error de que falta titulo, y asi lo pongo y ahora le doy savbe y si se crea
bien

revisa y arregla esos 2 bugs.

Ademas agrega opcio en create task, con alt+i me muevo a issue y dentro tendra otro atajo
keybinding de "create", que lo que hace es tras usarlo asignar que esa task debe crear la issue,
tras darle ahi vuelve al principal de create task [Image#2] , pero le pone arriba un tag puede en
"New task (creara la issue)" algo asi, que diga que la tag tambien tiene la instruccion de crear la
issue. Y las task con esa instruccion se le suma al prompt que se manda con send al final, en el
utlimo parra que decia algo del odd, que tras refinarla y question cree el odd "y la issue
relacionada".

Igual es prompt si puedes extraelo como los demas a un .md, para que sea de facil lectura como los
demas de codegraph, worktree, etc»

**L2** (a requirement change): «Y el prompt de @lib/odd-prompt/odd-worktrees.md, cambiale el nombre
de la carpeta a worktree-prompt. Es un detalle menor, es solo para orden, pero sumalo.» → S6.

**L3** (a requirement correction on S1): «LO de tile pone caracteces pasa con combinaciones y demas
como con ctrl+c y otros, asi que es un bug como funcion en general ese escritor, tambien pasa en
description con combinaciones.» → the rule is the writer's, not one key's.

**L4** (a separate request, its own ODD and worktree): «en panel files igual saca lo que pinta el
fondo de los fragmentos selecionado, pues creo que solo deja ese color de fondo negro que queda
horrible, dejalo solo que le pongalo de "|" a la izquierda» → NOT part of this document.

**L5** (decisions taken while implementing, evidence): the brief's placeholder is filled by ONE
comma for an unmarked card and by `, create the related issue` for a marked one, because S4 asks
for a paragraph byte-identical to the one dispatched today and today's sentence reads
`…from what it found, and start working on it.`; the mark is create-only, so no edit can set or
take it away; and `TITLE_REQUIRED` is exported by `lib/tasks-board.js` so the view paints the one
sentence the board refuses with. Suite, measured twice: base `8e4b3bb`
unpacked with `git archive` into the OS temp directory — 4875 tests, 0 failures, 40 skipped (35
`worktree-*-guard` cases skip outside a real checkout); this branch in its own worktree — 4903
tests, 4897 pass, 0 failures, 5 skipped, 1 todo. The 24-29 failures two workers reported came from
two suites running at once in the same worktree, not from the code: every one of those files passes
alone. One real collateral of S6 surfaced that way and is fixed: `tools/worktree-write-guard.test.js`
probes "a directory that exists, a file that does not" under `lib/odd-prompt/`, so the fixture moved
to `lib/worktree-prompt/`.
