# files-added-line-text

Feature: the `/files` preview paints a line the comparison added WHOLE — its text
too — in the `edit` card's addition role, never by a background band, never by
marking the number alone.
Branch: `feat/files-added-line-text` · Worktree: `odd-worktree-worktrees/files-added-line-text`

## Specs

S1. In the `/files` preview, a line the comparison ADDED wears the one foreground
role `toolDiffAdded` (`ADDED_LINE_ROLE`) across the WHOLE row: the reserved `+`
cell, the line number, the gutter gap and the line's own CODE text — every wrapped
row that line paints. No background band is used for the diff. The mark column
(`▏`) is the fragment column and keeps the roles it has today. A line outside the
added ranges paints exactly as today.
User: "modifi panel files, la linea nuevas acualmente se marca con +linea con + y
linea pintada, mejor haz que toda esa linea se pinte, el texto. como lo hace edit
[Image#1] asi se disntigue mejor"

S2. An added line carries no syntax colour of its own: the highlighter's paint is
dropped for that line and its PLAIN source text is what the role paints, exactly as
the `edit` card paints a changed row. Every other line keeps today's highlight, and
a pane with no added ranges paints byte-identically to today.

S3. The role costs no column (the row keeps the width the host gave it), the pane
still carries no background for the diff — the focus band stays its only background
— and a second pass over the same input is byte-identical.

## Tasks

| ID | Spec | Route | Surface | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1, S2, S3 | worker | `lib/files-preview.js`, `tools/files-preview.test.js`, `docs/reference.md` | this commit |

## Log

L1 (user, verbatim): "modifi panel files, la linea nuevas acualmente se marca con
+linea con + y linea pintada, mejor haz que toda esa linea se pinte, el texto. como
lo hace edit [Image#1] asi se disntigue mejor"

L2 (evidence, parent): on `main@1210dbc` the preview marks an added line with a `+`
cell left of its number and paints only that cell and the number with
`ADDED_LINE_ROLE` (`lib/files-preview.js:107` `ADDED_MARK`, `:117`
`ADDED_LINE_ROLE`, applied at `:707-711` in `contentCellAt` through
`contentCells` whose text cell is hardcoded `role: 'text'`), so the code text keeps
its neutral (or syntax) paint. The `edit` card's rule is the reference
(`lib/diff-design.js` S1: marker, number, divider and code in one foreground run, a
changed row carrying no syntax colour of its own). `previewLines` keeps only the
painted text, so the plain source line has to travel with it for S2.
