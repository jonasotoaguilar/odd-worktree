# file-card-heading

Three follow-ups on the `Card file` / file card surfaces: the write heading's line count, the role the
counts wear, a plain `read` that keeps Pi's own call row, and the syntax colour the three tools'
output previews must keep.
Worktree `odd-worktree-worktrees/file-card-heading`, branch `fix/file-card-heading`.

## Specs

- S1: "me falto en odd y skills para tool write que sakga como write normal, que lineas escribe" — the
  card heading that names a skill or an ODD artifact states, for a `write`, how many lines it wrote, the
  way the host's own write row does: `odd · write files-open-latency.md (n lines)`.
- S2: "Y cambia el color de rol a muted para edit normal y odd/skills, que sea muted no warning, para lo
  de las lineas" — every line count on that heading (`(n lines)`, and the `(+N · -M)` an edit states) is
  painted in the theme's `muted` role, never `warning`.
- S3: "[Image#5] asi es el base, asi deberia verse, normal, es solo el output maximisazdo de la tool que
  cambia" — a `read` whose path names no skill and no ODD artifact keeps Pi's own call row (`≡ read
  ~/dev/projects/…/file-card.js:90-369` with the host's `ctrl+o to expand` hint). The card supplies only
  that read's OUTPUT pane; it invents no heading of its own.
- S4: "que las 3 sigan color la preview del output segun el lenguaje como lo hace el preview de panel
  files, lo pedi eso, nose porque no esta … para tool read, write y edit" — the output preview of `read`,
  `write` and `edit` is syntax-coloured by language and theme exactly like the `/files` panel preview.
- S5: "con la excepcion de edit, que tiene su diff color extra ademas para linea nuevas y quitadas" — an
  `edit` preview keeps its extra diff colour for added and removed lines, on top of the language's own
  syntax colour. Nothing about that diff colour is dropped or replaced.

## Tasks

- [x] T1 (S1, S2) route: writer. The identity heading states a write's line count and every count wears
  `muted`. The `Card file` design's own counts (`✎ write … (n lines)`, `✎ edit … (+n · -m)`,
  `lib/diff-design.js`) wear the same `muted` — "edit normal" in S2.
  Commit: `fix(file-card): the write heading states its line count in muted`.
- [ ] T2 (S3) route: writer. A plain `read` keeps the host's own call rows; only its body is the pane.
  Commit: `fix(file-card): a plain read keeps the host's own call row`.
- [ ] T3 (S4) route: explorer then writer. Diagnose why the pane body is not syntax-painted in a live
  host, then make the three tools' previews as coloured as `/files`.
  Commit: `fix(cards): colour the file previews by language`.

## Log

- L1 (user): "me falto en odd y skills para tool write que sakga como write normal, que lineas escribe. Y
  cambia el color de rol a muted para edit normal y odd/skills, que sea muted no warning, para lo de las
  lineas"
- L2 (user): "igual nose porque me cambiaste tool read, le cambiaste el color e icono, cuando habia
  pedido en su momento solo el output el cual ademas no sigue el tema, no tiene colo como en edit, write
  igual deberia tenerlo."
- L3 (user): "[Image#5] asi es el base, asi deberia verse, normal, es solo el output maximisazdo de la
  tool que cambia"
- L4 (user): "que las 3 sigan color la preview del output segun el lenguaje como lo hace el preview de
  panel files, lo pedi eso, nose porque no esta [Image#6], para tool read, write y edit"
- L6 (user): "con la excepcion de edit, que tiene su diff color extra ademas para linea nuevas y
  quitadas"
- L7 (parent, completing S2): the writer's surface excluded `lib/diff-design.js`, so the `Card file`
  design's own counts still wore `warning` — and S2 names "edit normal", which IS that design
  (`✎ edit lib/app.js (+2 · -1)`). Changed `headingRow` and `headingWithCount` to paint the count
  `muted`, with the two comments and the six assertions in `tools/diff-design.test.js`; the docs said
  the two cards stated the fact "in the same colour", which is now true.
- L5 (evidence, base commit `5c75011`): `plainReadHeading` (`lib/file-card.js`) is the `✿ read · path:range`
  heading that replaced Pi's own row, and `headingSegments` paints the counts in `warning`. The `/files`
  preview colours through the same `filesAgentSeam` highlighter.
- L8 (parent, evidence measured on the worktree): `node --test tools/file-card.test.js
  tools/diff-design.test.js tools/package-surface.test.js` 171 tests, 0 fail; `npm test` 3663 tests,
  0 fail, 5 skipped, 1 todo; `node --test tools/shell-api/*` 893 tests, 0 fail, 1 skipped. All green as
  the PARENT: the writer's 15 failures were its own child env (`GENTLE_PI_AGENTS_CHILD=1`) hitting the
  worktree guards, and the same four guard files pass in this worktree (131/131) and on a clean `main`.
  NOT verified: a live Pi TUI, so the colour is proven through the registered resolver's render path and
  an injected highlighter, not on screen.
- L9 (slice): T1, T2 and T3 land in ONE commit, `ae011d7`, 447 authored changed lines — 47 over the
  ~400-line slice. They are three rules of one file and one test suite, so a split would have to cut
  hunks of the same file into commits that do not pass on their own. Recorded here as the slice
  boundary; the delivery shape (one PR or a chain) is a publishing decision.
