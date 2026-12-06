# files-tasks-prompts

ODD for three areas the human asked for in one message: the `/files` search and rows, the tasks
panel's issue flag/assignment/command/language, and two `## ODD worktrees` prompt corrections.
Branch `feat/files-tasks-prompts`, base `main@75b9005`. Delivery: single PR.

## Specs

S1. `/files` search matches like fzf: a query is a set of space-separated terms, each matched as a
subsequence of the whole path (characters in order, gaps allowed), ANDed, ranked by a score, with
no typo tolerance: «Quiero mejorar el buscador de file, que funcione como el de
/home/jona/dev/upstream/fzf-lua, donde no busca por texto exacto sino por lo que entendi por
coincidencias completas o parciales, como en al imagen que lo pintand es lo que coincide.»

S2. Result rows read `ruta/archivo` for the `files` and `ext` orders: the directory plus its `/`
in the `dim` role, the file name in the `text` role, in that order: «en evez de "filee ruta" sea
"ruta/file" con ruta en gris rol y file en blanco rol [...] Seria apr orden "files"y "ext".»

S3. The characters that matched are painted in the result label, as long as per-segment colour is
possible (it is): «analizar como en fzf-lua que al buscar pinte de los textos filtratos las letras
que coinciden, de color, tambien hay que ver si es posible, sino, no aplica.»

S4. The note a file carries grows to about five lines: `COMMENT_MAX_LENGTH` 240 -> 600 characters
(2.5x) and `COMMENT_MAX_ROWS` 4 -> 10 wrapped rows, which is the pane's display cap and elides
beyond it at a very narrow width: «el limite de
comentarios, me deja menos casi 2 lineas, es muy poco, deberian ser como 5 maximo, un 2.5 mas de lo
acutal en caracteres aprox.»

S5. The task detail shows whether the task creates its issue, and the edit view can take that mark
away again with one key that is not `ctrl+c`: «La intruccion para asiganr que se cree issue en el
prompt no aparece en el detalle de la task [...] deberia aparece para saber si la task tiene esa
instruccion extras, ademas de que edit deberia dejar de task deberia dejar sacarla si ya no la
quiero, unasignar [...] Igual que esto no sea con ctrl+c sino una tecla individual usa otra.»

S6. The dispatched text carries no issue clause for an assigned issue, and its `#`/`ISSUE (#N)`
heading is gone (decision L3): the issue lives in the panel only, and the brief changes only while
the create-issue mark is active: «lo de issue cuando tiene no va aca, va solo en el titulo junto a
la task "ISSUE (#N)". El prompt solo se modifica con opcion activa de create issue que agrega
texto para que la cree, nada mas.»

S7. An assigned issue and the create-issue mark are mutually exclusive in both directions, in the
view and in the board: «no puede tener una issue selecionada/asignada y el prompt de create issue,
si tengo la tengo con create issue y luego asigno una issue lo de create issue se saca, lo mismo si
fuera al revez.»

S8. A session whose claimed, in-progress task creates an issue has that issue associated with the
task, mirroring the PR capture: creation only, an existing assignment is never overwritten:
«deberia estar el detector de issue, como el de pr, una sesion con task ligada/in progress crea una
issue (solo creacion claro) esta se asocia a esa task, como dije igualito que como reconoce y
asigna la pr, pero aca lo hace para issue.»

S9. `/tasks` alone opens the panel; `/tasks <text>` dispatches that text plus the optimized brief,
creating no task, with no tag, no number and no issue mark (decision L4).

S10. The brief has a Spanish variant that is the default, the panel toggles es/en with one key and
shows the active language in its header, the choice persists, and `/tasks <text>` follows it:
«agrega al prompt variante en espanol y deja ese como default y pone un atajo en el panel para
aletar prompt entre es/en español o ingles, (el que manda "tasks texto" respeta el idioma que esta
en tasks igual claro) [...] quizas arrriba poner que idioma esta " ✿ Tasks · odd-worktree · es".»

S11. A dispatched panel text states the task once: the claim tag only, then the task's own title
and description, with no `# Proposal #N` heading: «EL texto esta mal si te fijas pone lo de task 2
veces [...] si es solo el claim basta ocn eso arriba para no repetir task [...] para "/tasks text"
eso del [] seria lo que no aplicaria [...] texto plano optimizado en ese caso, directo.»

S12. `workspace_root` is stated only for delegating into a worktree of this clone, nothing is
passed for a child working in this same checkout, and `repository_root` is for another repository:
«sacamos eso de for this clone a woktree, porque si es checkout actual no se pone nada [...] si es
en el mism ocheckout no se pone ninguno de los 2, asi que worlkspace queda solo cuando es delegar a
un worktree, no para el clone general, solo en worktrees y el otro si es otro path/rpoyecto.»

S13. The closing step says to pull the default branch in the primary checkout instead of updating
it: «A veces no hace update [...] decir que haga "pull" en el checkout principal que normalemnte es
main, mas especifico [...] en vez de ese update the default branch que falla a veces.»

S14. Delivery is one pull request for all three areas (decision L5).

## Tasks

- T1 [S1,S3] Subsequence matcher with scoring and match indices in `lib/files-orders.js`. Route: delegated. Status: done. Commit: d1bfc40.
- T2 [S2,S3] `directory/file` rows for `files`/`ext` with the directory dim, the name bright and the matched characters painted. Route: delegated. Status: done. Commit: d1bfc40.
- T3 [S4] Note caps at 600 characters and ten rows. Route: delegated. Status: done. Commit: d1bfc40.
- T4 [S5,S6,S7,S11] Issue row in the detail, `alt+c` toggle, one board-owned pair, brief with no heading. Route: delegated. Status: done. Commit: ef5e2e6.
- T5 [S10] Spanish brief as default, persisted language, title segment and `alt+l`, dispatch-time language. Route: delegated. Status: done. Commit: ef5e2e6.
- T6 [S8] Issue capture mirroring the PR capture, linked to the session's claimed task. Route: delegated. Status: done. Commit: ef5e2e6.
- T7 [S9,S11] `/tasks <text>`: text plus brief, no task, no tag. Route: delegated. Status: done. Commit: ef5e2e6.
- T8 [S12,S13] `## ODD worktrees` corrections and the 1,000 B budget. Route: delegated. Status: done. Commit: 057347d.
- T9 [S1-S14] Independent verification of every spec, docs updates, single PR. Route: verification. Status: in progress. Commit: none.

## Log

L1. «Quiero hacer varios cambios. Primero cambios a files panel: - Quiero mejorar el buscador de
file, que funcione como el de /home/jona/dev/upstream/fzf-lua, donde no busca por texto exacto sino
por l oque entendi por coincidencias compeltas o parciales ,como en al imagen que lo pintand es lo
que coincide. - Lo otro es si es posible cambiarle como se ve, en evez de "filee ruta" sea
"ruta/file" con ruta en gris rol y file en blanco rol ,pero quiero saber si es posible, porque
normalemente usaba · para separar color en texto, nose si cadena de texto pueda llevar color o si
"/" cumple esa separacion para cambio color, ha yque revisar, sino es posible los colores no se
cambia. Seria apr orden "files"y "ext". Adenmas tambien analizar como en fzf-lua que al buscar
pinte de los textos filtratos las letras que coinciden, de color, tambien hay que ver si es
posible, sino, no aplica. - Otro punto es el limite de comentarios, me deja menos casi 2 lineas, es
muy poco, deberian ser como 5 maximo, un 2.5 mas de lo acutal en caracteres aprox. Para panel task
- La intruccion para asiganr que se cree issue en el prompt no aparece en el detalle de la task,
pero si se manda, pero deberia aparece para saber si la task tiene esa instruccion extras, ademas
de que edit deberia dejar de task deberia dejar sacarla si ya no la quiero, unasignar, como cuando
la creo. Igual que esto no sea con ctrl+c sino una tecla individual usa otra. -
@lib/tasks-prompt/tasks-brief.md:10-11 · lo de issue cuando tiene no va aca, va solo en el titulo
junto a la task "ISSUE (#N)". El prompt solo se modifica con opcion activa de create issue que
agrega texto para que la cree, nada mas - Tambien por logica, no puede tener una issue
selecionada/asignada y el prompt de create issue, si tengo la tengo con create issue y luego asigno
una issue lo de create issue se saca, lo mismo si fuera al revez. - Igual deberia estar el detector
de issue, como el de pr, una sesion con task ligada/in progress crea una issue (solo creacion
claro) esta se asocia a esa task, como dije igualito que como reconoce y asigna la pr, pero aca lo
hace para issue. - Agrega a comando varian "/tasks texto" que "task" sola abra el panel y task con
texto mande ese promot, o sea o crea la tasks es solo para mandar una instruccion incrustandole el
prompt optimizado, sin crearla o penerle arriva la bandera y numero de tast seria para mandar mi
"text + prompt" prompt normal si lo de crear issue ni demas, simple. - Tambien agrega al prompt
variante en espanol y deja ese como default y pone un atajo en el panel para aletar prompt entre
es/en espanol o ingles, (el que manda "tasks texto" respeta el idioma que esta en tasks igual
claro), esto es solo para que lenguaje manda el prompt de la tasks, en la keybinding deberia haber
un atajo para alternar idioma y quizas arrriba poner que idioma esta " ✿ Tasks · odd-worktree ·
es" o si suguieres otra parte dime, pienso aparte de keybinding por si futuro queremos agregar mas
idiomas, AUNQUE nose si ponerlo ahi arriba o en otra parte, ve el diseno mejor con tui design skill.
- EL texto esta mal si te fijas pone lo de task 2 veces, nose que usas para lo de reclamar y mover
a in rpgrees, pero si es solo el claim basta ocn eso arriba para no repetir task, si necesitas la
tasks dentro del [] se deja como esta. Igual como de digo para "/tasks text" eso del [] seria lo que
no aplicaria, agregaria, pues seria texto plano optimizado en ese caso, directo. Para odd worktree -
@lib/worktree-prompt/odd-worktrees.md:12-13 · REcuerdo que lo modificamos, y sacamos eso de for
this clone a woktree, porque si es checkout actual no se pone nada, lo mismo para repository va si
es otro proyecto, nose cual prompt era pero lo cmabiamos y se perdio. Porque si es en el mism
ocheckout no se pone ninguno de los 2, asi que worlkspace queda solo cuando es delegar a un
worktree, no para el clone general, solo en worktrees y el otro si es otro path/rpoyecto. Pero
recuerda que prompt habiamos disenado, sino seria arreglar lo de clone por worktrees o algo asi. -
@lib/worktree-prompt/odd-worktrees.md:18-19 · A veces no hace update, quizas cambiar texto o
detalle, decir que haga "pull" en el checkout principal que normalemnte es main, mas especifico o
alguna sugerencia? en vez de ese update the default branch que falla a veces»

L2. Evidence from the screenshots: the picker shows `name  directory` today; the tasks header reads
`✿ Tasks · odd-worktree`; the detail heading reads `[tasks #15 - claim 1796573741556-01a24bfd]`.

L3. User selected «Solo el tag, sin encabezado»: a panel dispatch is the claim tag, a blank line,
the task title, description, `---` and the brief. `# Proposal #N · title (ISSUE #N)` is gone.

L4. User selected «Texto + brief, sin tag»: `/tasks <text>` sends the text, `---` and the brief in
the active language.

L5. User selected «Un solo PR» for the delivery.

L6. Explorer evidence: `matchesQuery` is `path.toLowerCase().includes(query)`; row spans are already
painted per segment (`labelOf`, `paint(theme,'dim',directory)`); `COMMENT_MAX_LENGTH=240` and
`COMMENT_MAX_ROWS=4`; the detail has no Issue row; `alt+u` clears issue and mark in the form and the
issue list while `alt+c` only sets the mark; the board keeps both fields as given; the claim tag is
built once in `lib/tasks-claim-tag.js`; the PR capture is `lib/tasks-pr-capture.js` over a succeeded
`gh pr create` observed in the extension's `tool_result`; `/tasks` refuses any argument; the prompt
file is `lib/tasks-prompt/tasks-brief.md` with `{{issue}}` gated on `createIssue`; the worktree
section is 892 B under a 900 B cap test.

L7. `odd-worktrees.md` history: `1f6289e` introduced «start the delegation from the task's checkout»,
`8ed2419` replaced it with the current «`workspace_root` for this clone», which is the wording the
human says is backwards — the lost design said a worktree of this clone, and nothing for the same
checkout.

L8. Slice boundary: 3 commits on `feat/files-tasks-prompts` — d1bfc40 (files: 329 additions, 98 deletions), ef5e2e6 (tasks: 1,723 additions, 266 deletions), 057347d (prompt: 15 additions, 12 deletions); 2,443 authored changed lines in total, delivered as the one pull request the human chose in L5 rather than as review slices. Every worker ran its own RED/GREEN and the full suite after each slice; the warm-tree counts were 5943, 5964, 5970 pass with 0 fail.

L9. Evidence the parent checked itself, not only through a worker: the S1 matcher run against real repository paths (`odd worktrres` -> both `odd-worktrees` files, `acb` -> nothing, `readme` -> `README.md`, `ReadMe`/`APP` -> nothing); the delegation paragraph of `odd-worktrees.md` read after the edit; `alt+l` handled only in the board branch with its footer entry offered by the board footer alone; `paint(theme, 'accent', ...)` the role the picker's own badge already uses.

L10. Two worker decisions the parent settled: the detail stays read-only and offers no `alt+u`, because a key that would do nothing there is what the panel forbids; and the six stale `# Proposal` assertions plus the seven language/header ones were approved with the rule that a case not about the language asserts the shape, never a Spanish pin.

L11. First independent verification (gentle-ai-verify, commits d1bfc40..057347d) exited green on the suite but reported unmet specs, and the parent triaged them instead of merging: S5/S7 — the edit form of an already-marked card carries no mark, offers no unassign and drops the mark on save, and the reverse transition (clear the issue, set the mark) was silently discarded; S8 — a successful `gh issue create -R owner/other` inside an `owner/local` checkout wrote issue 42 to the local board; S3 — when the query narrows the list to one file that row is the cursor's, and the focused row painted no roles at all; S10 — with no published store the footer still offered `alt+l lang` while the key did nothing; S1 — match indices came from a lowercased copy, so a path whose lowercase grows shifted them (`x` in `İx` reported at 2). S4's own text claimed the note is never elided, which the ten-row cap does not honour at 30 columns, so the spec now states the display cap. S13 lost the default-branch qualifier because `git pull` follows the checked-out branch's upstream; the sentence says `git pull` the default branch again (980 B, inside the 1,000 B cap). S6 — a legacy card holding both fields still sent the create clause.

L12. Correction round: three bounded fixes in parallel (files indices and focused-row roles; tasks edit-form mark, legacy brief clause and the language key's offer; both captures refusing a foreign repository through one shared check) and the prompt wording done inline by the parent.

L13. Second independent verification (commit c6a6209): S5/S7, S3/S2, S6, S13 and S4's honesty are fixed and proven by fresh probes; S8 is fixed for the reported inputs but still wrong at two boundaries, and two spec gaps remain. (a) `repositoryName` drops the host, so with origin `github.com/owner/local` a create naming `github.example/owner/local` still linked and announced. (b) A quoted `--repo=` inside a title (`gh pr create --title '--repo=owner/other'`) was read as an override, so a legitimate local create was silently never recorded. (c) `canWriteTaskLanguage` answers about the store's shape, so a native store that fails at write time keeps `alt+l` advertised while the key does nothing. (d) Smart case only recognises an ASCII capital, so `É` matches `éclair`.

L14. Second correction round: three bounded fixes in parallel — the host-aware and quote-aware repository reading in both captures, a language gate that remembers a failed write, and a Unicode-aware smart case — each with the verifier's proposed regression.
