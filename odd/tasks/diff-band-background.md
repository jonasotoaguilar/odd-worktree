# diff-band-background

Feature: the `edit` card's changed rows really paint a background band, with a role
the host theme actually resolves as a background.
Branch: `fix/diff-band-background` · Worktree: `odd-worktree-worktrees/diff-band-background`

## Specs

S1. A row the call DELETED and a row it ADDED are painted as ONE background band
across the line-number gutter, the divider, the code and the row's own padding out
to the width the row was handed. The glyphs keep their current text paint on top of
the band. Today the band is selected by `toolDiffAdded` / `toolDiffRemoved`, which
the host theme cannot paint as a background, so no band is ever drawn.
User: "recuerdo que para edit implementamos que el color de fondo de la linea fuera
de color, como tipo diff de github ... pero el actual no es asi, solo pone icono de
+ y -, pero esa linea deberia ser el fondo de color, siguiendo el tema".

S2. The band's role is a token the host theme resolves in its BACKGROUND slot. Pi's
`Theme.bg(token, text)` throws `Unknown theme color: <token>` for every token whose
`THEME_TOKENS` slot is `foreground`, and `toolDiffAdded` / `toolDiffRemoved` are
foreground tokens. The only background-slot tokens are `selectedBg`,
`searchMatchBg`, `userMessageBg`, `customMessageBg`, `toolPendingBg`,
`toolSuccessBg` and `toolErrorBg`. A design that names a foreground token as a
background paints nothing, silently, on every real theme.

S3. A removed row wears the theme's ERROR background (`toolErrorBg`) and an added
row wears its SUCCESS background (`toolSuccessBg`) — the two background roles that
read as a removal and an addition and follow the theme, so no raw colour and no SGR
code is written by this package. User: "de color warning para las quitadas y el del
tema para las agregadas".

S4. A theme that cannot paint a background keeps today's plain row: no throw, no
half-open SGR, and the row stays exactly as wide as the host drew it. A second pass
over the same row stays byte-identical.

## Tasks

| # | Specs | Route | Files | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1, S2, S3, S4 | worker | `lib/diff-design.js`, `tools/diff-design.test.js`, `tools/shell-card.test.js`, `docs/reference.md` | `83e8eaf` fix(diff-design): band a changed row with a role the theme can paint |

## Log

L1 (user, verbatim): "recuerdo que para edit implementamos que el color de fondo de
la linea fuera de color, como tipo diff de github.

[Image#1] [Image#2] pero el actual no es asi, solo pone icono de + y -, pero esa
linea deberia ser el fondo de color, siguiendo el tema, de color warning para las
quitadas y el del tema para las agregadas.

se implemento mal o no se implemento? recuerdo que lo trabjaamos"

L2 (evidence, parent): the band was implemented in `f73ae20` and ships in 5.13.0
(`lib/diff-design.js:629`), but a runtime probe against the host themes of Pi 1.8.0
(`dark`, `light`, `TokyoNight`, `system`) shows `theme.bg('toolDiffAdded', 'X')` and
`theme.bg('toolDiffRemoved', 'X')` both throw `Unknown theme color: toolDiffAdded`,
while `toolSuccessBg`, `toolErrorBg`, `toolPendingBg`, `selectedBg`, `searchMatchBg`
return a real background escape. `paintBackground` (`lib/diff-design.js:148-156`)
catches the throw and returns the plain text, so no band is drawn. The existing tests
pass because their fake theme models a band for the diff tokens — a contract the host
does not honor. The card declares `renderShell: 'self'` (`lib/file-card.js:349-352`),
so it draws on the terminal background and the band is visible.

L3 (evidence, parent, after merge): the fix landed on `main` as `83e8eaf` (merge of PR
#247, `fix/diff-band-background`). Every gate on that commit was green before the merge
(`PR Check / Check PR Title`, `Check Commit Messages`, `Test` on Node 18, 20, 22 and 24),
and the suite on the worktree was `exit 0 · tests 4835 · pass 4829 · fail 0 · skipped 5 ·
todo 1`. Rendered with the real host themes of Pi 1.8.0, a removed row carries
`\x1b[48;2;91;40;42` and an added one `\x1b[48;2;37;65;49` across the whole row including
its padding, a context row carries none, and a repaint is byte-identical.
