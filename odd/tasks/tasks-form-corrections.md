# /tasks create-form corrections: real template text, a clear key, unassign while creating, one key per hint, the pin back

Four corrections to the `/tasks` create/edit form and to what the board advertises beside it: the
new task's Description carries its four headings as REAL text instead of a placeholder, a clear key
empties both fields, `alt+i`'s pick can be undone in the create flow too, every footer names one key
per action, and the own-session mark is the pin again.

## Specs

S1. "[Image#1] esta mal la template de task como se ve es sugerencia, al escribir desaparece, no es
template, ese texto deberia venir en la descriopcion, o sea que yo si no lo quiero tenga que
borrarlo." -- a NEW task's Description opens holding the four headings as REAL text
(`# Problem Statement`, `# Proposed Solution`, `# Alternatives Considered`, `# Additional Context`,
one per line), editable and deletable like anything else typed there, and saved verbatim when it is
left alone. No placeholder exists: nothing is painted in the field's place, and no keystroke
"replaces" it.
S2. "Igual para eso pondria una keybinding ahi de limpiar (que borra todo, title y description)." --
one chord empties BOTH fields of the create/edit view. It is an ALT chord, for the reason
`alt+i`/`alt+u` already are (S7 of the form: a bare letter belongs to the field being typed), it is
offered in the footer only while there is something to clear, and it touches neither the related
issue nor the card.
S3. "tambien nose si esta pero si escoge issue pero se arrepiente debe poder desasignarla igual en
create task." -- the key that clears the related issue is offered and works in the CREATE flow as
well: once `alt+i` assigned one, `alt+u` unassigns it, exactly as an edited backlog card already does.
S4. "[Image#2] en keybinding nunca ni en esa ni en otras poner 2 opciones, solo la base qu ahi seria
"tab" las otras se dejan pero solo por detas para compatibilidad de otros SO." -- a footer entry names
ONE key: the base one. `tab field`, never `tab/shift+tab field`. The alternates keep WORKING
(`shift+tab` still switches the field) and stay out of every advertised row.
S5. "[Image#3] tambien nose en que momento cambiaste el icono, ahora es un circulo cuando era un pin,
nunca se solicito ese cambio, se solicito solo achicarlo porque era muy grande el pin." -- the
own-session mark at the end of a card's meta row is the PIN again (U+F08D `thumbtack`), not the white
bullet the size complaint was answered with. Its role (`accent`), its row, its column and its
one-column footprint do not change.
S6. "[Image#4] en keybinding cambia nombre, para psar de backlog a in rpgress seria "started", para
pasar de in progres a done seria "done" y para volver a backlog desde in progress el keybinding
nombre seria "stop" o algo asi, ayudamne a pensar el nombre." -- the two manual moves are named by
what they do to the CARD: `s started` on a Backlog card (it replaces `> in progress`), `f done` and
`s stop` on an In-progress card (replacing `> done` and `< backlog`). `stop` is the chosen word for
the move back to Backlog: it says the work stopped and does not say the card is gone, which `close`
would blur with the `esc close` printed in the same row and `cancelled` would overstate, since the
card is a working Backlog card again.
S7. "Y que los atajos no seas las flechas  < > sino que teclas relacionadas" -- every move is keyed
by a RELATED LETTER (the word's own initial: `s`, `f`), and the arrows keep working silently, like
every other compatibility alternate this panel keeps (S4). No footer prints a `<` or a `>` again.

## Tasks

| ID | Specs | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1 | New task's Description opens with the four headings as text: the placeholder path removed, the prefill added, view and panel tests | `54c14f1` |
| T2 | S2 | The clear chord, its footer entry and its tests | `54c14f1` |
| T3 | S3 | Unassign offered in the create flow, and its tests | `54c14f1` |
| T4 | S4 | One key per footer entry: `tab field`, `shift+tab` kept as a silent alternate, and the entries the rule reaches | `54c14f1` |
| T5 | S5 | The pin glyph restored, its comment rewritten, and the glyph assertions | `54c14f1` |
| T6 | S1-S7 | `docs/reference.md`, the codebase docs, the README and this document | the commit that adds this table |
| T7 | S6-S7 | Board move names and letter keys, the arrows kept silent, plus the two stale comments and the prefill's trailing line | `54c14f1` |
| T8 | S4 | The other legends (ODD, issues, PRs, warp) name one key per entry, alternates kept working | `775c640` |

## Delivery slices

Three commits, ~663 authored lines, each of them green on its own command: the `/tasks` view and its
three test files (`54c14f1`, ~640 changed lines — one file carries S1 to S7 and its tests interleave,
so it is one slice rather than an intermediate commit nobody could run), the five other legends
(`775c640`), and the docs (`02d4890`). `npm test` on the branch: 4,762 tests, 4,756 pass, 0 fail,
5 skipped, 1 todo. `main` in an isolated copy fails 2 of its own (a session shutdown and a lockfile
install case that need the real clone), so nothing here is new.

## Log

L1. "[Image#1] esta mal la template de task como se ve es sugerencia, al escribir desaparece, no es
template, ese texto deberia venir en la descriopcion, o sea que yo si no lo quiero tenga que borrarlo.
Igual para eso pondria una keybinding ahi de limpiar (que borra todo, title y description). tambien
nose si esta pero si escoge issue pero se arrepiente debe poder desasignarla igual en create task.

[Image#2] en keybinding nunca ni en esa ni en otras poner 2 opciones, solo la base qu ahi seria "tab"
las otras se dejan pero solo por detas para compatibilidad de otros SO.

[Image#3] tambien nose en que momento cambiaste el icono, ahora es un circulo cuando era un pin, nunca
se solicito ese cambio, se solicito solo achicarlo porque era muy grande el pin.

revisalo"

L2. "[Image#4] en keybinding cambia nombre, para psar de backlog a in rpgress seria "started", para
pasar de in progres a done seria "done" y para volver a backlog desde in progress el keybinding
nombre seria "stop" o algo asi, ayudamne a pensar el nombre. Y que los atajos no seas las flechas
< > sino que teclas relacionadas" -- the board's own move entries are renamed and re-keyed (S6, S7)
inside the same ODD, because they are the same legend the form's footer is painted under.

L3. "stop, close, cancelled, algo que se de a enteder que se detuvo pero no que se borro" -- the word
for the move back to Backlog is `stop`. `close` is out (the same row already prints `esc close`, and
the card is not being closed), `cancelled` is out (it reads as a terminal state, while the card is a
working Backlog card again). The letter for the Done move was a human decision, answered `f`
(`f done`, finish) over `c` and over moving the destructive `d delete` aside.
