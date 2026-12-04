# panels-enter-confirm

Feature: every save and every confirmation in `/issues` and `/prs` answers to
`enter` (`esc` cancels), and every keybinding those two panels name is painted in
the panel's bottom footer row, naming the keys the focused step has right now.
Branch: `feat/panels-enter-confirm` · Worktree: `odd-worktree-worktrees/panels-enter-confirm`

## Specs

S1. Every SAVE in `/issues` and `/prs` answers to `enter`, never `ctrl+s`: adding
a label, assigning a user, the comment editor, the linked-issues editor and every
other editor either panel opens.
User: "otro detalle es que confirmacio debe ser siempre con enter, revisa panel
issues, prs u otros, aho por ejemplo agregar label lo guarda con ctrl s, deberia
ser enter, apra todo, como merge, etc."

S2. Every CONFIRMATION in those two panels confirms on `enter` and cancels on
`esc` — close, merge and any other step that asks before it acts.
User: "confirm con enter, siempre enter, revisa todas de esos 2 panel".

S3. Every keybinding hint those two panels show is painted in the panel's BOTTOM
footer row, together with the keys the focused step offers at that moment. No
keybinding hint is painted inside the preview pane, on the top border or anywhere
above the footer.
User: "siempre deben salir abajo, con las disponibels del meto, ahi estan mal
arriba, y confirm con enter, siempre enter, revisa todas de esos 2 panel y corrige
keybinding uqe nalen abajo y que no son enter para confirm/save."

## Tasks

T1 · S1, S2, S3 (issues) · worker · commit `feat(issues): save and confirm with enter`
  In `/issues`, `enter` is the printed save key of the label editor, the assignee
  editor and the comment editor (`enter apply`, `enter post`), `space` stays the
  printed toggle, and `ctrl+s` keeps working silently as a compatibility alternate
  no legend prints. The comment editor takes its newline from `alt+enter` (printed)
  and `ctrl+j` (silent). The close confirmation loses its pane parenthetical and
  prints `enter confirm` / `esc cancel` on the panel's bottom footer row.
  Files: `lib/issues-view.js`, `tools/issues-view.test.js`.

T2 · S1, S2, S3 (prs) · worker · commit `feat(prs): save and confirm with enter`
  In `/prs`, the same rule for the label editor, the assignee editor, the comment
  editor, the linked-issues editor and the merge step (`enter apply`,
  `enter post`, `enter merge`), with `ctrl+s` kept as a silent alternate and the
  arrows still moving between fields and methods. The close confirmation and the
  merge step lose their pane parentheticals and print their keys on the bottom
  footer row.
  Files: `lib/prs-view.js`, `tools/prs-view.test.js`.

T3 · S1-S3 · parent · commit `docs: record the panel confirm keys`
  Focused suites, the full `node --test tools/*.test.js`, and `docs/reference.md`
  where it spells the old keys.

## Log

L1. User, verbatim:

"otro detalle es que confirmacio debe ser siempre con enter, revisa panel issues,
prs u otros, aho por ejemplo agregar label lo guarda con ctrl s, deberia ser enter,
apra todo, como merge, etc. igual borrado nose porque es diferentes keybinding
siempre deben salir abajo, con las disponibels del meto, ahi estan mal arriba, y
confirm con enter, siempre enter, revisa todas de esos 2 panel y corrige keybinding
uqe nalen abajo y que no son enter para confirm/save."

The screenshot attached to that sentence shows `/prs` with
`Confirm close #205 (enter confirm · esc cancel)` painted beside the pull request
detail, in the right pane, while the bottom footer keeps the general legend.

L2. Decisions taken from L1, so neither panel teaches two keys for one action:

- `enter` is the printed save key everywhere (`enter apply`, `enter post`,
  `enter merge`, `enter confirm`), following the module's own rule that a footer
  row names ONE key per action.
- `ctrl+s` keeps working in every editor and in the merge step as a compatibility
  alternate that no row prints — the same treatment `/issues` already gives `esc`
  in the search box.
- In the two toggle editors `space` is the printed toggle and keeps that meaning
  alone; `enter` applies instead of toggling.
- A comment composer needs a newline key once `enter` posts: `alt+enter` is the
  printed one, `ctrl+j` is accepted silently. A host that reports the LF byte as
  both `enter` and `ctrl+j` posts on it, which is pinned by a test.
- The confirmation's keys move from the pane sentence to the bottom footer row,
  so the pane says what will happen and the footer says how.
- The `/tasks` form keeps its `ctrl+s` save: it is not one of the two panels L1
  names, and there `enter` is the description field's newline.

L3. Evidence, all observed in this worktree:

- T1 landed as `1696988 feat(issues): save and confirm with enter`; its focused
  suite reads 249 tests, 249 pass, 0 fail.
- T2 landed as `252f1da feat(prs): save and confirm with enter`; its focused
  suite reads 80 tests, 80 pass, 0 fail.
- The whole suite, run with `env -u GENTLE_PI_AGENTS_CHILD node --test
  tools/*.test.js` (a subagent process carries that variable and the guard
  suites switch off under it), reads 4771 tests, 4765 pass, 0 fail, 5 skipped,
  1 todo — the `prs-t15-independent` advisory TODO that was already there.
- Both writers observed RED on their new expectations before the fix
  (`ctrl+s apply` / `ctrl+s post` / `ctrl+s merge` in the footers, the pane
  parentheticals, `enter` as newline) and pinned `ctrl+s` compatibility with
  its own test in each suite.
- Slice boundary: 588 authored changed lines over three commits, past the
  ~400-line review slice. The delivery shape is one pull request whose review
  order is the commit order — issues first, prs second, the docs last.
