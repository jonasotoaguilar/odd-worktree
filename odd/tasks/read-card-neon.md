# read-card-neon

Feature: with the `Card file` design on (`Card file` = `color`), the `read` tool
card renders with MIXED colours — several colours bleeding into one row, a "neon"
look — and with that switch off the same card is fine. The host theme named
`float` shows it too.
Branch: `fix/read-card-neon` · Worktree: `odd-worktree-worktrees/read-card-neon`

## Specs

S1. With the `file` design selected, a `read` tool card paints the SAME colours,
glyphs and role runs it paints with that design off: no role bleeding into another
role's run, no background band the card does not draw today, and no paint applied
twice over the same cells.
User: "igual hay un bug con read que mezcla colores con efecto neon mira, salen 2 y
es alg ode este plugin porque lo saque y se ve normal e lbase de gentle -shell . con
float igua los mezcla / el error lo produce el switch de card file encendido"

S2. The cause is fixed where the two paints meet, not by hiding the read pane: the
`write` and `edit` cards keep byte-for-byte what they paint today, and a `read`
painted with the design off keeps byte-for-byte what it paints today.

S3. The fix holds for every host theme Pi 1.8.0 ships AND for both card STYLES this
package draws (`float` is a card style, not a theme — the human's word): this package
writes no raw colour and no SGR of its own, every glyph that
carried no colour keeps carrying none, and a second paint of the same input is
byte-identical.

S4. The reproduction becomes a scoped test of the rendered rows (role/escape level),
never a script that reads git history, and the probe output that shows the defect
before and its absence after is reported as evidence.

## Tasks

| ID | Spec | Route | Surface | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S4 | worker | `lib/file-card.js`, `lib/shell-card.js`, `lib/diff-design.js`, `tools/file-card.test.js`, `tools/shell-card.test.js`, `docs/reference.md` | this commit |

## Log

L1 (user, verbatim): "igual hay un bug con read que mezcla colores con efecto neon
mira, salen 2 y es alg ode este plugin porque lo saque y se ve normal e lbase de
gentle -shell .

[Image#4] con float igua los mezcla

el error lo produce el switch de card file encendido"

L2 (evidence, explore, odd-worktree@1210dbc):
- Card claim: `lib/skill-odd-card.js:46` `FILE_CARD_TOOLS = ['read','edit','write']`;
  resolver `lib/file-card-resolver.js:282-289` registered at `:311`, wired at
  `extensions/odd-worktree-tools.ts:13102`; `renderShell: 'self'` `lib/file-card-resolver.js:289`.
- Design claim: `lib/diff-design.js:872-882` claims `write`+`edit` ONLY and returns a
  `read` unchanged at `:834-841` (pinned by `tools/diff-design.test.js:128-137`), so
  the design's own `apply` is not the mixer.
- With the design ON the plain read pane takes a DIFFERENT path:
  `lib/file-card.js:869,878` (`plainRead` gate `seams.fileSelected` ->
  `fileDesignSelected`, `lib/file-card-resolver.js:121-133`) and draws the result pane
  at `lib/file-card.js:904-949` through `floatRows`; with the design OFF it forwards
  the host's own rows (`hostShellComponent`, `:872` -> `:405-470`).
- Paint 1 (source pane): `readPaneRows` `lib/file-card.js:737-753` -> `codeRow`
  `lib/diff-design.js:248-263` (gutter roles + the host highlighter's own ANSI,
  `highlightLines` `:169-196`). Paint 2 (placement): `cardPaintedLine`
  `lib/file-card.js:932` (contract "no role of ours over them", `lib/shell-card.js:473-486`)
  then `floatRows` / `paintFloat` (`lib/shell-card.js:818-839`, `:523-529`), which
  re-arms its background after EVERY reset (`BG_CLEARING`, `:691-703`) and subtracts
  `FLOAT_MARGIN` (`:822-839`) against `FRAME_COLUMNS = 4` (`:141`).
- Two live hypotheses this task must settle BEFORE fixing, from the bytes:
  (a) the read pane rows are placed through the float LAYOUT/background machinery and
  the re-armed background lands inside already-painted runs (colour bleed / "neon");
  (b) the card is drawn twice (its own pane plus another renderer's rows), which the
  doc already records as unobservable resolver order (`odd/tasks/card-file.md` L13, L16).
- Not verifiable statically: the real host theme escapes and the wiring order; both
  need a render with the real Pi 1.8.0 themes.

L3 (parent correction, after T1): S3 said "the host theme named `float`" — wrong premise.
`float` is not a theme the Pi install ships; it is this package's own card STYLE
(`floatRows`/`paintFloat`). The human's "con float igual los mezcla" means that style. T1
probed dark, light and TokyoNight in BOTH card styles instead, which is the correct read of S3.
T1's cause, from the bytes: not a double render and not a re-armed background, but a SECOND
frame — the card's CALL half is the chain's own renderer (`success` tone, 104;183;141 on dark)
while its RESULT half was placed by this package's float layout with the whole closed box in
`READ_TITLE_ROLE = 'mdHeading'` (205;154;34), i.e. two frames and two colours on one card.

L4 (independent verification, blocker — NOT delivery-ready): T1's fix is partial and adds one
regression, so S1 and S2 do not hold yet.
(a) REGRESSION: `lib/file-card.js:916` hands the boxed DEFAULT host's `forward()` rows to
`inHostFrame`, whose `frameOf(lines[closing - 1])` test reads trailing chrome. A valid unframed
read whose output is `▎ literal output` gets padded by that host's box padding and then passes as a
float frame, so the pane is placed inside a frame that is not one: 16/16 theme/style/expansion
cases differ from base, and the candidate substitutes the default box's background and a blank
closer for the pane chrome it used to draw, in the neon style too. S2 is violated: a design-off
read no longer matches base.
(b) STILL BROKEN on a real Gentle Shell chain: a 10-column read, an empty read, and a collapsed
`minimal` read still fall back to the float card, so the card again carries the `success` frame
above an `mdHeading` box on dark. Only the normal-width, non-minimal read is repaired.
Confirmed unchanged by the fix: `write`/`edit`, 24/24 differential cases and 72 edge write cases,
zero differences.
Direction: the frame must never be INFERRED from content. The read path has to know the chain's
own render shape from the signal the card already receives (the style it is drawn in), and the
placement must stay conservative — no prefix read out of padded body cells. And every fallback of
the read pane (narrow, empty, `minimal`) has to land in the same single frame the rest of the card
wears, never in a second one.

L5 (parent decision, after the third verification round): the card owns only the rows it DRAWS. Under
collapsed `minimal` a self-framing chain's rows are forwarded byte for byte, whichever body they
carry: the card adds no pane of its own and removes nothing of theirs, so `inHostFrame(hostRows,
width, () => [])` is gone and the `withheld` case falls through to the chain's own rows. A chain that
supplied no body (real Gentle Shell) answers the same bytes as before; one that supplied a body row
keeps it.
