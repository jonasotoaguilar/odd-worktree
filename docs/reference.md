# Reference

Detail behind the [README](../README.md): how each surface behaves, its keys, its limits and
how the package is tested and released. The repository invariants live in
[`codebase/invariants.md`](codebase/invariants.md).

## Create, list, move and delete, in detail

1. **Create** — `worktree_create` with an `odd` and a `branch`, or press `c` in
   `/warp`.
   - `odd` and `branch` are required; `copy_changes` and `base` are optional.
   - `odd` IS the checkout's directory: one path segment (letters, digits, dash,
     underscore, dot), nothing that could escape the directory it names. The
     branch never names a directory, so `branch: feat/login` with
     `odd: login-ui` lands in `…-worktrees/login-ui`. The panel's two typed
     fields normalize one thing before they compose: one or more consecutive
     spaces become a single `-`, so a typed `change    cost` is `change-cost`
     (a name that leaves nothing behind after the trim still refuses with the
     field's own sentence). The tool takes its arguments as given — the panel is
     where a typed name is normalized.
   - The base is the local `main` when it resolves, else the branch `origin/HEAD`
     names, else `init.defaultBranch`. When none of them resolves, the create is
     refused with `could not resolve a base branch: tried main, origin/HEAD,
     init.defaultBranch` before anything is written.
   - `base` (the agent tool only; the `/warp` create never takes one) starts the new
     branch from another branch instead: a `dev` branch in a git-flow repository, or
     the branch a piece of work resumes from. A local branch is used first, then
     `origin/<base>`; omitted, nothing changes. An unusable value is refused with
     `invalid base: …`, an unknown branch with `could not resolve base branch …:
     tried <base>, origin/<base>`, and a `base` given with a branch that already
     exists with `base only applies when the branch is created`, since an existing
     branch is checked out as it is. The base branch is still refused as the
     worktree's own branch.
   - Four refusals protect what already exists, each before a single write:
     `odd … already has a worktree: …` (use that worktree instead of creating
     another), `worktree path already exists: …` (remove it or pass a different
     odd), `branch … is already checked out in …` (use another branch, or work in
     that worktree), and `branch main is the base branch; pick the branch this
     worktree should work on`.
   - A whitespace-only or otherwise unusable `odd` is refused here with
     `invalid odd name: …` — a deliberate divergence from the reference branch,
     where it would create a directory nobody can see and a record the store must
     then refuse. An omitted `odd` gets the same sentence: the schema asks for it,
     and the plan refuses it if anything reaches the core directly.
   - An existing branch is adopted as-is — the answer's second line says
     `branch: <branch> (existing)`, and `(created)` when the branch was made from
     the base.
   - The answer prints the ODD once (`odd: <name>`). The list does not: a row's
     name IS the ODD, so printing the field again would repeat it.
   - `copy_changes: true` carries the uncommitted work of the checkout the call
     was made from — the one the session stands in, not necessarily the main
     checkout — into the new checkout: staged, unstaged and untracked
     non-ignored files. The source checkout keeps those changes.
   - **A create is instant.** The checkout, the session registration and the
     preparation hooks (submodules, local inputs, `copy_changes`, build-cache and
     asset links) settle before the answer. The slow half — the package manager
     the root's lockfile selects, or nothing when no lockfile matches — continues
     in one tracked background task with its own log under the system temp
     directory. At call time the create knows neither which hooks were skipped nor
     how setup went, so the answer says nothing about either: the one setup
     notification follows the child process outcome and belongs to the caller that
     asked for it. A setup problem is never reported as a failed create.
   - **The checkout is also prepared for CodeGraph, behind the same answer.** Once the
     hooks and the setup chain above were started, the create asks for that path's
     index the way the rest of the package does — `init`, `seed`, `index` or `sync`,
     whichever the checkout's state calls for — so a path explored right after the
     create is already indexed. It needs the `codegraph` CLI, starts nothing with
     `ODD_WORKTREE_CODEGRAPH_INDEX=0` or in a read-only session, and the create prints
     no line about it: the `CodeGraph ready: …` notice belongs to the caller that asked
     for a UI notification, which the agent tool does not.
   - **The create writes nothing.** The checkout's directory
     (`<repo-name>-worktrees/<odd>`) is the whole record; there is no list file,
     no lock file and no record to keep in step.
2. **List** — `worktree_list`, or open `/warp`. Pass `all: true` to the tool (or
   `a` in the panel) to also see the worktrees Git knows outside
   `<repo-name>-worktrees`. The listing is read-only: it writes nothing and
   prunes nothing.
3. **Move** — `/warp <name>`, the selector's `enter`, or a typed name. The
   selector never offers the checkout you are already in; the exclusion is by
   resolved real path, so a differently-spelled path to the same checkout is
   excluded too. No agent tool moves the session.
4. **Delete** — `/warp`'s `ctrl+d` on the focused checkout, with a forced removal
   only for a dirty checkout. It asks for confirmation, then re-checks the
   identity of the checkout and the live-session guard immediately before the
   removal. No agent tool removes a checkout.

## Panel keys

Two host shortcuts are not panel keys at all: they are what OPENS a panel,
bound directly on the host at extension load rather than contributed to any shell
surface — `alt+p` for [the file
picker](#files-the-picker-its-scopes-and-its-orders) and `alt+i` for
[`/issues`](#issues-three-tabs-one-shortcut-one-filter). `GENTLE_PI_FILES_KEY`
and `GENTLE_PI_ISSUES_KEY` override them when they hold a non-empty value, and
`/files` and `/issues` stay reachable as commands with no key at all. `/prs` has
no host shortcut either: it is reached by typing the command, or by a rail click
that dispatches it.

**Where a panel is drawn.** `/warp` (the selector, its create panel and the
pending-changes question), `/image-generation` and `/video-generation` take the INPUT SLOT: one
`ctx.ui.custom` call with no options object, the slot Pi's own dialogs use. The
input line is replaced while the panel is open and the panel's rows are laid out
in the screen, so its frame is opaque and the terminal's background shows behind
it. An overlay instead composites its cells over the transcript, which reads as a
box painted on top of the input. [`/odd-settings`](#odd-settings-this-packages-own-settings-panel)
takes that overlay form: centred, 80% of the width with a 60-column floor and at most 90% of the
height.

`/warp` selector — the footer legend is the key reference. Its top rule carries
the heading `Warp · n worktrees`, `n` being the checkouts its listing holds; the
extended list reads `Warp · all n worktrees`, that same count plus the checkouts
outside `<repo-name>-worktrees/`. Two detail lines sit under the heading, the
current checkout's own and the focused one's, which follows the selection; a blank
row separates them from the list, and a second one separates the list from the keys.
The list block is a budget of SEVEN lines shared with two fixed count lines,
`↑ n more` and `↓ n more`: both drawn leaves five checkout rows, one drawn leaves
six, and with nothing hidden it holds seven — or every checkout, when there are
fewer. Those two lines are text outside the selection space, never rows and never
selectable, so the cursor only ever lands on a real checkout.

| Key | Action |
| --- | --- |
| `↑`/`↓`, `j`/`k` | Move the selection |
| `enter` | Warp to the focused checkout |
| `c` | Open the create flow: answer `Branch` (the change type from the eleven-type list, then the name — composed as `<type>/<name>`, `feat` by default) and `Odd` (the checkout's directory) — `tab`/`←`/`→` switch between the two fields, `↑`/`↓` pick from the active list, typing fills the active name, the ODD list's first entry is `new odd` (the only one that takes a typed name) and its other entries are the ODDs that exist in `main` minus the ones whose checkout already exists, `enter` on the ODD creates, `esc` cancels. In BOTH typed names one or more consecutive spaces become a single `-` (`change    cost` is `change-cost`), and the typed row, the preview and the create always show and use the same name |
| `ctrl+d` | Ask to delete the focused checkout; the extension owns the confirmation, the evidence and the removal |
| `a` | Open the extended list of every other checkout (`↑`/`↓`, `pgUp`/`pgDn`, `enter`, `T` or `/` to filter, `esc` back). Its `a all` hint on the legend is painted only when a checkout other than this one stands outside `<repo-name>-worktrees/`, because only then does the list hold anything the panel does not |
| `r` | Reload the listing |
| `esc`, `ctrl+c` | Close the panel |

`/odd` — `↑`/`↓` select, `t` search (`T` and `/` also open the box), `o`
open the document in `$VISUAL`/`$EDITOR`, `s` toggles the order between `recent`
and `name`, `r` reload, `esc` close. `←`/`→` and `[`/`]` scroll the list; the
document pane pages with `ctrl+j`/`ctrl+k`.

`/files` — one option per key. The scope step is `↑`/`↓`, `enter`, `a` (the
session's checkouts, or every worktree Git lists for the clone — read the first
time the key is pressed, not before the step opens) and `esc`.

| Key | Action |
| --- | --- |
| `↑`/`↓` | Move the selection |
| `tab` | Select the highlighted file, or unselect it when it is already selected; on a row whose marks are fragments alone it ASKS first — the footer becomes `enter deselect` / `esc cancel` and the question is painted under the last fragment, `enter` dropping all of them with their comments and `esc` keeping them — while a wholly marked row deselects at once, with no question |
| `→` | Move the focus into the preview, landing on line 1 |
| `ctrl+n` | Comment the whole-file mark under the cursor; inert on a group row, on a file `tab` has not marked and on a file that holds fragments — a file is the whole file with its one comment OR fragments with theirs, never both |
| `ctrl+j`/`ctrl+k` | Scroll the preview one line |
| `ctrl+o` | Cycle the order: `files`, `tree`, `ext` |
| `space` | In `tree` and `ext`: fold or unfold the group holding the highlighted file |
| `shift+space` | In `tree` and `ext`: collapse every group, or expand them all when they are already collapsed — the label states which |
| `ctrl+u` | Clear the query |
| `ctrl+e` | Open the highlighted file in `$VISUAL`/`$EDITOR` |
| `enter` | Insert the file set — the `tab` marks and the noted files, never the file that merely holds the list focus — and close; with nothing selected it inserts nothing and the panel stays open |
| `esc`, `ctrl+c` | Close the panel |

**The preview is a second focus.** `→` moves the focus into the focused file's
preview and lands it on line 1; `←` brings it back. While it is there the list's
bindings are all inert, the search query included, and the footer swaps to the
preview's own legend — `↑/↓ line · tab select · esc back`, with `tab deselect` and
`c comment` while the line focus is inside a stored fragment so each key states
the action it has there — `c` is the one place that key opens that fragment's
comment for editing, and outside a stored fragment it is inert and never named —
`enter delete · esc cancel` while that fragment's confirmation is open, and
`enter save · esc
cancel` while a comment is being typed.

| Key | Action |
| --- | --- |
| `↑`/`↓` | Move the line focus, clamped to the file and kept in view; while a range is being chosen the same arrows move its end |
| `tab` | Start a fragment on the focused line; press it again to confirm the end line and open that fragment's comment input. Inside a stored fragment it DESELECTS: one confirmation names the fragment, `enter` removes the range with its comment and `esc` keeps both |
| printable characters, `backspace` | Edit the comment being typed — never the query; the draft stops at 600 characters, which is the most a comment can hold |
| `c` | Edit the comment of the stored fragment the line focus is in, seeded with its text; a comment that is empty or spaces only is refused |
| `enter` | Save it: an empty fragment comment still stores the range, an empty whole-file comment stores nothing; while a fragment's confirmation is open, delete that fragment |
| `←` | Back to the list |
| `esc` | Pop one level — the comment being typed, then the range being chosen, then the list — and never close the panel from here |
| `ctrl+c` | Close the panel, from either focus |

`ctrl+n` in the list opens that same comment input, in the preview, for the
whole-file mark under the cursor. Taking a file's first fragment drops that
whole-file note, its comment included, so the two modes never coexist.

`/issues` — the tab bar reads `My issues (<n>)`, `Assigned (<n>)` and
`Involved (<n>)`; `All` is not a tab, it is the `g` shortcut's own view, and there
the bar reads only `All (<n>)`.

| Key | Action | Needs |
| --- | --- | --- |
| `↑`/`↓`, `j`/`k` | Move the selection | — |
| `←`/`→` (also `tab`/`shift+tab`) | Cycle the three scoped tabs; inside `All` they do nothing | — |
| `g` | Enter `All`; the same key returns to the tab you came from. Inside the search box it types a letter | — |
| `]`/`[` | Scroll the list one page; the hint is deliberately absent from the footer | — |
| `ctrl+j`/`ctrl+k` | Scroll the preview a page (`ctrl+shift+j/k`, `shift+J/K` and `pgUp`/`pgDn` also work; `ctrl+d`/`ctrl+u` scroll half a page) | — |
| `t` | Open the search box (`T` and `/` also open it) | — |
| `o` | Open the issue in the browser through `gh issue view <n> --web -R` | a loaded issue |
| `r` | Re-read the list and the preview freshly, and re-read your repository role | — |
| `l` | Labels editor: apply or remove an existing label | triage and a loaded issue |
| `a` | Assignee editor | triage and a loaded issue |
| `c` | Comment | read access and a loaded issue |
| `x` (and `X`) | Close the issue, after the host's confirmation; only `x` rides the legend | triage and a loaded issue |
| `enter` | Insert the focused issue into the chat input as `ISSUE #63`, and close the panel; inside the search box, an editor or the close confirmation the same key keeps that step's meaning | a loaded issue |
| `esc`, `q`, `ctrl+c` | Close the reader | — |

The wheel answers the pane under the pointer, exactly as it does in `/files`: a
notch over the list walks the selection, a notch over the preview scrolls that
preview one line, and a notch that lands on the divider or on the frame's own
border is left to the host.

**The shortcut teaches itself.** Outside `All` the footer reads `g all issues`;
inside it the same key reads `g related issues`, because there it goes back — to
the tab that was active when you entered, never always the first one. The key is
`g` and not `a` because `a` already assigns, and the letters the reading
interaction binds are taken anyway (`l` labels, `c` comments, `x` closes, `o`
opens the browser, `t` and `/` search, `r` refreshes, `j`/`k` move and scroll, `q`
closes). While a search box is open `g` is a letter of the query and moves
nothing.

**The legend drops hints rather than clipping them.** One row holds the keys:
while the full tokens fit it keeps them, then it compacts to its short spellings,
and past that it drops its lowest-priority hints first — `esc close` is dropped
last and `↑↓ move` just before it. The `g` hint sits below the editor hints in that
order, so a narrow row loses it before `c comment` or `a assign` does, and the
narrowest rows carry only `↑↓ move · esc close`: the key still works there, it is
simply not taught. The footer is a guide, not a complete key list — `]`/`[`, `T`,
`/`, `X`, `home`/`end`, `q` and the preview's paging alternates all work without a
token.

**The footer offers only what works now.** The six tokens that act on the
selected issue — `l labels`, `a assign`, `c comment`, `x close`, `o web`, `enter
insert` — are
painted only while an issue is focused AND loaded: an empty bucket, a read still
in flight and a failed read all drop them, and the three repository actions keep
their literal-`true` capability gate on top. Movement, the bucket switch, `t
search`, `g all issues` and `esc close` stay on the row either way, so a token on
it is always an action you can take at that moment. The keys keep their own
guards, so a hint that has left the row can never fire an action.

**A sub-mode's keys replace the legend.** While the labels, assignees or comment
editor holds the keyboard, the same footer row — same place, same left-to-right
shape — carries that editor's keys instead of the reading legend: `space toggle ·
n new · enter apply · esc back` for labels (`n new` only with `write`), `space
toggle · enter apply · esc back` for assignees, and `alt+enter newline · enter
post · esc discard` for a comment. `ctrl+s` saves and posts too, silently: no
row names it. The editor's title is its name alone (`Labels`,
`Assignees`, `Leave a comment…`), so the keys are never in two places. Leaving
the sub-mode — apply, `esc back` or `esc discard` — restores the reading legend.
The search box keeps its own footer row, unchanged.

The two nested sub-modes follow the same rule: naming a new label carries `enter
add · esc cancel` on that row and the comment-discard ask carries `y discard ·
n/esc keep editing`, while their body says only what is happening (`new: …`,
`Discard this draft?`). While the labels or assignees list is still being read,
the handlers accept the exit and nothing else, so the footer offers `esc back`
alone; the editor's own keys arrive with the list.

Creating a **new** label is a separate capability inside the labels editor and
needs `write`, so a triage-only viewer opens the editor normally and sees
neither a create row nor its `n` keybinding. Commenting is deliberately ungated:
GitHub lets anyone with read access comment, so requiring triage would hide an
action the viewer is allowed to take. Anything but a confirmed capability fails
closed — no hint, the key refuses on screen, no editor opens, no mutation is
attempted.

`/prs` — the same reader for pull requests. The tab bar reads `My Pull
Request (<n>)`, `Needs My Review (<n>)` and `Involved (<n>)`; `All` is again the
`g` shortcut's own view, and there the bar reads only `All (<n>)`.

| Key | Action | Needs |
| --- | --- | --- |
| `↑`/`↓`, `j`/`k`, `home`/`end` | Move the selection | — |
| `←`/`→` (also `tab`/`shift+tab`) | Cycle the three scoped tabs; inside `All` they do nothing | — |
| `g` | Enter `All`; the same key returns to the tab you came from. Inside the search box it types a letter | — |
| `]`/`[` | Scroll the list one page; the hint is deliberately absent from the footer | — |
| `ctrl+j`/`ctrl+k` | Scroll the pane a page (`ctrl+shift+j/k`, `shift+J/K` and `pgUp`/`pgDn` also work; `ctrl+d`/`ctrl+u` scroll half a page) | — |
| `t` | Open the search box (`T` and `/` also open it) | — |
| `o` | Open the pull request in the browser through `gh pr view <n> --web -R` | a loaded pull request |
| `r` | Re-read the list and the pane freshly | — |
| `l` | Labels editor: apply or remove an existing label | triage and a loaded pull request |
| `a` | Assignee editor — a toggle, so it assigns and unassigns | triage and a loaded pull request |
| `c` | Comment | read access and a loaded pull request |
| `i` | Linked-issues editor (the Development relation); `n` inside it opens the repository's open issues to pick from | write and a loaded pull request |
| `x` (and `X`) | Close the pull request, after the host's confirmation; only `x` rides the legend | write and a loaded pull request |
| `m` | Merge: the confirmation step described below | write, a non-draft pull request and at least one method the repository allows |
| `enter` | Insert the focused pull request into the chat input as `PR #87`, and close the panel; inside the search box, an editor, the merge step or the close confirmation the same key keeps that step's meaning | a loaded pull request |
| `esc`, `q`, `ctrl+c` | Close the reader | — |

The legend drops hints rather than clipping them, exactly as it does in
`/issues`: the tokens that act on a pull request are painted only while one is
focused AND loaded, and each one carries its capability on top, so `l labels`, `a
assign`, `i linked`, `x close` and `m merge` leave the row for a viewer whose
role does not confirm them while movement, the bucket switch, `t search`, `g all
prs` and `esc close` stay. A sub-mode replaces that row with its own keys:
`space toggle · n new · enter apply · esc back` for labels, `space toggle ·
enter apply · esc back` for assignees, `alt+enter newline · enter post · esc
discard` for a comment, `space toggle · n add · enter apply · esc back` for the
linked issues (and `space toggle · ctrl+j/k scroll · enter keep · esc discard`
inside the candidate list `n` opens), `enter add · esc cancel` while naming a new
label, `↑↓ field · ←→ method · enter merge · esc cancel` for the merge step, and
`enter confirm · esc cancel` for a confirmation. `ctrl+s` saves and merges too,
silently; no row names it.

The wheel answers the pane under the pointer, exactly as it does in `/issues`:
a notch over the list walks the selection, a notch over the pane scrolls that
pane one line, and a notch that lands on the divider or on the frame's own border
is left to the host.

## The deletion guard, and its honest limit

Deleting a checkout is refused while a live Pi session is working in it. The
removal is **`/warp`'s `ctrl+d`**: it runs the guard
(`lib/worktree/worktree-session-guard.ts`) before the pending-change question and again
immediately before the removal, so a session that starts working in the checkout
while the question is open still refuses there. This session's own checkout is
refused with "warp first"; another session's is refused naming its real session
id, resolved by joining the published presence hash to Gentle Shell's transport
activation record. When no record joins, the refusal shows the presence hash and
says the id could not be resolved — it never invents one from a label. Nothing is
auto-warped and nothing is closed on your behalf.

After a successful removal the panel notifies each caveat the guard could not
resolve, one notice per caveat — never silently dropped. That check is **best
effort, not a guarantee**:

- It reads Gentle Shell's presence records (heartbeat plus workspace) and its
  transport activation records when Gentle Shell is installed and running, and
  it always catches the checkout this session stands on.
- A heartbeat older than 15 s cannot prove a session is gone, so it is reported
  in the close output as a stale record instead of blocking the removal forever.
- Live records that published no workspace, and a scan that hit its bound, are
  disclosed too. An absent or unreadable presence store blocks nothing and is
  disclosed as unavailable.
- Gentle Shell's scratch ledger is deliberately not consulted: it records what a
  session *created*, not where it is working.

Removal is `git worktree remove <absolute path>`, with `--force` only when the
caller asked for it. The branch is kept. Nothing else is touched: no other
application is closed, opened or removed on any path.

## A warp waits for this session's own tools, agent tasks and background jobs

A warp never lands while this session still has a tool executing, running or
queued agent tasks, or a running background job — and it is never thrown away:
the request is **queued**.

- `/warp` — a typed name, the selector and a create's follow-up warp all share
  one path — reads all three sources **once, as they are**, and keeps the request
  **pending** straight away instead of switching: it never waits for them to
  drain. The session stays where it is, and a bounded background poller
  re-dispatches the SAME validated handoff once this session reports no tool
  still executing, no running or queued agent task and no running job. Nothing
  switches mid-work, and a dispatch is only ever attempted into an **idle** host:
  a poll that finds Pi still processing a run leaves the request pending and
  waits instead of starting a dispatch the host would refuse. A queued handoff
  never claims a move.
- **Queued means the end of the current turn.** A warp requested mid-run takes
  effect at the same boundary Pi uses for a queued input message: after the
  current assistant turn finishes executing its tool calls, before the next model
  call. When the run itself is the only thing still standing in the way (no tool
  executing, no running or queued agent task, no running job), the extension ends
  the run at that boundary (`ctx.abort()`, once), so the move starts by itself,
  without you stopping the agent. That abort lands the moment the turn ends,
  decided from the activity the queue already sampled, so it never cuts a
  provider request that is already streaming — and nothing is ever sent to the
  agent: no instruction, no hidden message. A turn that ends with no tool results
  is the agent's own last answer, so that boundary does nothing at all, and a
  request still waiting on real work waits for that work instead. A queued warp is
  also dispatched at the host's `agent_settled` boundary, so it starts when the
  session settles, not on the next poll.
- **Ask first, then queue.** The pending-changes question (`YES COPY` / `NO COPY`
  over the checkout you are standing in, Esc cancels the warp) is asked when the
  warp is **requested** — before the busy decision and before any work drains —
  and its answer travels in the queued handoff. So it is asked exactly once per
  request, a queued warp never asks it again when it finally runs, and a second
  warp (refused while one is pending, below) asks nothing at all. The summary,
  the question and the copy all use the checkout the session stands in, never
  the principal/main checkout, in the warp and in the `/warp` create panel's own
  question. The prompt opens on `NO COPY`, and it ignores the first few hundred
  milliseconds of keystrokes after it mounts, so a buffered or double-tapped
  Enter — the one that sent the command, or one meant for a message you were
  queueing while the agent was still running — can never answer it: only a
  keypress you make after the panel has had time to appear counts, Enter then
  confirms the highlighted answer, and Esc still cancels.
- **A copy the destination refuses never blocks the move.** If the carried
  changes cannot be copied — the destination has its own version of a file, a
  path cannot be proven identical, nothing was written — the warp still happens:
  it moves WITHOUT the copy, overwrites nothing in the destination, and says so
  in one line naming the copies it could not carry. Only a copy that actually
  landed something stops the move, because that is real state.
- **A queued warp is visible, in one brief line.** It is one dim row in the zone
  immediately above the input, in the same shape as Pi's own `Steering:` row:
  `Queued: warp <worktree> — waiting for <the work>`, naming the tools, agent
  tasks and jobs it is actually waiting for. That is the whole message, shown
  once: the row above the editor (or its one fixed fallback entry) IS the queued
  line, so nothing repeats it in the chat — no transcript copy, no caveat row and
  no editing hint — and only one warp can be queued at a time. On a
  narrow terminal the row is cut with an ellipsis instead of wrapping, it is
  repainted only when the reason changes, and it never says the session moved. It
  is removed when the queue dispatches, is refused, is cancelled, expires or the
  session shuts down. A host that cannot paint that zone gets the same one line
  as ONE fixed transcript entry instead, appended once per request — never a
  second line per poll — and only a host with no surface at all (no row and no
  entry) falls back to the one notice, so a queued request is never invisible.
- **One pending warp per session.** A second warp is refused while one is
  pending, with `a warp to <name> is already pending for this session — it runs
  when this session's tools, agent tasks and background jobs finish; wait for it
  or let it expire` — and the pending request is never replaced.
- The pending warp expires after `ODD_WORKTREE_WARP_PENDING_MS` (30 minutes by
  default, clamped to a day) and notifies that it expired with nothing moved. It
  re-reads all three sources every `ODD_WORKTREE_WARP_PENDING_POLL_MS` (2 s by
  default) and its timer never keeps the session alive. A warp that runs, is
  refused or expires clears the queue, so the next request is accepted again.
- The re-dispatched handoff re-checks that the destination checkout and the
  session are still where the request left them: drift refuses the move instead
  of guessing.

All three sources are read **best effort**, and none is ever guessed:

- **Tools executing in this session** come from the host's
  `tool_execution_start` / `tool_execution_end` pair, which fires for every tool
  of the session — its own `bash`, `read` and the rest, not only this package's
  tools. An execution with no end yet keeps the warp waiting; an end whose start
  was never seen is a no-op. Only top-level calls count: a nested call (a tool a
  tool ran) always runs inside a parent execution that is already counted, and
  so does this package's own `job_list` probe, which is why a warp never waits on
  itself. The counter is process memory with no unknown state: a host restart
  starts empty, a session shutdown clears it, and a tool that never really ends
  is bounded by the pending warp's own expiry.
- **Agent tasks** come from Gentle Shell's presence header for this session,
  through the same bounded reader the deletion guard uses. A heartbeat older than
  15 s is not evidence, and an absent or unreadable store blocks nothing.
- **Background jobs** come from the host's `job_list` tool — the same `ctx.tools`
  + `ctx.executeTool` seam `worktree_create` uses to register a checkout. Each
  row is `id · status · label · elapsed · output`; only a status field that says
  `running` or `queued` (a monitor reports `monitor running`) keeps the warp
  waiting, while `exited 0`, `failed 1` and `stopped` are finished. "Not
  exited" is never read as activity.
- A host that does not offer `job_list`, a call that fails, and an answer this
  parser does not know all count as **unknown**, never as "no jobs": the warp
  still runs, and the queued line never carries a caveat. The one place the
  unreadable job state is still disclosed is the expiry notice, which says
  nothing moved and names the state it could not read.

## `/issues`: three tabs, one shortcut, one filter

Opening the panel reads the three scoped buckets only — `My issues`
(`author:@me`), `Assigned` (`assignee:@me`) and `Involved`
(`involves:@me -author:@me`) — one cursor page each, open issues, newest update
first. When the `GITHUB` rail section has already read this checkout's repository,
the first frame is painted from that cache instead and ONE tab is read at mount —
the other two read the first time you open them; [the rail
section](#the-github-rail-section) describes the cache and what it changes. `All`
costs nothing until you ask for it, which is the point of the split:
the common case is your own issues, and reading every open issue of the
repository to paint three tabs was work nobody asked for.

- **`alt+i` opens it from anywhere.** The key is bound directly on the host at
  extension load, never contributed to a shell surface, and it invokes the
  command's own handler with the session context — so it opens exactly what
  `/issues` opens, with `/issues`' own refusals. `GENTLE_PI_ISSUES_KEY` overrides
  it when it holds a non-empty value, and it is bound only when the `gh` probe
  registered the command: without the CLI there is no key and no dead key either.
- **`All` is read on first entry, then reused.** The `g` view reads its first page
  the first time you enter it and paints what it already holds on the way back, so
  moving in and out costs one read. A changed filter and a successful edit are
  what make it read again.
- **Two honest reads, and a note row that says which one is on screen.**
  Unfiltered, `All` reads the repository's issue connection: every open issue of
  the repository, paged to its end, with an exact total, and not deduplicated
  against the three scoped tabs. GitHub takes no search text on that connection, so
  a filtered `All` goes through the search path instead, which GitHub caps: its
  count wears a `+` (`n+`) rather than claiming a total it cannot know. The note
  row between the tabs and the list names the read — `via connection (exact
  total)` or `via search (total capped)` — and a save, an error, a notice or a
  read in flight outranks it there.
- **One filter, three tabs.** The search box's settled query is read by all three
  scoped tabs, not only the one on screen, and each tab's count is the FILTERED
  total. A tab that has not answered for the current filter shows `–` instead of a
  number from the previous one.
- **The filter travels into `All`, and `All`'s page does not survive it.** Entering
  `All` with a filter reads it with that filter, and editing the filter drops
  `All`'s loaded rows and total, so it can never list rows that belong to a
  previous one. Clearing the filter re-reads the three scoped tabs; `All` is read
  again when you enter it, or at once if you are in it when the query changes.
- **`/issues <number>` opens on one issue, loaded.** `/issues 42` and
  `/issues #42` open the panel on the tab the rail's cache says holds #42 —
  `Assigned` when it is there (an issue that is both yours and assigned opens on
  `Assigned`), `My issues` when it is only there, and `Assigned` when the cache is
  cold or unknown — with #42 selected and its detail read. The view pages up to
  five pages of that tab looking for it, the first page counting; when it is not
  there it looks ONCE in the other of those two tabs (`assigned`/`mine`) before it
  gives up, and only then leaves the first row of the requested tab selected and
  says so on the note row: `#42 is not in Assigned`. The first frame carries the
  facts the rail already knew — number, title, state, labels, assignees, author —
  with the read named below them, so the body following behind never begins as a
  bare `loading…` pane. Any other argument keeps the command's refusal,
  `Unknown option "<what you typed>". Use /issues.`, so a typo opens nothing. The
  selection is one-shot: the first key you press spends it, and a later filter,
  refresh, tab switch or page never moves the focus back to that number.

## `/issues` pins the repository

The repository identity (`<host>/<owner>/<repo>`) is pinned when the list loads,
and the host is part of it. Every page, detail, label, assignee and comment read
binds that pin, and so do every action and the `o` browser opener. If
the checkout's remote moves while the reader is open, mutations refuse with
`the checkout's repository changed since this issue list loaded (now … instead of
…); reopen /issues`, and the reads keep the displayed repository. An issue
number on screen can never be sent to another repository.

A NUMBERED open — `/issues <n>`, the form a rail click sends — first takes the
ROW's identity: the click carries the repository the rail proved when it READ that
row, and the open pins that exact `<host>/<owner>/<repo>` with no probe at all — no
`git`, no `gh` — so the first frame paints as soon as the TUI helper is loaded. The
number belongs to the repository the row was read from, so that is the right target
even if the checkout has moved since; the hint is used once, cleared with the click,
and only in the session generation that read the row, so a row the host retained
across a session boundary still dispatches its number but leaves no hint behind. The
identity is normalized with the same function every pinned read uses, and a value
that does not normalize into `<host>/<owner>/<repo>` records no hint at all.
Without it (a typed `/issues 12`, a hint that is gone) the open pins the checkout's
CACHED scope instead of forcing a fresh `git`/`gh` proof before the first frame, and
a cached pin that cannot be read falls back to the fresh proof once. A typed
`/issues` always proves freshly. The `o` opener binds the same identity to `-R`,
normalized the same way, so a raw value never reaches gh.
Nothing that mutates is loosened: every action re-proves the checkout with a fresh
read and refuses on drift, as above.

## `/prs`: the pull request panel

`/prs` is the same reader for pull requests: the list on the left, the pull
request on the right, and the same frame, search row and note row. Opening it
reads the three scoped buckets only — `My Pull Request` (`author:@me`), `Needs My
Review` (`review-requested:@me`) and `Involved` (`involves:@me -author:@me`, so a
pull request you opened never repeats there, as in `/issues`) — one cursor page
each, open pull requests, newest update first. `All` costs nothing until you ask
for it: the `g` view is the repository's own pull-request connection
(`pullRequests(states: OPEN)`), read on first entry, reused on the way back and
never prefetched, so it is not a fourth tab and the prefetch never reads it.

- **The pane starts with the facts the issue reader also shows, plus the pull
  request's own.** In this order: `#69 title`, the
  state row (`[open]`, or `[draft]` for a draft), `labels: …` (`(no labels)`
  when there are none), `assignees: …`, `reviewers: …` with each reviewer's own
  mark — `review requested`, `approved`, `changes requested`, `commented`,
  `dismissed`, and no mark at all for a state it cannot name — then
  `by <author> · created <ago> · updated <ago>` and `👍 n · m comments`.
  While the richer read is still in flight the row's own facts are painted and
  the read is named (`loading…`): nothing the row never carried is invented.
- **`linked issues:` is a list of numbers, and every number is its own click.**
  It reads `linked issues: #12, #14` (ascending, `, …` when the read hit its cap)
  and each `#N` is an independent target — never the whole line — that opens
  `/issues` on that issue. A reference whose repository is not this one is not a
  target at all (see the cross-links section), so nothing here can open another
  repository's same-numbered issue.
- **The two summaries sit between the relations and the body.**
  `Changes` carries `3 files changed +40 -5` and `7 commits 2h ago`; `Checks`
  carries `5 checks · 1 failed`, `5 checks · all passed`, `5 checks · pending`,
  `no checks` or `checks unknown`, plus `failing: build` naming the checks that
  failed. A block is painted only when the read carried the numbers it
  summarises, so a repository without checks simply draws none. Then the body and
  every comment follow, ending with `(end of pull request)`.
- **Both reading panes separate their blocks with one full-width rule.** The
  metadata block (in `/prs`, the `Changes` and `Checks` summaries included) is
  set off from the body, the body from the comments and each comment from the
  next by a `─` line as wide as the pane and painted muted; no rule precedes the
  first row, none follows the last, and a block the item does not have adds
  none.
- **Search is the server's, and it scrolls like `/issues`.** Every page request
  carries the query, a settled query is read after a short debounce, and the
  answer is never re-filtered as literal title text. The pane pages with the
  shared preview bindings (`ctrl+j`/`ctrl+k`, their shifted and `pgUp`/`pgDn`
  alternates, and half a page with `ctrl+d`/`ctrl+u`), and `]`/`[` scroll the list.
  A tab that has not answered for the current filter shows `–` instead of a count
  from the previous one. `All` names its read on the note row — `via connection
  (exact total)` or `via search (total capped)` — exactly as `/issues` does.
- **`/prs <number>` opens on one pull request, loaded.** `/prs 69` and
  `/prs #69` open with #69 selected and its detail read. The bucket is the one a
  rail click named (the one-shot hint below), else `My Pull Request`; the view
  reads up to five pages of that bucket looking for the number, then looks ONCE
  in the other of the `mine`/`review` pair, and only then leaves the first row
  selected and says `#69 is not in My Pull Request` on the note row. Any other
  argument keeps the command's refusal, `Unknown option "<what you typed>". Use
  /prs.`, so a typo opens nothing.
- **It pins the repository the same way.** Every page, detail, label and assignee
  read binds the pinned identity, and every action re-proves the checkout freshly
  before it runs and refuses on drift with the same sentence `/issues` uses
  (`the checkout's repository changed since this issue list loaded (now … instead
  of …); reopen /issues`). A NUMBERED open pins the scope the checkout already
  proved, so its first frame is not behind a fresh probe; a typed plain `/prs`
  keeps the fresh proof, and a cached pin that cannot be read falls back to it
  once. Nothing that mutates rides a pin. A write with no checkout and no pin
  resolves the ambient repository ONCE and pins it host-qualified for the role
  read and the write alike, so a default that moves mid-action cannot authorize
  one repository and write under another (`github.company.example/amber/widget`
  stays itself), never a bare `owner/name` re-qualified as github.com. That
  ambient host comes from the repository lookup itself — `gh repo view --json
  nameWithOwner,url`, read from the URL gh answered — never from a github.com
  assumption. The API host travels with the call too: `gh api`/GraphQL never
  read it from `GH_REPO`, so every `api` child carries `--hostname <host>`
  (after its own flags, so the query slot is unchanged) and every child of that
  scope carries `GH_HOST` — github.com INCLUDED, because gh's own default may
  itself be an Enterprise server. The host is named only when the call can prove
  it (an explicit pin, `GH_HOST`, or the host half of `GH_REPO`); a caller
  environment that selects a different server is left exactly as given, so the
  identity resolution still refuses it before any child runs.
- **The `o` key opens it on GitHub.** `gh pr view <n> --web -R
  <host>/<owner>/<repo>` — the pinned identity, normalized the same way, never a
  raw value.
- **Without a usable `gh` the panel refuses instead of opening.** A failed gate
  notifies `prs: <gh's own answer> — /prs cannot open until then`, or `prs: the
  gh CLI is not available; install it (https://cli.github.com) and run \`gh auth
  login\` — /prs cannot open until then`; a cwd outside a repository gets the
  shared `not a git repository` line. A host with no overlay gets one honest
  line instead: `prs: 12 pull request(s) across 3 pages (the viewer needs an
  interactive session)`, counting the rows the three scoped reads answered.

## The `/prs` actions, gated by capability

The capability map comes from the repository role the detail read reported, and
it fails closed exactly like `/issues`: anything but a literal `true` means no
hint, no editor, no merge step and no write.

| Action | Needs |
| --- | --- |
| Comment | read access — deliberately ungated, in every pull request state (a merged or closed one included), because GitHub lets anyone with read access comment; a comment goes to the number its composer was opened for |
| Labels, assignees | `TRIAGE` or above |
| Creating a label from the label picker | `WRITE`, `MAINTAIN` or `ADMIN` (`canCreateLabels`, re-checked when the editor saves) |
| Close, merge, linked issues | `WRITE`, `MAINTAIN` or `ADMIN` |
| Merge, in addition | a pull request that is not a draft, and at least one merge method the repository allows |

Each refused key names the capability it wanted and reaches no seam: `labels
cannot be edited: this repository permission is missing`, `assignees cannot be
edited: this repository permission is missing`, `pull requests cannot be closed:
this repository permission is missing`, `pull requests cannot be merged: this
repository permission is missing`, `linked issues cannot be edited: this
repository permission is missing`. Every editor save re-reads the captured
number's OWN detail first — capabilities and state together, and the NEWEST read
for that number wins, so a positive answer that settles after a newer negative
one can never revive the write. A role withdrawn (or a row substituted by a
reload) while an editor or the confirmation is on screen therefore never reaches
GitHub, and neither does a label created without the creation capability
(`new labels cannot be created: this repository permission is missing`). A pull
request that is no longer OPEN is refused there too, with its own sentence and
no child: `pull request #69 is not open; it cannot be closed`, `pull request #69
is not open; it cannot be merged`, `pull request #69 is not open; its linked
issues cannot be edited`, `pull request #69 is not open; its labels cannot be
edited`, `pull request #69 is not open; its assignees cannot be edited`. The
client enforces the same rule for close, merge and the linked-issue body edit,
reading the state in the round trip that proves the role.

Every confirmation and the comment composer keep their pull request in view: the
list follows the captured number when a reload moves it out of the window, a row
the list no longer holds is still named on the step's own line, and that line
(`Confirm merge #69`, `Confirm close #69`, `Comment on #69`) is reserved a pane
row no scroll window can clip. A frame too short to hold it — under seven rows —
refuses to confirm instead of acting on a line the reader cannot see: `the
terminal is too short to confirm this pull request; enlarge it and press the key
again`.

- **Merge is a step of its own.** `m` opens it and the pane reads `Merge` over
  five rows: `Type:` (only the methods the repository allows — `◂ merge ▸` when
  there is more than one, the bare word when there is only one), `Commit
  message:`, `Description:`, `Confirm merge #69` and `Cancel`. `↑`/`↓` (also `j`/`k`
  and `tab`) walk the rows, `←`/`→` (also `space`, `h`/`l`) cycle the type while
  the type row has the focus, typing edits whichever text row does, `enter`
  confirms from `Confirm merge #69` and cancels from `Cancel`, `enter merge` sends
  from anywhere and `esc` cancels. The message and the description open
  prefilled with GitHub's own proposals: a merge proposes
  `Merge pull request #69 from owner/branch` with the pull request's title as the
  description, and a squash proposes the title alone. A rebase merge takes
  neither, so it
  sends the method alone. A refused merge keeps the step and its draft on screen
  and names the reason — `the repository does not allow the "rebase" merge method
  (allowed: merge, squash)`, `pull request #69 is a draft; it cannot be merged`, or
  `the repository allows no merge method for pull request #69`. On success the
  notice reads `merged` and the row leaves the open list.
- **Close asks once.** `x` (and `X`) paints
  `Confirm close #69` and `This will close the pull request on GitHub.`, and the
  footer row becomes `enter confirm · esc cancel`; `enter` (or `y`) closes, `esc`
  (or `n`, `q`) backs out, and the outcome reads `pull request closed`.
- **Comment names its pull request.** `c` opens the composer titled
  `Comment on #69`, over the row it will post to, and `enter post` sends it to
  that number; the composer works in every pull request state.
- **Assign is a toggle.** `a` opens the assignees editor over the assignable
  users plus every current assignee, `space` toggles one and `enter` sends the
  add/remove delta — so the same editor assigns and unassigns you.
- **The linked issues are the Development relation, and GitHub has no mutation
  for it.** `i` opens `Linked issues` over the pull request's current numbers,
  one `[x] #63 Title` row each — the editor names every issue by NUMBER AND
  TITLE, never by a bare number. The titles come from the same candidate read
  described next, fetched once when the editor opens; a title that read cannot
  answer leaves the row as `#63` instead of blocking the editor. `space` toggles
  one, `n` opens the candidate list, `esc back` leaves and `enter apply` sends
  the add/remove delta. `n` lists the repository's OPEN issues instead of asking
  for a number: the links the draft already holds come FIRST, checked, with
  their real titles, then every other open issue in the seam's own
  hottest-updated order. `space` toggles the focused row, the list scrolls with
  the panel's own scroll keys (`ctrl+j`/`ctrl+k`, `pgUp`/`pgDn`, `ctrl+d`/`ctrl+u`,
  and `]`/`[`) and reads the next page as it scrolls, `enter` keeps the selection
  and returns to the toggles, and `esc` leaves the list without keeping the
  picks it made. A failed read paints its own `issues unreadable: …` line and
  keeps the toggles. A candidate the pull request already links is toggled, never
  added a second time, and the toggles keep working exactly as before, so a link
  unchecked there is still removed on `enter apply`. The pane says what the
  write really is: `closes #N lines in the body`. GitHub exposes no mutation for
  that panel, so the client writes a `Closes #N` line in the pull request body
  through `gh pr edit --body` and preserves every other byte of it — line
  endings included. A number that is not one refuses with `a linked issue needs
  a number`. The rule is a MARKER rule, not a Markdown reader: every line the
  panel adds is `Closes #N <!-- odd-worktree:linked -->`, on a line of its own
  (a blank line first unless the body already ends with one), and a body that
  already declares the number at column 0 — any closing keyword, marked or not —
  is left alone with nothing written. A REMOVAL deletes only a line that is that
  line BYTE FOR BYTE — `Closes`, one space, the number, one space, the marker
  and nothing else, with just the `\r` of a CRLF ending tolerated — so a
  declaration this panel did not write is never rewritten: a number whose
  declarations are somebody else's, or a look-alike such as
  `CLOSES #63 <!-- odd-worktree:linked -->` or one with an extra space, refuses
  with `that link was not added by this panel; remove it on GitHub`, and nothing
  is written. A marked line INSIDE a code fence or an HTML comment is an example
  of what the panel writes, not a declaration, and deleting it would edit that
  example: that removal refuses with `that link sits inside a code fence or
  comment in the body; remove it on GitHub`. Two structure facts refuse BOTH
  directions with `the pull request body ends inside an unclosed code fence or
  comment`: a run of three or more backticks or tildes that starts a line opens
  a fence, only a run of the SAME character at least as long with nothing but
  whitespace after it closes it, and one still open at the end of the body means
  the tail may be code; and an `<!--`/`-->` count that does not pair up — or a
  scan that ends inside a comment — means the tail may be commented out. Nothing
  else interprets the Markdown: every line between a paired fence or a comment
  is never touched, which is what keeps a code example out of reach. The body is
  read once to prepare the edit and once more immediately before the write, and
  that last read answers the pull request STATE with the body: a pull request
  that is no longer `OPEN` refuses with `pull request #N is not open; its linked
  issues cannot be edited`, a re-read that proves no state refuses as an
  unexpected shape, and one byte of difference in the body refuses with `the
  pull request body changed while it was being edited`. Nothing is written in
  any of those cases, so an author's edit or a close that landed in between is
  never overwritten. The outcome reads `linked issues updated`.
- **Any write owns the keyboard until it settles.** A save in flight paints its
  own note and ignores every key, so a second save, a navigation or a keystroke
  can never race it, and a rejected save stays visible with its draft intact.

## The cross-links between the two panels

A click or a rail row can open a pull request that none of the panel's lists holds
(a merged one, or an open one of someone else's outside `All`). `/prs <n>` then reads
that pull request by its number, pins it at the top of the list and paints its real
state; a pull request that is not open is read-only, so no editor, close or merge key
is offered for it. A confirmation always acts on the number it displayed, whatever a
reload did to the rows underneath it. The `/prs` pin-drift refusal names `/prs`
(`…; reopen /prs`), the `/issues` one keeps naming `/issues`.

Both panes publish one click target per relation number, never one per line.

- **The same range answers the pointer.** A `move` over a linked number paints
  exactly that number in the role a rail row takes when hovered (`accent`, in
  bold), a move onto a cell that carries no range clears the highlight, and the
  pane repaints only when the hovered target actually changes.

- **A linked reference is identified by repository AND number.** The rail's read
  and the issue's metadata both ask the linked pull request for its
  `repository { nameWithOwner }`, and one that names another repository is not
  this repository's pull request: the rail draws no mark for it, a rail row never
  routes to `/prs` for it, and the pane paints it as plain `owner/repo#N` text
  with no click range, so a same-numbered lookalike can never be opened (or
  closed) here. A reference that names no repository is kept, because the read
  itself is repository-scoped. The same rule holds the other way round for the
  `/prs` pane's `linked issues:`.
- **In `/issues`**, the pane's `linked PRs: #69, #77` row is a set of independent
  ranges: a left click on one number opens `/prs` on that pull request, while the
  row label, its separators, the truncation ellipsis and a `#N` that appears in
  the title, the body or a comment are not targets. A number the wrap had to split
  across two rows is not clickable at all, rather than half of it being so.
- **In `/prs`**, the same holds for `linked issues:` and `/issues`. Each range is
  recorded while the row is composed — its own line, start and end cell — and a
  click is mapped through the frame the reader last painted, the pane's columns
  and its scroll offset included, so a scrolled pane maps correctly.
- **The panel you clicked in closes first**, and the other command is dispatched
  through the same single-flight path a rail click uses, so two panels never
  stack. A host that cannot dispatch at all gets the same visible refusal a rail
  click gets. A click while that other panel is already opening changes nothing
  and leaves the current panel where it is, instead of closing onto a dispatch
  that would be dropped.
- **`enter` inserts in both panels.** In list mode it formats the focused item as
  `ISSUE #63` or `PR #87`, hands that line to the host's own insertion seam
  (`ctx.ui.pasteToEditor`, the one the file picker already uses) and closes the
  panel; nothing is sent to the agent. A host whose editor refuses the insertion
  gets one honest line naming the text, and the panel still closes. Inside the
  search box, an editor, the merge step and the close confirmation, `enter`
  keeps the meaning it has there. The `/prs` panel with no insert seam refuses
  with `insert is unavailable` and stays open; the `/issues` panel simply stays
  open, because it treats a missing seam as no-op.

## The `GITHUB` rail section

The section is **hidden on a first run** (`defaultVisible: false`, S8: nothing this package adds to
`/gentle:customize` is on by itself): `/gentle:customize` → `Sections` → `github` switches it on, and a
toggle you already saved wins, so a card you had on stays on.

When Gentle Shell draws its rail, a section headed `GITHUB` lists this checkout's
open issues that you AUTHORED (`author:@me`) or are ASSIGNED (`assignee:@me`),
merged into one list: deduplicated by issue number (an issue that is both keeps
the `assigned` row, since that is the tab its click opens), sorted by last update,
seven drawn, and when the read answered with more, an eighth and last dim row
reads `and N more issues` (`N+` when either contributing search was truncated at
its cap, because the real total is larger). The section's own meta reports what it
holds as the count the last read produced, with its unit — `8 issues`, never
`8 assigned` — and, once its second read has answered, the pull requests the same
repository holds for you as `8 issues · 3 pr`. While the rows on screen are the
last good ones it says so: `8 issues · stale`, or `8 issues · 3 pr · stale` when
both reads have a last good answer. The `pr` number is the DISTINCT numbers in
`mine` ∪ `review` (your own pull requests and the ones awaiting your review), so
a pull request in both buckets counts once.

- **One request per refresh.** A refresh is a single `gh api graphql` request with
  three aliased searches — `author:@me`, `assignee:@me` and
  `involves:@me -author:@me`, each open and each sorted by last update — and each
  answers its own `issueCount` and rows. The section draws the merged `mine` +
  `assigned` pair (the `involved` search is only cached, below), and `/issues`
  paints its first frame from that cache.
- **`/prs` paints the same instant first frame.** The pull-request panel reads the
  rail's in-memory entry for the identity it just proved, so the authored and
  review buckets show their rows on the first frame instead of `loading…`, and the
  mount's own reads replace every seeded row (a bucket the rail never read keeps
  its own read). This is the pull-request twin of the issues panel's seed, and it
  costs no child and no disk read on the open path.
- **A second read counts the pull requests.** The same section asks for the
  repository's pull requests in ONE aliased GraphQL request — `mine` and `review`,
  each with its exact `issueCount` and the `linkedIssues` of every row — and that
  answer does exactly two things: it names the header's `pr` count, and it routes
  a row's click. It starts only after the issues read proved a repository, rides
  the same TTL, timer and drawn window, and keeps its own one-read-in-flight
  guard. A failed pull-request read KEEPS the count already painted instead of
  blanking it, and a section that never answered the first time keeps the old
  `8 issues` header rather than claiming `0 pr`.
- **A row is an issue, and its one mark is a pull-request number.** It reads
  `#<number> <title>`, and when one of the issue's cross-reference events is a
  pull request (the read asks for the newest ten of them) its right-hand mark is
  `\ue726 #69`: the nerd-font pull-request glyph U+E726, one space, then `#` and
  the number of the MOST RECENT pull request among those events. It is painted in
  the shell API's own `muted` right-hand column — gray for that segment only, never
  the whole row. No pull request, no mark. That number arrives in the
  same combined request as the rows, so a failed read takes the rows and their
  marks together and lands in the stale state below. The line keeps ONE click
  target — the issue — because a shell API row carries one `onClick` and has no
  per-segment handler, so clicking the number acts on the issue's click below.
- **A row click opens the panel; the overflow row opens it with no number.**
  Clicking an issue row sends `/issues <n>` to the host at once, so the panel opens
  with that issue selected and its detail read — not in a browser. **When the
  issue carries a linked pull request, the click opens that pull request instead:**
  it dispatches `/prs <n>` for the marked number, and the bucket it was read from
  travels with the click as a one-shot hint (`review` when the pull request is in
  that bucket, `mine` next, `all` when it is in neither), so the panel opens on
  the list that actually holds it. `Needs My Review` wins over `My Pull Request`
  when the pull request belongs to both. The bucket is decided against the
  buckets the rail holds when the click RUNS, so a retained row follows the read
  that landed since it was painted. `/issues`' own `o` key is still the browser
  open, `gh issue view <n> --web -R <host>/<owner>/<repo>`. The click does NOT
  prove the repository: the panel pins and proves it itself when it opens,
  exactly like a typed number, so a row retained across a checkout change still
  dispatches its number and the panel decides what it opens. What the click still
  refuses is a host that cannot dispatch at all, and that refusal is VISIBLE: one
  transcript entry through the host's `appendEntry` seam, or the host's notice
  seam when it has no entries — never only a field on the snapshot. The `and N
  more issues` row names no issue, so it sends plain `/issues`. Both are deferred
  off the paint path, run once per click, and a failure never escapes into the
  rail; a dispatch reports that the command was sent, never that a panel opened.
- **One open at a time, and a swallowed click is invisible.** While a click is
  being opened, any further click — the same row, another issue, the overflow row
  — does NOTHING: no second `/issues` message, no second overlay, nothing painted
  or announced, and no refusal either; the click just has no effect. The effect
  comes back when the panel mounts, when an open ends without one (the command
  refused, the identity could not be proven, the dispatch threw), or after a
  bounded safety interval of about ten seconds if the host never ran the command
  at all. A typed `/issues` is never held back.
- **It reaches the host only through this package's shell API.** The
  section is read from the published sidebar-section API — the object in the
  `Symbol.for("odd-worktree/shell-api/v1")` slot, after its schema and version gate
  — or from the one `odd-worktree:shell-ready` announcement when the API
  publishes later. That API is this package's own code: `lib/shell-api/`, imported by
  the core entry as `../lib/shell-api/extension.ts` and by each of the others as
  `../lib/shell-api/api.ts`, which publishes the same slot, so it publishes the object at
  module load, there is no runtime dependency and no import by package name, and nothing has
  to be installed beside this package for the section to exist (invariant 32). An
  INCOMPATIBLE object already on the slot — another plugin published first —
  registers nothing of this package's surface, and the package says so once in its own
  words, naming the slot. A host that
  has the API but draws no rail registers the section and never paints it — that
  is the API's answer to a host without a sidebar, not a failure here. Its
  `/gentle:customize` → `Sections` visibility toggle belongs to the shell API, so a
  host without the API has neither the section nor the toggle. The section
  declares no preview of its own: every `Sections` row draws the host's single
  shared list of active sections — `[changes] [rdd] [agents] [todo] [usageCost] …` —
  and the shell API appends that section's `rowLabel` — `github` for this one, `odd`
  for the ODD rail below — to it while the section is shown, leaving it out of a
  `hidden` row's hypothetical. There is nothing to opt into, and `registerSection`
  has no `preview` field. The row was named `issues` before the pull requests
  joined it; it is `github` now, and that is the name a `/gentle:customize` →
  `Sections` row shows. The section also
  declares `placement: 'end'` (shell API `0.13.0` lets a section name
  where it sits in the rail): the GITHUB card goes after every native card, which
  is where it always went and the shell API's own default, said out loud so it does
  not depend on a default another release could change; an older published object
  ignores the field. The API this package publishes reports `VERSION` `0.17.0`, so
  every version gate this
  reference names — `0.6.0`, `0.7.0`, `0.9.0`, `0.12.1`, `0.13.0` — is always
  satisfied; they stay documented because the code still answers them.
- **A frame never waits on `gh`.** The host calls `lines()` and `meta()` once per
  frame and both return synchronously: they read one in-memory snapshot and only
  ever schedule the refresh. The session's `gh` gate is dispatched startup work,
  never an awaited step: no child process and no network call sits on the path
  that opens a session or switches to another one, and `/issues` and `/prs`
  probe `gh` themselves the moment you open them. A snapshot older than 60 s
  schedules exactly one deferred refresh, and only a drawn body frame schedules
  it at all — the header
  call never does. While the section is DRAWN it also re-reads on TIME: one
  self-scheduled, unref'd timer at a 20 s floor, re-armed only from its own fire
  and stopped by itself the moment the section leaves the drawn window — two
  minutes without a frame. That one timer covers BOTH reads: the pull requests
  are asked on their own threshold behind the same floor and the same window, so
  a fresh issues snapshot never keeps an aged `pr` count on screen. A hidden
  section keeps no timer, spawns nothing and
  reads nothing, and showing it again starts from `loading…`. Each turn of yours
  (`before_agent_start`, then `turn_end`) can ask for a read too, behind a 30 s
  floor measured on the last ATTEMPT: a failed read starts that floor, so a `gh`
  that keeps failing is not retried every turn, and the in-frame TTL counts from
  the attempt rather than from the last success. It asks only while the section
  was drawn within those two minutes, and with the 20 s timer keeping the
  snapshot fresher than its floor it adds no read of its own. A `bash` result
  whose command mutates an issue or a pull request is the one event that FORCES a
  read right after it — it bypasses both floors and is capped to one per 5 s, so a
  script that runs several `gh` writes cannot storm the API. Only `bash` is
  classified, only its command text, and only while the section is drawn. A
  collapsed section is still drawn — its header is painted, and that stamps the
  frame — so the timed read applies to it too. `session_shutdown` and a session
  that starts in another checkout drop the snapshot, so the rail falls back to
  `loading…` instead of the previous checkout's rows; a read still in flight at
  that boundary paints nothing and writes nothing to the cache, and a refresh
  still queued dies with the generation it was queued under instead of reading
  with no context. A `/reload` fires no `session_start`; the section re-learns its
  session on the next turn, so it keeps reading the checkout the session runs in
  and not the host process's own directory.
- **A failed refresh keeps the rows.** Once a list is on screen, a refresh that
  fails does not replace it: the same rows, in the same order, with the same
  marks, stay where they are and the header reads `8 issues · stale` (or `8
  issues · 3 pr · stale`) instead. A transient `gh` stall is therefore a stale
  list, not an empty one, and the next successful read clears the mark. A failed
  pull-request read alone keeps the count it already painted, and a section that
  never read one simply keeps the `8 issues` header.
- **Every state is a row, none is a throw.** `loading…` (dim) before the first
  answer, `no open issues` (dim) for an empty result, and one error row naming the
  failure — but only while there is nothing to show; after that, a failure is the
  stale state above. The error row covers a failed `gh` read and a checkout whose
  own repository cannot be resolved; the resolution fails closed, exactly as
  `/issues` reads it, and no `gh` call is made without a proven identity. A cwd
  that is not inside a repository is not that error: the section's one line is
  exactly `not a git repository`, in the `dim` gray role and with no path, while
  `/warp` and `/issues` keep their own, fuller sentence. Neither is a checkout that
  IS a repository but has no remote: there is no GitHub repository to read from, so
  its one line is exactly `not a GitHub repository`, in the same `dim` gray role.
  gh's own `no git remotes` answer becomes that state — no read, no timer, and never
  its long failure sentence in the error tone; `/issues` keeps its own wording. A missing `gh` CLI never
  reaches this section at all — without the CLI the extension never adds it to the
  rail, so there is no line to draw — and the one `dim` `gh CLI not installed` line
  is the fail-closed answer for a `gh` that disappeared after the extension loaded,
  with no read and no timer. A failing
  click is recorded instead of thrown, and it never turns the list into an error
  row.
- **One cache, two halves, per repository.** The three scoped views live in one
  cache keyed by the repository identity the read was proven against, so a session
  that moves between checkouts never shows one repository's rows under another's
  name. The first half is in-process (`lib/issues/related-issues-cache.ts`: no imports,
  no child process, no disk) and owns what a read MEANS — the plan, the merge,
  the count invariant. The second is on disk (`lib/issues/issues-cache-store.ts`): one
  versioned document, `issues-cache.json` under `$XDG_CACHE_HOME/odd-worktree/`
  (else `~/.cache/odd-worktree/`), one entry per identity under the same key,
  bounded to the eight most recent identities and written through a temp file and
  a rename, so a failed write leaves the previous document whole.Nothing there is
  on a paint path or on `session_start`: the loader hydrates an entry before its
  plan and queues the write fire-and-forget, one in flight, and a session boundary
  does NOT clear it — the entries are the point — so a warm identity's first read
  after a restart is already a delta. The first read takes up to 100 per view,
  later reads the newest 20, merged by issue number. A merge cannot see an issue
  that was closed or unassigned, so each view is held to one invariant: after a
  merge its cached count must equal the `issueCount` the same answer reported, and
  a mismatch makes the NEXT read a full one; so does an entry whose last FULL read
  is older than ten minutes, since a delta renews only the sync time and never
  that bound. Persistence never defeats either rule: an entry that is inconsistent
  or past that ten-minute bound is not hydrated at all, so it is read whole. A
  view with more than 100 issues is
  reported truncated — that is the `N+` in the overflow row — instead of being
  looped over, and a failed read leaves the cache untouched. A session boundary is
  durable: a read in flight when the session shuts down cannot repopulate the
  cache, and an answer older than one already applied is ignored rather than
  written over it.
- **`/issues` opens from this cache, and owns none of it.** When the rail has
  filled an entry for the repository the panel itself proves, `/issues` paints its
  first frame from it and reads ONE tab at mount instead of three: the tab on
  screen is read at mount, the other two are seeded and read the first time you
  open them, and every answer replaces the rows it seeded. With no entry for that
  repository the open is exactly the one it always was: three scoped reads at
  mount. The panel is a reader only — the rail keeps the entry's ownership (its
  read, its merge, the count invariant above, the persisted copy, its generation
  at a session boundary), and nothing
  the panel does adds, shrinks or rewrites it. `All` is never seeded: the cache
  holds the three scoped views only, so that view still costs its own read the
  first time you enter it. A seeded row is not an answer: it carries the query it
  actually answered (the empty one), so typing a filter stops painting it and its
  count becomes `–` until the filtered read answers, exactly as a freshly loaded
  page behaves. And a numbered open that has not yet proven its number refuses
  every one-row action — labels, assignees, comment, close and the browser — with a
  line naming the number, keeping your draft, so a click can never act on a row
  other than the one you asked for while the page is still loading. An entry the
  rail calls inconsistent, and a view it
  reports truncated, are seeded inexact — the tab's count wears a `+` — because a
  total derived from rows the rail itself does not trust is a number it refuses to
  report.
- **The pull requests have their own document.** The rail's second read is
  persisted the same way and by its own module (`lib/issues/prs-rail-store.ts`): one
  versioned document, `prs-rail.json` under the same cache directory, one entry per
  repository identity, bounded to the eight most recent and written through a temp
  file and a rename. It stores the two bucket rows, each bucket's total and the
  moment they were read — never a count, because the header's number is derived
  from those rows plus those totals — so a stored entry can never contradict what
  is painted, and a total below the rows it came with (or one that is not a count)
  is ignored, leaving the rows as the floor. That is why the number is the same on
  both sides of a restart: 50 rows with a total of 52 paints `52 pr` while the live
  read answers and again from the store, never `50 pr`. The extension's async
  loader is the only reader and the only writer: a cold start paints the stored
  rows at once (`2 issues · 1 pr`) while the live read is held, with the entry's own
  `syncedAt` as its age so it never passes for a fresh read and never defeats the
  TTL; the live answer then replaces it, the entry is also the fallback for a read
  that failed, and it is written only from a successful read in the generation
  that asked. Both of those paints ask the section for the repaint the new count
  needs. A document of an older version is a cold cache (silence, never an error),
  and a mutation made in `/prs` marks the identity so the stored rows are not
  offered back as if nothing had changed.
- **The scope is this checkout's repository, and nothing else moves.** It is the one
  repository both readers are pinned to, not every issue or pull request across
  every repository you touch. `/issues` keeps its own four tabs, its own repository
  pin and its own reads, and `/prs` keeps its three scoped tabs and its lazy `All`;
  the only thing they take from the section is the cache entry
  above, which they read and never change, so the section neither grows a second
  reader nor hands its state over.
- **What it needs.** `gh`, authenticated (`gh auth login`); a checkout whose own
  repository can be proven — a failed proof is the error row and makes no `gh`
  call; and a Gentle Shell that
  draws a rail. `gh` decides whether the GitHub surfaces EXIST at all: without it on
  `PATH`, `/issues` and `/prs` are never registered and this section is never added
  to the rail — no child, no read, no timer, nothing to refuse and no line to draw.
  Every other surface (`/warp`, `/odd`, `/files`, the tools, the cards, the bash
  design, the prompt append, CodeGraph) keeps working without it.
- **The `gh` check never delays a session.** Whether `gh` is usable (`gh api user`,
  `gh repo view`, plus the checkout's own git probes: about a second of network) is
  decided in the background: `session_start` dispatches it and returns at once, so
  opening Pi, resuming a session and switching sessions never wait for it. The one
  startup notice a failing check gives, and the refusal `/issues` and `/prs` give,
  are the same sentences as before; only when they appear changed. Either command
  typed while the check
  is still running waits for that same check instead of starting a second one. The
  checkout is resolved FIRST, with one local `git rev-parse`, so a session outside a
  repository makes no `gh` call at all and says nothing about it. A verdict is reused
  for five minutes when `gh` works and thirty seconds when it does not (so a login you
  just fixed is noticed quickly), once per checkout and `GH_HOST`, at most eight
  checkouts at a time, and everything is dropped at `session_shutdown`. A verdict that
  lands after its session was replaced is discarded.

## The `/odd` panel: one listing, its checkout cell and its count

The panel reads the same grouped model the `ODD` rail reads and draws it as ONE
flat listing. The model's groups are the CANDIDATES — main's listing, and each
worktree's delta against the merge base compared by content — and the model then
elects ONE copy per ODD name across all of them, so a name is drawn once. Identical
bytes in main and a worktree leave main's copy drawn; bytes that differ leave the
most recently modified copy; with no copy in main and identical copies in several
worktrees the ORIGIN is drawn — the grouped checkout whose name equals the ODD name
— then the newest, then the earlier group; and an unreadable copy is never treated
as identical. A copy whose bytes are already in main is not a difference, so an ODD
that a pull brought into main is drawn at `main` and the worktree that inherited it
contributes no row; a document a worktree inherited from the branch it was chained
off is drawn once, at its origin. A document main no longer holds competes from
every worktree that kept it, so a deleted ODD is still drawn where it lives, while
a copy that differs from main only because MAIN advanced — the worktree never
touched the file — never enters the election, however recent its timestamp.

- **One list, no division.** A frame is a list of document rows, newest first — the
most recently created or modified document on top, an exact tie settled by the name
and then by the checkout that holds it, all code units. Nothing divides it: no
checkout header row, no fold, no chevron, and `enter` on a row folds nothing. A
panel opened from a rail row or from `/odd <target>` opens with that document
selected and read; with no target the newest row is the selection.
- **Each row says where its copy lives.** At the pane's right, in the muted
right-hand role the `ODD` rail uses for its own metadata, a row carries `main` or
the worktree's own name — two worktrees sharing a basename are told apart by the
shortest trailing path segments that distinguish them. The cell is reserved: a pane
too narrow for both shortens the NAME — wrapped while it has room, then cut with the
pane's own ellipsis — and never drops the checkout.
- **The title counts the listing.** `43 documents` is how many documents the ONE
listing holds; a live query narrows the rows on screen, never this count.
- **`a` decides which checkouts are candidates.** It alternates the session's
registered worktrees with every worktree Git lists for the clone, and the model is
reloaded in the scope it names. Nothing inside the listing is folded, added or
removed by it.
- **Freshness.** The panel re-reads the model every time it mounts and on `r`; the
`ODD` rail re-reads on its own floor, on the session's touches and on the host's
worktree registration announcement. Nothing polls in the background for the open
panel.

## The `ODD` rail section

The section is **hidden on a first run** too (`defaultVisible: false`, S8), switched on from
`/gentle:customize` → `Sections` → `odd`; a toggle you already saved wins.

A second sidebar section, beside the `GITHUB` one and titled `ODD`, listing the ODDs
THIS SESSION is associated with, across the checkouts it knows about. It is
placed right after the host's own `AGENTS` rail part (`placement: { after: "agents" }`),
never at the top. Rows are the associated ODD documents under `odd/tasks/`, read
from the same grouped model `/odd` draws.

- **One row per ODD NAME, never one per checkout.** An ODD that exists in main and in
a worktree is ONE entry, and the row's right-hand column — the shell API's own muted
`meta` cell — names the copy the click will open: `main`, or the worktree's own name,
never a path. That is the ONE copy the grouped model's election kept, so the rail and
the panel never disagree about which checkout holds an ODD: identical bytes in main
and a worktree leave `main`, bytes that differ leave the most recently modified
copy, and with no copy in main and identical copies in several worktrees the ORIGIN
— the grouped checkout whose name equals the ODD name — is drawn, then the newest,
then the earlier group. An unreadable copy is never treated as identical.
- **The scope is the session's ASSOCIATION, inside its registered worktrees.** The
rail lists only the ODDs this session is associated with — never every document on
disk. Association is by ODD NAME (`odd/tasks/<name>.md`), and it is rebuilt from the
session's own history: a successful `write` or `edit` toolCall on that document (its
matching `toolResult` by `toolCallId` must not be an error), the persisted
`odd-worktree.odd-touch` entries, the `files_changed:` paths of a
`gentle-agents.result` report, and the `Spec: odd/tasks/<name>.md` line of a
successful `subagent_run`/`subagent_continue` task — so a subagent's write counts for
the parent. It reads the ACTIVE branch (`getBranch()`, not the append-only
`getEntries()`), which is what makes an OLD session written before the touch entry
existed and a RESUMED one show their ODDs; an abandoned branch's write is not this
session's work. The live touch record is unioned in, so a document the session just
wrote shows at once. A path with `..`, or one that is not exactly
`odd/tasks/<name>.md`, associates nothing, and a touched name no longer on disk stays
hidden. **With nothing associated the body says so:** one dim row reading
`no ODD associated`, the same shape as the `GITHUB` section's `no open issues` line.
Within that scope, the checkouts are the session's registered worktrees: main's ODDs
plus the ODDs of the worktrees this session registered through the host's
`worktree_register` tool — the same session entries the files panel and `/odd`
read — so the rail and the panel answer from one set and stay in sync. A registered
worktree whose `odd/tasks` has nothing new or different from main contributes
nothing at all: no row and no group, since a row is an ODD and not a checkout. A
worktree registered only on an abandoned branch is out of scope for the same reason.
- **The heading carries the count.** The section's right-hand heading value reads
`N odd` — lowercase, in the host's muted role, the way the `CHANGES` card reads
`1 file`. It is every ODD the loaded rows are made of, never only the four the body
can draw, and a list that is no longer live says `N odd · stale` instead of hiding
that. The heading only reads the snapshot: it starts no read, so a collapsed
section still costs nothing.
- **Four rows, then `N more`.** The body holds at most four ODDs; with more, the
fifth line reads `<N> more`, in the dim tone, and is inert — there is no panel
behind "the rest", so it carries no `onClick` at all. A section row's click is a
function or an absent field, and a `null` there makes the shell API reject the
whole body: the card then paints its heading and its count and not one row, until
someone fixes the row. Exactly four ODDs paint four rows and no elision line.
- **Attribution is the filter AND the order.** A `write` or an `edit` whose target is
an `odd/tasks/*.md` document is recorded against the session, and that record is part
of what the rail lists and what puts a name first, and it asks for an immediate
re-read. It is never what decides that an ODD exists or where it lives — the grouped
model answers that, and a touched name with no document on disk draws nothing. Within
the association, touched names come first, by their own touch instant; an exact tie
on touch time follows the order the touches were recorded. For everything else the
order is recency (`mtimeMs` descending) and then the name in code units, so the
sequence is the same on every host.
- **A click opens `/odd` on that document; it does not mount a panel itself.**
Clicking a row sends `/odd <absolute document path>` to the host at once, so the
viewer opens on that ODD — the copy the row's `meta` named — and the panel decides
what it reads. One open at a time: a click while an open is in flight does nothing at
all — no second message, nothing painted, nothing refused — and the rail answers
again once the command runs, or after a bounded safety interval of about ten seconds
if the host never ran it. A path holding spaces is one argument, exactly as typed.
- **A frame never runs `git`.** `lines()` reads one in-process snapshot and only ever
SCHEDULES the read: the grouped model (`git worktree list`, then one comparison per
worktree with something to compare, and one content hash only for a name more than
one group carries) is read off the frame, behind the section's own
TTL, and again — immediately — when the session records a touch, when a subagent
result is persisted (the `gentle-agents.result` message is what the parent reads its
own history from), or when the host announces
that a worktree was registered. A `session_start` does not read anything itself: it
rebuilds the session's association and drops
the previous session's rows, so the next drawn frame schedules the read instead of
waiting out the TTL. A hidden section schedules no read of its own — a drawn frame
is what owns the timer and the staleness path — but the session's own recorded touch
asks for one immediate read even with no frame drawn. The
registration announcement is the host event `gentle-pi:session-worktree-changed`, an
observed seam that gentle-shell does not document as a contract: if it is renamed or
never arrives, the TTL is the floor and a worktree registered mid-session appears at the
next refresh, up to a minute later.
- **It does not depend on `Worktrees+`.** The rail is not one of the worktree
surfaces: with that module Off the worktree tools, `/warp` and the guards are gone
and this section is still registered, because what scopes it is the session's
registered worktrees. The ONE gate is the shell API: a host that published no
compatible object gets no section (no notify, nothing else touched), and a shell API
announced later registers it through the one `ready` subscription. `session_shutdown`
disposes it — the shell API's unregister and the section's own `dispose()` — so the
ended session leaves no read and no click behind.
- **What it needs.** A checkout whose repository git can be read, and a Gentle Shell
that draws a rail. No `gh`: unlike the
`GITHUB` section, this one has no CLI of its own, no network and nothing to refuse.

## `/files`: the picker, its scopes and its orders

`/files` browses one checkout's files: the list on the left, a live preview on
the right, and a search row that is always active directly under the title.
Typing filters immediately — there is no mode to enter and no "type to search"
hint — so navigation and scrolling use modifier combinations, and a query that
matches nothing paints `No files match "<query>"`.

**The query matches like fzf, never like a substring search.** A query is a set of
space-separated terms, and every term must appear in the WHOLE path as a
SUBSEQUENCE — its characters in order, gaps allowed — so `odd worktrres` finds
`tests/odd/odd-worktrees-prompt.test.ts` and `slu` finds `src/lib/util.ts`. The terms
are ANDed, each matched on its own, so one matching term is not enough. A term
carrying an uppercase character is matched case-sensitively and every other term
case-insensitively — smart case — so `readme` finds `README.md` and `ReAdMe` finds
nothing. There is no typo tolerance and no fuzzy distance: `acb` never matches
`abc`. The score only RANKS what matched: a character at the start of the path or
of a word, one on a camelCase hump and a run of adjacent characters are worth
more, every skipped character costs, and in the `files` order the best score sorts
first with the listing order deciding a tie (`tree` and `ext` keep their own).
Every character a term matched is painted in the theme's `accent` role over
whatever role the half it falls in already wears, so a hit reads the same inside a
dim directory and in the file's own name — the FOCUSED row included, which keeps
those roles inside its focus band, so a query that narrows the list to one file
still shows its dim directory, its bright name and its accented match. Every index
is a position in the ORIGINAL path, so a character whose lowercase is more than
one code point long shifts no cell.

The list is Git's own (`git ls-files --cached --others --exclude-standard`), so tracked files and
untracked-but-not-ignored files appear and `.gitignore` is respected. A changed
file sorts above the unchanged ones, wears this package's own badge — `A` for a
file the branch added, `M` for one it modified or that carries an uncommitted
change, `U` for one Git does not track yet — and its age in `s`/`h`/`d` at the
right; the ages are computed when the panel opens and never refreshed live. Its
title carries the checkout's path and, when the checkout is ahead of its base,
the distance: `Files · <path> · ↑3 main`, ahead only, never next to a behind
count. Where
the change state comes from depends on the scope: the `main` row reads the
checkout's own `git status`, so a commit there clears the badge, while a worktree
reads `git diff --name-status -z --no-renames refs/heads/<principal>...HEAD` —
the net record of what its branch changed ahead of the branch the principal
checkout has, one state per path, with its uncommitted work unioned in — so
committing a worktree keeps its badges. `--no-renames` is what keeps that read
read-only in a partial clone, and an undetected rename still reads as its new path
being added. A file the branch deleted is not listed: the panel lists files that
exist.

**A scope step, always.** `/files` first asks which checkout to browse — `main`
included, so an unregistered session chooses its own checkout instead of being
dropped straight into the current directory. The default rows are the session's
own: `main`, the checkout the session stands in (once, when that is `main`) and
the worktrees this session registered with `worktree_register`, each row reading
`<odd> · <branch>` and its `±n files` (`±1 file`). A worktree that only exists for
some ODD is not on that list. `a` widens it to every worktree Git lists for the
clone — the ODD ones and the ones created outside this package — and back, and the
footer names the list the key switches to (`a all`, then `a registered`); a
checkout both lists carry keeps the cursor. Above that card's
footer sits the focused scope's detail line: the last commit subject, then
`±n files`, the age of the last modification as `33s ago`, and ONE distance —
`↑n main` when the checkout has commits the comparison does not, `↓n main` only
when it has none — the `main` row compares with `origin/main`, every other
checkout with the branch the principal checkout has (`main`, or `master` in a
`master` repository). That branch is the SAME ref the picker's badges were read
against, resolved once per scope and handed to both reads, so the distance the
step paints and the marks the picker paints can never describe two different
branches — a `main` the principal checkout is not on is never the comparison — and
a field that is zero or absent is not painted at all.
Both arrows never appear together: a worktree is almost always behind its
principal branch, so `↑1 · ↓310` reads as a contradiction even though both counts
are true. The wider `a` list is NOT read before the step paints: it costs two
bounded Git reads per checkout, so the step opens on the session's rows alone
and reads the wider one the first time `a` is pressed, reusing the worktree
listing it already has. While that read runs the footer's own entry says so —
`a reading all …` — instead of freezing or drawing a part-filled list, and the
answer is kept for the rest of the open, so pressing the key again switches back
and forth without reading anything. A read that fails leaves the session's rows
on screen with one line naming the failure, and the key reads again on the next
press.

**One option per key.** The footer names one binding per action even when several
work, and both keys stay live. The compatibility bindings it never names all
work: `home`/`end` (the first and last row), `pageup`/`pagedown` (a page of rows
at a time), `ctrl+home`/`ctrl+end` (the preview's first and last line),
`ctrl+shift+j`/`ctrl+shift+k` and `ctrl+c`. The list paints its own tokens in the
order the reader walks them — `↑/↓ move · → preview · ctrl+j/k scroll · ctrl+o
order · ctrl+u clear · tab select · ctrl+n note · ctrl+e edit · enter insert · esc
close`, with the tree's two fold keys right after `ctrl+o order` — because `→` is
the other place the focus goes, the keys that change what the list shows come
before the keys that act on a row, and the send and the exit come last; `tab`'s
token states the action it has on the focused row, and `ctrl+n note` and `enter
insert` are named only while their key would do something.

**The three orders.** `ctrl+o` cycles `files` (the default: one flat list with no
groups, changed files first and the most recently modified first), `tree` (an IDE-style folder tree — inside a folder
its subfolders come first and then its own files, so at the top level every
folder group paints before the files at the repository root) and `ext` (one group
per extension named with its dot, alphabetical by path inside, the extensionless
group last). The active order is painted, once, at the right of the info row under the
search row (the footer does not repeat it), which also carries the counts: how many files the query lists out of
the whole listing, the number of FILES the send carries in parentheses — every
file with a whole-file mark OR any stored note, a fragment set or a whole-file
comment, counted once each — and, once the panel holds one, the note count, which
still counts fragments and whole-file comments — `202/202 (4)` with four files
marked and no note, `202/202 (5) · 3 notes` with five files to send and three
notes stored. `tree` and `ext` are foldable and open folded:
every group row paints `▸` when it is
closed and `▾` when it is open, in the grey role so the structure reads apart
from the files. Choosing an order (or cycling to the other tree) leaves open only
the groups holding the highlighted file — `src` and `web` for `src/web/test.ts` in
`tree`, only `ts` in `ext` — and closes the rest. Every row takes the cursor — the
arrows, `home`/`end`, the wheel, a click and a query stop on a folder or extension
row exactly as on a file row — but a group row is never marked, inserted or
opened: `tab` on it marks nothing, and `enter` on it sends the `tab` selection
and the noted files alone, closing with those files when there is at least one
and inserting nothing while the panel stays open when there is none. `space`
folds the focused group, or the one holding the highlighted file when the cursor
is on a file (its parent folder in `tree`, its extension group in `ext`), so a
tree is reopened by focusing its group row and pressing `space`; a click on a
group row focuses and folds it in one move, and the row the key folds is the row
the cursor keeps. `shift+space` collapses every group, the ones holding the
highlighted file included, and leaves the cursor on the group row that held it;
pressed again with every group collapsed, it expands them all. The footer labels
it `shift+space collapse all` or `shift+space expand all` to match what it will
do; it needs a terminal that reports the chord (Kitty keyboard protocol or xterm
`modifyOtherKeys`), and elsewhere `space` still folds one group at a time. In the
`files` order neither key does anything and the footer does not name them. A
non-empty query forces every group open, and the fold keys do nothing until it is
cleared. In `files` and `ext` a file row reads `directory/file`: the directory and
its `/` in the theme's `dim` role, the file name in the row's own text role, so
the path leads and the name ends the row. In `tree` the label is the name alone,
because the tree already places the file under that folder, and the matched
characters paint over either half.

**What `enter` inserts.** `enter` is the insert key and nothing else: in every
order it never folds a group, which stays on `space`, `shift+space` and the
click. Its file set is every file selected with `tab` and every file that holds a
note, each once, in list order: the file that merely holds the list focus is never
added, so a file travels marked or for a note and for nothing else, and the footer
names `enter insert` only while that set is not empty — with nothing to carry,
`enter` inserts nothing and the panel stays open. What is inserted is text and
nothing more: the panel closes, focus stays in the input and the message still
waits for you. A group row adds no file of its own, so `enter` on a folder or
extension row sends only what `tab` marked and what the notes name. A file below
the session's cwd is inserted as `@` plus its path from that cwd (`@AGENTS.md`,
`@lib/shared/view-layout.ts`); any other file — one of another checkout, or one outside
the cwd — is inserted as its real absolute path, because `@` resolves against the
current directory and would name the wrong file.

**A send with notes is one listing.** With no note stored, the payload stays that
space-separated run of references. As soon as the panel holds one fragment or one
whole-file comment, the same `enter` inserts an ordered listing instead: the files
of the set in that same order, one `- ` row each and one more for every fragment
or comment it carries, the reference in the same `@` form, and ` · ` (space,
middle dot, space) before every comment.

```text
- @AGENTS.md
- @lib/files/files-preview.ts:76-89 · the margin, the added number and the comment chrome
- @lib/files/files-picker-view.ts · the send carries the notes out, nothing else does
```

A file carries one mode at a time, so its lines are one or the other: a
whole-file comment lists as `- @path · comment`, or its fragments list
ascending by start line as `- @path:start-end · comment`, and a fragment stored
with an empty comment lists its range alone. A marked file with no note is its
bare `- @path`.

**The notes are ephemeral.** Fragments, their comments and the whole-file
comments live in the panel's own state and nowhere else: closing without sending
loses them, and nothing is written to disk or to a session document. The send is
the one way out.

**The layout.** The search row takes the list pane's width, the info row sits
directly under it, and the preview's box top border rides that info row while its
bottom border closes on the list's last row, so the preview uses the body's whole
height beside the list instead of sitting below the search. A full-width rule
then closes the body under both columns, aligning the separation below the list
with the preview. The title row carries the path being listed right after the
panel's name — `Files · /home/you/dev/odd-worktree`, elided from its left when the
card is narrow — with `esc` alone in the far corner.

**No file under the cursor.** While the cursor rests on a group row the preview
keeps its box and paints `No file selected.` instead of its `line/total` position,
so the pane never looks like a file it is not showing.

**The preview is the whole file.** It is one `open` and a chunked read of every byte, with no byte
budget and no line budget, so the pane reaches every line like an IDE and its `line/total` never
carries a `+` and no `… preview truncated.` row exists. A binary file paints
`Binary file — preview not available.` instead of its bytes, and its first NUL stops the read so no
bytes of it are decoded. The one bound left is per LINE and never per file: a line past 400 columns
is clipped with its own trailing `…`, and the pane still wraps a line wider than the pane. The pane sits in its
own rounded box, with the top visible line as `line/total` on that box's top
border and a gutter numbering each line once; a line wider than the pane
wraps onto continuation rows aligned under the same text column instead of being
cut with an ellipsis, and when the body is too short for the box plus one content
row the preview paints unbordered rather than squeezing its content.

**Coloured, from your theme.** The preview paints the file's syntax through the
host's own `highlightCode` / `getLanguageFromPath`, so the colours are the active
theme's and never a foreign palette; the gutter is painted by the pane and never
by the highlighter. An unknown language, a grammar the host has not loaded, an absent
highlighter and a highlighter that throws all degrade to plain text — never
blank, never an error, never a partial line — and highlighting runs once per
preview load, never per repaint.

**The margin, and what a fragment paints in it.** Between the box's left border
and the line-number gutter sits ONE mark cell, painted on every line whether it is
marked or not, so marking a line never moves its number or its code. A line a
stored fragment covers, and every line of the range being chosen, paints `▏`
there in `customMessageLabel`; every other line leaves the cell blank. The same
role is what tells the two LIST marks apart: a `tab`-marked row keeps its `▏` in
the theme's `accent`, a file holding fragments paints that cell in
`customMessageLabel`, and the ROW it holds follows the same role — a
fragments-only file paints its marker, its name and its trailing path in
`customMessageLabel`, the way a `tab`-marked row paints its whole row in the
accent, so the two modes are told apart at a glance and a file that takes its
first fragment switches role on that same paint. A stored fragment's comment
paints as a BLOCK of its own under the fragment's last line, indented to the code
column: one rounded box whose whole border wears `customMessageLabel` — the role
the `▏` mark does, never the theme's light `border` — its body in `muted` and
ENTIRELY italic, wrapped inside the box, capped at ten rows with `…` for what
did not fit, so a full note is read whole instead of elided. The comment being typed paints that same block with a trailing `^`,
and the confirmation that asks before a stored fragment goes paints it too, in
`error` and with no caret — as does the one a fragments-only list row asks,
`deselect all 2 fragments of <path>`. The confirmation is the one block that is
never anchored to a line: it is FIXED at the top of the pane, its first body row
right under the box's top border, whatever the focus and whatever the scroll, so
it can never be scrolled out of sight, and the rows it spends come out of the code
area — the code starts below it and the position label, `maxScroll` and the last
full page count those rows. While either question is open the list footer carries
`enter deselect` and `esc cancel`, and every other key does nothing. A pane too
narrow for the corners and one body column brackets the same rows with `|` at each
end instead, in that same role. A whole-file comment has no range, so it marks no
line and paints above line 1.
No row a stored fragment covers carries a background of any kind: the `▏` mark in
`customMessageLabel` is all it adds, and its border cells, its dim gutter and its
text keep the role they already had, so a fragment is read from the mark at the
left of its rows and never from a dark band painted behind the code.
The pane leaves the row exactly as it would paint it unmarked, and its width is
unchanged, by the same platform rule that keeps the `edit` card's diff a FOREGROUND paint:
its `toolDiffRemoved`/`toolDiffAdded` being text roles. Pi's `theme.bg` answers
only for a token its own token table resolves in a BACKGROUND slot, so the pane
asks it for nothing but the focus. The focused line and the range being chosen
wear the theme's `selectedBg` band on every cell, the same band every focused row
of this repo wears, and that band is the pane's ONLY background: a comment row is
never banded, and nothing else in the pane carries a background.

**The change colours the row, not a band.** A line the focused file ADDED against
main wears the `edit` card's addition role, `toolDiffAdded`, across the WHOLE row:
the `+` cell immediately left of its number, that LINE-NUMBER cell and the line's
own code — every wrapped row the line paints — so a marked added line reads
`▏ +42 const x = 1`. Like a changed row of that card, an added line carries no syntax
colour of its own: the highlighter's paint is dropped for it and its plain source text
is what the role colours, while every other line keeps its highlight. The mark column
keeps its own role and a continuation row's blank gutter stays `dim`. No cell of the
pane carries a background for the diff, and the role costs no column, so a change can
never be read as a selected fragment and no row changes width. That reserved cell is
spent on every numbered row and blank elsewhere, which is why the code column sits one
column further right and a comment block's indent with it. It is the final state, so a
removed line is never painted, and a line outside the change keeps the dim number it
always had. The ranges come from the same comparison the badge and the footer name:
the merge base of that branch and `HEAD`, read against the working tree, so
uncommitted work counts. A file the comparison marks as all new colours every number,
a `clean` file paints none and is not read for one, and a panel with no comparison to
read paints none.

**Read-only, and one key.** The panel reads and paints: it writes nothing,
stages nothing and opens no network, and every child is a fixed argv with a
bounded timeout — `git` through this package's async runner, plus the one
`$VISUAL`/`$EDITOR` `ctrl+e` starts (a missing variable is reported in its own
sentence). `alt+p` opens it from anywhere: the key is bound directly on the host
at extension load, `GENTLE_PI_FILES_KEY` overrides it when it holds a non-empty
value, and it is bound once for the life of the process. The same seam binds
`alt+i` for [`/issues`](#issues-three-tabs-one-shortcut-one-filter), with
`GENTLE_PI_ISSUES_KEY` as its override. A host with no such
seam, or one that refuses the key, gets no shortcut and no message about it, and
`/files` keeps working as the command it is. The picker is contributed to no
shell surface of its own: this package claims no row a plugin would have to
publish, and nothing here needs an external shell API to open: the shell API that
publishes the API its shortcut is registered through is this package's own. It
mounts its own
overlay, so a host without `ctx.ui.custom` gets one line saying the picker needs
an interactive session with overlay support, and no second surface in its place.

## Card style follows your shell

The tool cards — the two worktree tools, the file cards, CodeGraph's rows and the image card —
follow the card style chosen in Gentle Shell — the
rounded `╭ ╮ ╰ ╯` frame (`neon`) or the `▎` rail over a painted band (`float`,
the default). Content, order, truncation, the collapsed three-row preview and
the elapsed time are identical in both; only the chrome differs.

- **A collapsed result keeps three info rows in both content levels.** A
  `worktree_create` result draws the created checkout's path, the branch with
  `(created)`/`(adopted)`, and the odd; a `worktree_list` result draws its worktree
  rows first — the main checkout's branch row included — and the `project:`/`path:`
  metadata after them, and still expands to every row. The Gentle Shell
  `minimal` level does not withhold those rows: they are the information the card
  exists to show. A failure still says why, and `ctrl+o` still shows everything.

- **Live.** Gentle Shell keeps the resolved style in a process-wide slot and
  refreshes it at startup, on every `session_start` and right after its
  Customize save. The cards read it at each render, so a change reaches the next
  card with no restart and no file watcher.
- **Clicking expands that card.** A left click anywhere on a worktree card —
  `/warp`'s confirmation card and both tool cards alike — expands **that card
  only**, and the next click on it collapses it again. A click on one card never
  moves another one, and no click ever touches the session's expansion flag.
  `ctrl+o` remains the global toggle: it sets the flag on every card, so it still
  expands or collapses them all at once, and it wins over an earlier click. The
  card claims only its own drawn cells: the right button, the wheel, OSC 8 links
  and every cell outside the card stay the host's. A press inside the card belongs
  to that click (it is what makes the click reach the card at all), so start a
  drag-selection on a row outside the card.
- **Fallback.** With no shell running, the style comes from
  `<home>/card-style.json` — `{ "schema": "gentle-pi.card-style/v1", "style":
  "neon" | "float" }` — and `<home>` resolves `GENTLE_PI_CONFIG_HOME` →
  `GENTLE_SHELL_CONFIG_HOME` → `~/.pi/gentle-ai`. A missing, unreadable,
  malformed, wrong-schema or unknown-style document reads as `float`; nothing
  throws and nothing is guessed. While no host runs the document is read on every
  render, so an edit is visible on the next card — no watcher, and no cached copy
  between renders. This is also the document the `Card style` switch of
  [`/odd-settings`](#odd-settings-this-packages-own-settings-panel) writes while no host runs, so a
  pick and a hand edit reach the same place; with a live host that switch mirrors it read-only and
  the write is refused.
- **The tone is a theme role, never a colour.** A card paints the state's own
  theme role everywhere: the frame — the neon `╭ ╮ ╰ ╯` rule and the `float` `▎`
  rail alike — carries `warning` for the two worktree tools, running or settled, and
  for `/warp`'s confirmation, `error` when a call fails, and the plain `border` for
  an informational card. The CodeGraph card is the one exception: it paints its whole
  box in its own `mdCode` role, and a running call still wears `warning` and a failed
  one `error`. The heading label carries the same role, except on the
  informational card, whose label is the theme's `accent` on its plain border. A
  tool result's body is the theme's own `text` — and so is every row of `/warp`'s
  confirmation card — so a card's content never borrows the chrome's tone. The
  float band paints the tone's background role
  (`toolSuccessBg`, `toolPendingBg` for a running call, `toolErrorBg` for a
  failure). No hex value and no escape sequence is written by this package.
- **The card content level decides how much a collapsed card shows.** Gentle Shell
  publishes the level (`default` or `minimal`) and the cards that honor it read it on
  each paint, so a switch applies to the next paint. At `default` a collapsed card
  shows its heading and at most three body rows; at `minimal` it is the heading
  alone, closed by the rule that carries the elapsed time. A failure still says why at
  either level, and `ctrl+o` expands any card to everything. A host without Gentle
  Shell reads as `default`. This holds for `/warp`, the CodeGraph card, the image card and the
  file cards. The two worktree tool cards are the exception (S2): their three info
  rows are their point, so a collapsed `worktree_create`/`worktree_list` result
  keeps them at both levels.
- **A row is clipped while it is still plain, and painted after.** Text is
  wrapped, clipped to the card's inner width (with the `…` mark) and padded first;
  the role wraps that result and nothing this package painted is measured again.
  The painted strings the cards do measure are the host's own dim key hint and, on
  a file card, the document rows Pi's Markdown renderer painted (see
  [the file cards](#the-file-cards)) — both only with the host's ANSI-aware width. So the row is the same whatever measures
  it: the `/warp` card's own fallback, which counts escape characters as columns,
  clips the same text as the host's ANSI-aware helpers instead of cutting into a
  sequence and losing characters — and follows the host's own truncation rule, so
  a row one column wide shows `…` rather than its first character.
- **The elapsed time is measured, never a clock read at paint time.** Both tool
  cards and `/warp`'s confirmation carry their real duration on the closing rule,
  bottom-right, in the same form (`61ms`, `1.2s`). For `/warp` that span runs from
  the moment the request was accepted — the moment it was queued, for a handoff
  that waited — to the last instant this session's code runs before the host
  returns from `switchSession`: the host applies the new session, awaits the
  callback that hands over the card, and only then returns, so the final hand-off
  and the return itself are not in the number (the label ends at the hand-off, not
  at the switch's return). A queued warp still counts its wait, and nothing is
  re-measured when the card is drawn. A card with no measured
  span shows no time at all: the queued announcement, a warp that sent no card
  (already there, refused, cancelled, an empty session) and a card replayed from
  a session written before this measurement. Never a stand-in `0ms`, never a
  placeholder clock.
- **Never a broken card.** A terminal narrower than ten columns, or a theme that
  cannot paint the background role, draws the `neon` outline instead of a
  half-drawn float card.

## The cards the `activity` design paints

The cards are a **design**, not a renderer and not a preference of this package.
`lib/bash/bash-design.ts` registers one design (`odd-worktree.bash-activity`, label
`activity`) through the shell API's `registerToolDesign`. The shell API owns Pi's one
tool-renderer resolver, builds the host's own card (whatever `Card style` and
`Card content` are chosen), reads its line in `/gentle:customize` → `Cards`
(`default` | `activity`; the shell API stores `default` as `native`) on every render pass, and hands the design the rows the host
drew. On a shell API that can put several tools on one line (`0.6.0` and later) that is ONE
`Card tool` row covering `bash`, the three read-only shell tools `grep`, `find`, `ls`, `read`, `write` and
`edit`, the four background-job tools (`bash_background`, `monitor`, `job_stop` and `job_list`), the
`codegraph` tool with the six native ones this package registers (`explore_code`,
`symbol_search`, `callers_of`, `impact_of`, `changed_tests` and `run_tests`) — and the one image tool `image_generate`, which have cards of their own and are declared here so those cards can be
asked about them; on an older shell API the same design is registered for `bash` alone, the row is
`Card bash` and the rest are drawn by the host (or, for a read, a write or an edit on a skill or an ODD
artifact, by the file card). `write` and `edit` are on that line through a SCOPE rather than a bare
claim (shell API `0.9.0` and later): the line claims those two tools' calls only when
`args.path` is a skill or an ODD artifact, which is the file card's own rule (`fileCardIdentity`,
`lib/cards/skill-odd-card.ts`), so the design being asked about a write or an edit is the file card's
question and never a row of this design's own. A shell API older than `0.9.0` takes the same line
without the scope and without `edit`, exactly as it did before, because a scoped registration there
is refused WHOLE and would cost the `activity` design altogether; a release string that cannot be
read is read as that older shape for the same reason. `0.6.0` itself is compared by that same semver
order, so a `0.6.0-rc.1` shell API falls back to the single `tool: "bash"` design — where an earlier
release of this package still accepted the grouped shape, a deliberate narrowing because a
prerelease is BELOW its own release. Which shape is sent is decided from the
shell API's own `VERSION` before anything is registered, because a grouped registration on an
older one is refused outright, so the shape is decided before anything is registered. A release string that cannot be read
is not guessed: the shell API is asked once, with a throwaway design nobody selects and a line
no plugin would use, which is registered and immediately disposed, so the capability is the
shell API's own answer instead of a version number. A shell API without `registerToolDesign` gets
no design at all. So the choice is the shell API's, survives a restart there, repaints cards already
on screen as well as new ones, and does not depend on extension load order. With no
shell API, or one older than `registerToolDesign`, nothing is registered.

What the design changes is one thing on the card's heading row: bash's `$` mark becomes
the family the classifier (`lib/bash/bash-activity.ts`) names for the command —
`⌕ exploring`, `✓ checking`, `⚠ destructive`, and so on — and a read-only shell tool's own
`<glyph> <tool>` (`⌕ grep`, `⌖ find`, `☷ ls`) becomes `⌕ exploring`, because those three
only read and run no command at all. Nothing else is renamed: the arguments after the mark stay where the
host put them. The columns the longer mark adds are taken from the row's own fill, so the
row keeps its width. Every other row comes back byte for byte, results are never touched,
and the heading keeps the host's own paint. A `read` is one of those other rows whatever it
reads: the line declares it only so that the file card can be asked about it, and this design
paints nothing for it — a read of a skill or an ODD artifact is the file card's call, that
card draws its own heading, and a read of anything else keeps the host's own call row (the file
card may still draw that read's output pane while `Card file` is `color`), whichever resolver runs
first.
The identity rule is the file card's own (`lib/cards/skill-odd-card.ts`), so the two surfaces
cannot disagree about which paths those are, and so is the list of tools that card claims
(`read`, `edit`, `write`): a `grep` or an `ls` that names a skill's path is no file card's
row, so this design keeps heading and framing it as it always did.

The rule is the classifier's: never guess. A shell API that hands the design the call's
render context (`ctx.render`: the arguments, `isPartial`, `isError`, `durationMs`) lets it
classify the REAL command, so a heading the host truncated, folded or wrapped is still
named; for a read-only shell tool that render context is only the proof that the heading is not
the whole evidence, since the word never depends on what it reads. That context is the
shell API's, and it is handed on BOTH registration shapes — the grouped `Card tool` line and
the historical per-tool one — with the call's own `args` by reference, exactly as Pi passes
them (`ToolRenderContext.args`); `ctx.render.args.command` is therefore the bash contract.
A reproduction that nests that object one level deeper (`{ args: { args: { command } } }`)
looks exactly like a shell API that stopped handing it: the command is unreadable, so a cut
heading falls back to `$ bash` and the frame and duration are left unpainted. Without it the drawn
heading is the only evidence and a call is named only when the heading provably shows the
WHOLE text: no `…` abbreviation, no `… +N lines` fold, no continuation row, and nothing
after it but the host's fill and hint. Either way, a bash command the classifier cannot
name keeps the generic heading, now drawn `$ bash` (in the host's `bashMode` role) instead
of a bare `$`, so a card never claims an activity it cannot prove; a read-only heading
that cannot be proved stays exactly as the host drew it, because those three have no
generic word of their own. A tool the line does not cover (every MCP tool) is
returned untouched, and so are `read`, `write`, `edit` and `image_generate`, which the line declares
for the file card's and the image card's own questions and this design draws nothing for.

**What the classifier reads, and in what order.** One call can name several families; the card
wears the most consequential one: `destructive`, then `codegraph`, `publishing`, `versioning`,
`checking`, `formatting`, `implementing`, and `exploring` as the base. A deletion wins even beside
a segment nothing can name (`rm -rf dist && ./scripts/unknown.sh` is `destructive`); below it, a
segment nothing can name keeps the whole call generic, except that a call which runs CodeGraph
stays `codegraph` whatever else it carries. Beyond the program tables, the reading is
of text it can follow:

- A heredoc with a quoted delimiter (`<<'EOF'`, `<<"EOF"`, `<<\EOF`) hands its body to the program as
  data: a backtick, an `->` or a `--help` inside a commit message or a PR body is that text. An unquoted
  delimiter still expands `$(…)` and backticks, so a body that uses them keeps the segment that
  carries it generic. What follows the header on its own line (`| head x`) is read as commands; only the
  body is data, and a second heredoc on the same line is one segment this reader does not follow. A `#`
  comment runs to its line's end and is never a command.
- A redirect (`>`, `>>`) into a file, or `tee file`, from a read or from plain text (`cat`, `echo`,
  `printf`, `git show`, `gh pr view`, `curl`) is `implementing`: the call creates a file. A mutation beside
  a redirect (`git push > out`) stays generic. `sed -i` and `perl -pi` are `implementing` too.
- An inline script (`python3 -c`, `python3 - <<'PY'`, `node -e`, `node -p`) is named by what its own text
  proves: a deleting call (`os.remove`, `shutil.rmtree`, `fs.rmSync`, `.unlink(`) is `destructive`; a write,
  `mkdir`, rename or copy is `implementing`; a script that imports only read-only standard modules and writes
  nothing is `exploring`. A shell-out (`subprocess`, `child_process`), `eval`, the network, another module
  or file, an alias that hides `os`/`shutil`, or an `import()`/`require()` of anything but a listed builtin
  or a JSON file leaves it generic. A word inside a string or a comment is not a call. A script file (`node build.mjs`, `python3 run.py`)
  is never read.
- `bash -c '…'` and `ssh host '…'` are named by the command line they carry; `bash script.sh` is not.
- `timeout N cmd` is `cmd`; `curl` reads a URL (`exploring`), keeps it in a file with `-o`/`-O`/`-D`
  (`implementing`) and stays generic when it sends a body, a form, an upload, a config file or a method other than GET or HEAD.
- Syntax and config validators (`node --check`, `bash -n`, `biome check`, `shellcheck`, `herdr config
  check`, `niri validate`) are `checking`; version probes, host-state probes (`ss`, `ip addr`, `niri msg
  outputs`, `dconf dump`) and a plain `<tool> [subcommand] --help` are `exploring`.

Colour is a theme role, never a palette (`ctx.theme`): the label wears its family's role
(`exploring` `mdLink`, `checking` `mdHeading`, `formatting`/`implementing` `syntaxFunction`,
`publishing` `success`, `versioning` `warning`, `destructive` `error`, generic `bashMode`),
and the whole frame (`lib/bash/bash-frame.ts`) is repainted in ONE role so no row shows two
colours side by side. The call's state speaks first: a running call wears `warning` on the
frame, a failed one `error`, an idle one the family's role; the label keeps its family
colour in every state. A finished call's duration (`120ms`, `1.2s`, in `dim`) is written
into the closing rule right-aligned against the corner (neon `╰──── 120ms ╯`; float: the
bar row's end), only when it fits, never while running and never without a duration. A
theme that cannot paint, or no render context, leaves those rows exactly as the host
drew them. **Nothing is selected for the user.** The shell API has no default design (an absent value
reads `native`), and this package does not fill that gap: on a first run `Card tool` reads `default`
(the host's own cards) and this module writes NOTHING to the shell API's tool-design document. The one
write it can make is the carry-over below, which only ever moves a choice the user already made on an
older line key. A choice already stored (`default` included) is never overwritten and a later switch to
`native` is never undone.

The row's own name is the shell API's: it is `Card ` + the line's key, a line carrying no label
of its own, so `Card tools` became `Card tool` when this package renamed its line, and the shell API
has no rename or alias path. That rename is carried over by this package and never left to the
shell API's registration-time migration: that migration runs only while the line has no value of its
own, and what it then copies is the legacy per-tool `bash` value, so a user who chose `default` would be
handed `activity` back. Before it registers, this
package reads the same `bridge-tool-designs` document and, only when `selections.$lines` holds
`tools` and no `tags`, writes `tags` with the value it found and drops `tools`; the shell API then
finds the key taken and does nothing. A store that is absent, unreadable, of another shape, or a
`createStore` that throws, is no carry-over at all: nothing is written, nothing is thrown, and the
line still registers.

The room the longer label needs comes from the host's fill first and, when a long heading has
none left, from the tail of the text after the mark, which then ends in `…` (or keeps the
host's own `…`); the heading is a preview and the expanded call shows the whole command.
Less than eight columns of that text would be left, and the row is left as the host drew
it. A drawing is a pure function of the host's rows, which tool's card it is, what each
theme role paints and the call's arguments and state, so repeated frames of a retained card
are answered from a bounded memo (512 entries) instead of being classified and repainted
again: Pi repaints every retained card on every frame. The `/gentle:customize` preview is
one row, like the other `Cards` rows.

The roles come from the theme, so the colours are the theme's. In `TokyoNight`, for example,
`mdLink` and `syntaxFunction` are the same blue and `success` and `bashMode` are two close cyans,
so `exploring`, `formatting` and `implementing` read alike there; a theme that separates those roles
separates the cards.

The CodeGraph card is separate: with the `codegraph` CLI installed and the `Card tool` line on
`activity`, it still claims `codegraph …` bash rows through its own resolver (invariant 19).

## The file cards

A `read`, `edit` or `write` call whose `path` names one of two things is drawn as
that file rather than as a bare tool row: a **customized skill** — anything below a
`skills` folder, its `SKILL.md`, its references and its scripts alike — or an **ODD
artifact**, anything below an `odd` folder. The convention is the FOLDER and nothing
else: the file's own name decides no identity, which is why
`skills/x/references/commands.md` is that skill's and `docs/SKILL.md` is an ordinary
file. The identity is the path's components (`lib/cards/skill-odd-card.ts`): both separators
are read, so a Windows path classifies like a POSIX one, and `lib/skillset/notes.md`
and `docs/oddity.md` are ordinary files because the folder name is a component, never
a substring. A path naming both kinds is decided by the marker closest to the file, so
a reference below `skills/` is a skill even when an `odd` folder sits above it, while a
file whose closest marker is `odd` is an ODD artifact.

The claim is exactly three tools — `read`, `edit` and `write` — read from that same
module (`FILE_CARD_TOOLS`), so editing a skill's reference heads as that skill too,
while a `grep` or an `ls` that names one of those paths is still the activity design's
row.

| The path names | Mark | Label | The role the mark and label wear |
| --- | --- | --- | --- |
| anything below a `skills` folder | `▤` | `skill` | the theme's `mdHeading` |
| anything below an `odd` folder | `📑` | `odd` | the theme's `mdHeading` |

**The heading** is that mark and label, then the tool, the path, and then what the call changed:
for a read, the line range it asked for (`:10-39` for `offset: 10, limit: 30`, `:7` for an
`offset` alone); for a `write`, the lines it wrote — `📑 odd · write files-open-latency.md
(90 lines)`, `(1 line)` when it is one — counted through the pane's own reader (`contentLines`,
tabs expanded and trailing blank lines dropped), so the heading and the preview can never disagree,
and a call carrying no string `content` states no count; for an `edit`, the lines it added and
removed — `📑 odd · edit codegraph-status.md (+3 · -1)` — summed over its replacements, so a reader
sees how much moved without expanding anything, and a pure deletion reads `(+0 · -2)`. Every element
wears the role the reference design gives it (gentle-shell PR #3061): the glyph AND the label in
`card.titleRole` (`mdHeading` for both identities) with the label additionally bold, the `·`
separator in `muted`, the tool name in `dim`, the path in `accent`, the read's range in `warning`,
and BOTH line counts — the write's `(90 lines)` and the edit's `(+3 · -1)` — in `muted`, never
`warning` — and the card's whole closed box in the identity's role. The `Card file` design's own
count on its `✎ write` and `✎ edit` heading wears the same `muted`, so the two cards state the same
fact in the same colour. Only a read states a range
because only a read asks for one: a write knows how many lines it wrote, never where they land,
and an edit states its changed lines instead of a range. A range, a count, or a change, stated in a
shape the card cannot read names nothing rather than half of itself.

**Collapsed and expanded.** Collapsed, an ODD call names the file itself (`📑 odd ·
read cards-skill-odd.md`) because its folder is long and the file's own name is
what a reader looks for, while a skill names the path from its own folder down
(`▤ skill · read merge-pr/references/commands.md`) because the folders above
`skills` say nothing a reader of the workspace does not know. Expanding the call
draws the whole path in either case, so a deep path is never lost behind an
ellipsis. A call still running wears the warning tone and closes its
own frame; the result that follows closes it in the info tone (or the error tone)
and carries the elapsed time bottom-right, in the form the other cards use
(`61ms`, `1.2s`). The host's expand key hint is offered on a settled call, and the
host's `expanded` flag (`ctrl+o`) decides what is drawn.

**What the body is.** Collapsed it is the first three rows of the document, as
drawn — a document previews from its top, unlike a command's output, whose summary
is written last — and expanded it is the whole document. A call that failed says
why at either level and wears the `error` role. Markdown is the shape a document is
written in, not a property of where it lives: a `read` of any `.md` file, a
`write` to one, and an `edit` of one, are drawn by Pi's OWN renderer (`Markdown` from
`@earendil-works/pi-tui`, `lib/files/file-card-markdown.ts`) with a theme table that
gives every Markdown element a theme role — `heading`→`mdHeading`,
`listBullet`→`mdListBullet`, `code`→`mdCode`, `codeBlock`→`mdCodeBlock`,
`codeBlockBorder`→`mdCodeBlockBorder`, `quote`→`mdQuote`, `quoteBorder`→`mdQuoteBorder`,
`link`→`mdLink`, `linkUrl`→`mdLinkUrl`, `hr`→`mdHr`, and bold/italic/underline/
strikethrough from the theme's own handlers. Those rows arrive already painted: the
card PLACES them, measuring them with the host's ANSI-aware width and never
painting a body role over them, while the frame, the background and the padding
stay the card's. A write draws the content its call carries, which the result does
not echo. An edit draws the fragment it leaves behind — its `edits[].newText` in the
call's own order, joined with one newline, or the legacy top-level `newText` when the
call states no array — so the card shows what the edit produced and never the change
it made: no hunk header, no line-number gutter, no `+`/`-` marker, and no line the
edit removed. A non-Markdown body — a `write` under `skills/` or `odd/`, like a read outside both —
previews as the `Card file` pane: the `N │ code` gutter, the code in the language's syntax roles
through the same highlighter `/files` uses, and a long line cut with `…`, numbered from 1 for a
write (a read numbers from the line it asked for). Without a highlighter the same pane is drawn in
the theme's `text` role; a Markdown document still wins for a `.md` path, and a failed call draws no
pane. A host with no TUI package, a renderer that throws and a document that
draws no row all fall back to the wrapped plain source, unstyled — for an edit, that
same fragment, never the diff. A failed call
keeps its error rows, a non-Markdown body is the pane above (or, for an edit, the diff), and an
edit that leaves no non-whitespace text at all (a pure deletion) is no document either: it keeps the
rows it has, the diff the host carries (`details.diff`) — its own text when it carries
none — and expanding it shows the whole diff.

**The switch is the shell API's.** The card owns no switch of its own. It is
painted while the shell API's `Card tool` line answers that this package's activity
design (`odd-worktree.bash-activity`) draws the tool being painted, and only then. The
one look it takes — the rounded `neon` box or the `float` rail — is the shell's `Card style`
choice, or this package's own switch when no host owns it
([`/odd-settings`](#odd-settings-this-packages-own-settings-panel)).

- **The question** is `api.resolveToolDesignSelection(tool, args)` on the shell API's
  published object (shell API 0.7.0; the call's own `args` travel with it from
  `0.9.0`), reached exactly like the design's registration — the `odd-worktree/shell-api/v1`
  slot, behind its schema and major version gate — never an import. The `args` are the CALL's,
  taken from the render context this card already holds, and they are what lets a scoped claim
  answer per call: a question asked without them cannot see a scope at all, and the row would be
  painted twice.
- **The answer** decides: `{ kind: "design", design }` with
  `design.id === "odd-worktree.bash-activity"` paints the card; `native`, `missing`,
  `not-covered` and every other design give the row back to the host, box and hint
  included.
- **It is asked per painted tool, on every frame, and never cached**: the answer is
  read inside the card's build, which the host calls on every frame, so a mid-session
  switch repaints a card already on screen.
- **It is optional.** A shell API older than 0.7.0 (or none at all) has no reader, and
  then the card paints exactly as it did before the switch was joined: an
  unavailable gate never hides a row. An answer this build cannot read keeps the
  card too, and nothing here throws.
- **Style and content level are the shell's.** The cards are on the same substrate
  as the others, so `float`'s painted band (the default) and `neon`'s rounded
  frame draw the same content. The content level applies too: at `default` a
  collapsed result shows at most three body rows, at `minimal` it draws no body at
  all — its closing rule, with the elapsed time, is the one row — while the call
  above it keeps its heading; `ctrl+o` expands it to everything, and a failure
  still says why at either level. Both slots are read at paint time, so a change
  reaches a card already on screen.

**The host's box is reproduced, because the hook decides per tool name.** The host
resolves a tool's renderers by NAME (`registerToolRenderer`) and never shows them
a call's arguments, so the shell a resolver declares is fixed for every call of
that tool. Declaring `self` — which this card does for the rows it draws — takes
the host's own box off all of them, so a forwarded row is drawn exactly as the
host would have drawn it: inside the host's box — `Box(outputPad, 1, bgFn)`,
`outputPad` columns of padding each side, one painted blank row above the call and
one below the result, in `toolPendingBg` while the call streams, `toolErrorBg`
once its result failed and `toolSuccessBg` otherwise — for a row of a renderer
whose own shell is the default (`read`, `write`), and untouched, with no box, no
padding and no background, for one that frames itself (Pi's `edit`). A `write` or an
`edit` whose path names neither identity is that same forwarded row, and so is the CALL half of
EVERY `read`, whichever line answers: the card supplies only that read's output pane. So an
ordinary file call looks exactly as it did before the card existed, and a read's body is drawn as
[a read outside skills and ODD](#a-read-outside-skills-and-odd) while `Card file` answers `color`
(further down), or forwarded with its call row otherwise.

## The jobs card

`bash_background`, `monitor`, `job_stop` and `job_list` are registered by Gentle Shell with no renderer of their own, so
Pi draws a plain box and the conversation's card style never reaches them. This package draws them on the card
substrate (`lib/cards/shell-card.ts`) through the host's `registerToolRenderer` hook, in whichever style the shell has chosen.

| Part | What it draws |
| --- | --- |
| Call | the tool's mark and word (`⧗ bash background`, `⧗ bash monitor`, `■ stop`, `≡ jobs`) and what names the call: a job's label, else the first line of its command; a stop its job id; a listing "this session". Expanded, the whole command, every line |
| Result | the job's own answer: the first rows collapsed, everything expanded, closing the frame with the call's duration |

- **The switch** is the shell API's `Card tool` line, read through its published reader `resolveToolDesignSelection`. The line
  declares these four tools (`lib/bash/bash-design.ts`), and only the answer `design` carrying `odd-worktree.bash-activity`
  paints. `native`, `not-covered`, `missing`, another plugin's design, no shell API, a shell API older than the reader, a reader
  that throws and an answer nothing can read all leave Pi's own box exactly as it was.
- **When it is read.** On every paint, inside the component the host already mounted. Pi resolves a tool's renderers once
  (`interactive-mode.js` hands the resolved definition to `ToolExecutionComponent` at construction) and never asks again, so a
  gate read at resolver time could only reach the next card: the line is asked in the card's own `render(width)`, which is what
  makes flipping `Card tool` repaint the job cards already on screen, exactly as it does for `bash`.
- **Off, it draws exactly the host's own row.** These four tools have no renderer of their own, so `lib/files/file-card.ts` reproduces
  what Pi draws for one: the host's box — `Box(outputPad, 1, bgFn)` in `toolPendingBg` while the call streams, `toolErrorBg`
  once it failed, `toolSuccessBg` otherwise — around the host's own fallback, `formatToolCallWithArgs` for the call and the
  result's text in `toolOutput` (ten rows collapsed, with the host's expand hint) for the result. Nothing of this card's is
  drawn: no mark, no frame, no tone. The box closes ONCE: the call carries its closing blank only while no result follows it,
  and the result half carries it afterwards — a result the host builds marks the frame before the pass that paints it, so a
  result still streaming is not boxed twice. The result's text is read with the host's own reader,
  `sanitizeBinaryOutput(stripAnsi(text))` with carriage returns removed, so U+FFF9–U+FFFB and the binary controls go and DEL
  stays, exactly as Pi reads it. The host still adds its one separator blank row above a self-framed tool, as it does for the
  file card's forwarded rows.
- **Content level.** Under `minimal` a collapsed card is the call alone; a failed result still says why.
- **One family, two voices.** `bash_background` and `monitor` wear the same mark and the same role
  (`⧗`, `bashMode`), because they are the same tool with two timeouts; their words say which TOOL ran —
  `bash background` or `bash monitor`. The report card Gentle Shell draws afterwards keeps its own
  heading (`Background job`, `Monitor`), so a call is never mistaken for its report.
- **Nothing else is claimed.** Any other tool is returned exactly as the chain resolved it. The tools are never
  registered, executed or shadowed here: the arguments are only read, and every model-written string is drawn without
  terminal sequences.

## The image card

`image_generate` ships with no renderer of its own, so Pi draws a plain box and the conversation's card style
never reaches it. This package draws it on the card substrate (`lib/cards/shell-card.ts`) through the host's
`registerToolRenderer` hook: `lib/image-generation/card-resolver.ts` claims the one tool and
`lib/image-generation/card.ts` draws its two slots, shaped like the jobs card and sharing its drawing helpers
(`lib/files/file-card.ts`, and `lib/codegraph/codegraph-card-preview.ts`'s `cardText` for plain text), so the cards read as one family in whichever style the shell has chosen.

| Part | What it draws |
| --- | --- |
| Call | the tool's mark and name (`▣ image_generate`) and, once the answer exists, the model it sent (`▣ image_generate · codex:gpt-6-astra`), over the prompt the call asked for; expanded, the whole prompt |
| Result | the `saved:` path with the image size (`saved: <absolute path> · 1536000 bytes`), everything else the answer printed once expanded, closing the frame with the call's duration |

- **The switch** is the shell API's `Card tool` line, read through its published reader `resolveToolDesignSelection`. The line
  declares `image_generate` (`lib/bash/bash-design.ts`), and only the answer `design` carrying `odd-worktree.bash-activity`
  paints. `native`, `not-covered`, `missing`, another plugin's design, no shell API, a shell API older than the reader, a reader
  that throws and an answer nothing can read all leave Pi's own box exactly as it was.
- **When it is read.** On every paint, inside the component the host already mounted. Pi resolves a tool's renderers once
  (`interactive-mode.js` hands the resolved definition to `ToolExecutionComponent` at construction) and never asks again, so a
  gate read at resolver time could only reach the next card: the line is asked in the card's own `render(width)`, which is what
  makes flipping `Card tool` repaint an image card already on screen.
- **The model is known only from the answer.** `/image-generation` chooses the model, never the call, so the heading states the
  tool alone until an answer exists and takes the model from the answer's own summary line
  (`image_generate · <model> · image/<fmt> · N bytes`, then `saved: <path>`). The result half hands it to the call
  half through the one `context.state` cell the host shares between the two slots — the cell `markCardResult` writes — and the
  host builds the result component before it renders the pass, so the heading above carries the model on the same frame the
  answer first appears.
- **Off, it draws exactly the host's own row.** `image_generate` has no renderer of its own, so `lib/files/file-card.ts` reproduces
  what Pi draws for one: the host's box — `Box(outputPad, 1, bgFn)` in `toolPendingBg` while the call streams, `toolErrorBg`
  once it failed, `toolSuccessBg` otherwise — around the host's own fallback, `formatToolCallWithArgs` for the call and the
  result's text read with `sanitizeBinaryOutput(stripAnsi(text))`. Nothing of this card's is drawn: no mark, no frame, no tone.
  The box closes ONCE: the call carries its closing blank only while no result follows it, and the result half carries it
  afterwards. An answer whose first line is not that summary, or that states no `saved:` line — a refusal, a cut answer, a
  failed call — hands BOTH halves back to those rows.
- **Content level.** Under `minimal` a collapsed card is the call alone; expanding is the reader's own ask, so the prompt and
  the saved row come back at either level.
- **Nothing else is claimed.** Any other tool is returned exactly as the chain resolved it. The tool is never registered,
  executed or shadowed here: the arguments and the answer are only read, no settings document is opened, and every
  model-written string is drawn without terminal sequences.

## The message cards

Three custom messages carry no renderer anywhere: `gentle-pi.exploration-budget` and
`gentle-pi.verifier-settle-reminder`, which Gentle Shell sends, and `odd-worktree.skill-trigger`, which this
package sends. Pi draws all three in its default box — the custom type as the title — and the shell's
card-style pass is positional, so none ever reaches `float` or `neon`. This package paints them through
the shell API's message-design surface (`lib/cards/message-card.ts`), its one registration point
for a custom message's rows — the same kind of design as the `activity` and `color` tool designs, for a
message instead of a tool.

| Alert | What it draws |
| --- | --- |
| `gentle-pi.exploration-budget` | `⌕ Exploration budget` in the `info` tone, with the numbers the message states — `1,234 tracked lookups · 56,789 text bytes` — as the heading's detail |
| `gentle-pi.verifier-settle-reminder` | `⚑ Verifier reminder` in the `info` tone, with the risk item the message states — `Risk: item 3` — as the detail. A reminder is not an alert: nothing failed and nothing is running, so it wears the same accent as the budget card rather than the amber a `warning` tone owns its whole box with |
| `odd-worktree.skill-trigger` | `✦ Skill trigger` in the `info` tone, with no detail at all: the reminder states no number of its own, and the skills it names are in the body |

The three registrations are ungrouped (`customType` each) and all FOLLOW the switch this package already
owns: `follows: { line: tags, id: odd-worktree.bash-activity }` — the `tags` line `lib/bash/bash-design.ts`
registers its tool design on, and the design id that line answers with (the value a user reads as
`activity`). There is therefore **no second switch**: `activity` on `Card tool` paints all three, and
nothing new appears in `/gentle:customize` → `Cards`, because a following design contributes no value of its
own and a line made only of following designs has no row. A message that states none of those numbers is
headed by its name alone — no invented detail, no empty separator.

- **The body is never clipped.** These messages are instructions the agent must read, so **every** row of the
  message is drawn at any card content level: no three-row preview, no `minimal` withholding, no expand
  hint — nothing is hidden, so a hint would lie. That is the exact opposite of the jobs card's result body,
  and it is this card's decision: the shell API clips nothing, re-wraps nothing and reads no content level. A
  body wider than the card is wrapped by the substrate, never cut.
- **The shell API's own decorations are dropped.** For a type with no host renderer the shell API hands a design
  the message's plain body — its `[customType]` label, a blank row and its text — and the design owns the
  frame. The label row and the blank row after it are the shell API's plain-body decoration, not the message, so
  they are removed: the card's heading already names the alert, and the body starts at the message's first
  row. Everything the message states is kept, blank rows between paragraphs included.
- **Style and measurement are the host's.** The card composes its heading, body and closing rule on the
  substrate (`lib/cards/shell-card.ts`) and hands them to `floatRows`, which reads the shell's `float`/`neon`
  choice once per paint (`lib/cards/card-style.ts`) and measures with the injected helpers. `ctx.cardStyle` is not
  read for the palette: it is the shell API's own Card style selection, not the host's chrome. A mid-session
  flip repaints a message already on screen, because the design is asked again on every pass.
- **The whole closed box wears one role.** All three cards are informational, and each names `accent` for the
  frame AND the name, so `floatRows` is given that role and paints every frame cell in it — the top rule,
  each body row's two sides and the closing rule, in `neon` and in `float` alike. Handing the role to the
  heading alone would leave the sides and the closing rule the theme's plain `border`, a frame that changes
  colour halfway down the card. A tone that owns its box (`warning`, `error`) still speaks first, exactly as
  on every other card.
- **The switch is `Card tool` → `activity`, resolved live.** The shell API answers the follow on every pass,
  reading the tool document and never writing it, so flipping `Card tool` repaints a message already on
  screen and turns it off again — no re-registration, no session reload, no seed and no message store to
  keep in step. While the line answers anything else — `native`, another plugin's design, a value naming a
  design that is gone, or a line that does not exist — the shell API hands the message back byte-identical to
  what Pi drew, and this card is never asked.
- **It needs shell API `0.12.1`, and an older shell API gets nothing.** `follows` arrived at
  `0.12.0`, but there a value left in the message document could VETO a follow — the one switch promised
  here turning back into a silent second one — so `0.12.1` (which answers the follow before opening that
  document) is the first release that keeps the promise, and it is the floor. Below it the field is either
  absent and IGNORED while the registration is still accepted (`0.11.x`, which would silently mint the very
  `Message <type>` switch this card must not have) or present and lettable-to-be-vetoed (`0.12.0`). The
  published release string is the ONLY answer accepted, and only a **clean numeric** one: `0.12.1`,
  `0.12.2`, `1.0.0`. Everything else registers **nothing** — `0.12.0` and anything below the cutoff, any
  prerelease or build suffix anywhere (`0.12.1-rc.1`, `0.12.2+build.7`), trailing text (`0.12.2garbage`), a
  four-part string (`1.0.0.0`) and an absent or unreadable value. Refusing the suffixed and malformed forms
  is this package's fail-closed policy, not a SemVer ranking: an unreadable release loses the card rather
  than risk registering where the follow is not honoured. There is deliberately **no capability probe**: a probe cannot tell a shell API that
  refuses it for an unrelated reason (`0.11.0` refuses a competing type claim long before it ever looks at
  `follows`) from one that validates the field, and an accepted-then-withdrawn probe can leave the shell API's
  row provider installed. The trade is the safe side of it — an unreadable release keeps Pi's own box, never
  a parallel switch.
- **Fail-open, and what an inactive claim still costs.** No shell API, a shell API without the message-design
  member, a release below `0.12.1` and a registration the shell API refuses are all "register nothing": Pi's
  own output stays byte-identical. Once registered, a pass where `Card tool` answers something else costs a
  registry walk and **at most one tool-document read per alert** when the followed line exists — the message
  document is never opened for a follow — and paints nothing. A
  message or a context the design cannot measure through (no helpers, no positive width) throws instead of
  answering rows Pi would have to refuse, and the shell API's documented fallback draws Pi's own box; a width
  too narrow for one body row (below 6 columns) hands the shell API's own rows straight back instead of
  painting a heading over nothing. The rows the design is handed are never mutated, and every row it
  answers is a string.
- **Tests.** `tests/cards/message-card.test.ts` drives the public surface — the registration on a fake shell API, the
  follow it carries, the two designs and the rows `apply` answers for a width — and asserts the exact heading
  bytes of both advisory cards, the whole body at `minimal`, the style flip repainting, the live `Card tool`
  flip on and off, the `0.12.0` gate and the tone roles.

## The `Card message` switch

`Cards` carries one line for the message card: **`Card message`**, with the values `default` and
**`chat`**. It is a shell API tool-design line like `Card file` (`lib/cards/card-message.ts`,
`registerToolDesign`): the shell API owns the row, its preview and the stored choice, and repaints on
a change. A user prompt is no tool, so the one design names one coverage-only tool nobody calls
(`odd-worktree.message-card`) — the way `read` and `write` are declared on `Card tool` for coverage
alone — and `apply` paints nothing: the prompt card draws itself. `default` is the host's own
transcript; `chat` draws YOUR prompt as a card, and nothing else. **The assistant's answer is never
drawn as a card**: a frame around output puts its gutter and its rails into the copied text of a
fenced code block, so `AssistantMessageComponent` is not patched, and Pi's own rows stay byte for
byte.

It gates the [user prompt card](#the-user-prompt-card) and the
[`## User identity` block](#the--user-identity-block-in-the-system-prompt). **The assistant's
answer is never a card**: a frame around output puts its gutter and its rails in the way of copying
a command, so this package does not patch `AssistantMessageComponent` at all. `Card tool`, the
file cards, the jobs card, the image card, the CodeGraph card and the advisory message cards are untouched by it.

- **Read live, never cached.** The cards ask `cardMessageOn()` inside their own paint, on every
  frame: one `api.resolveToolDesignSelection` call with the coverage tool, `true` only for a `design`
  answer naming this package's `chat`. A flip therefore reaches the transcript already on screen
  without a notice or a `/reload`.
- **Nothing selects itself.** On a first run the line reads `default` (the shell API's `native`) and
  this module writes nothing: the cards are off until you pick `chat`. The line used to be a plain
  Off/On row kept in this package's own `card-message` document (`{ schema: 1, on: <boolean> }`); that
  document is now neither read nor written, and a choice already on the line, `default` included, is
  never touched.
- **The gate fails CLOSED.** No published shell API, one without the reader, a reader that throws,
  `native`, `missing`, `not-covered` and another plugin's design all hand the host's own rows back
  rather than a frame nobody asked for. The line registers nothing on a shell API without
  `registerToolDesign` and the reader.
- **A preview on every row, because the shell API requires one.** `preview` is a required field of
  every plugin row, every tool design and every message design: a design registered without one is
  REFUSED with a message naming it, and a row without one is dropped from the menu while its
  siblings stay, both recorded in the shell API's rejection record. Nothing is drawn from a
  placeholder, and the shell's own rows (`Card style`, `Card content`, and each line's `default`)
  carry one too. This package's design carries a `preview` and a `description`, and so do its rows on
  the `Tools` and `Alert` pages.

## The user prompt card

`lib/cards/user-prompt-card.ts` draws the message you sent as a card in the transcript — `✿ Jona · 14:32`,
the name you stored with `/identity` (`You` while none is stored) and the whole frame in the accent
role and the clock in `muted` beside it (the message's own
`timestamp` when Pi restored it from a session entry, else the clock captured at the prompt's first
paint, else nothing: no clock is invented), the body your own text
rendered by Pi's Markdown with the user-message background dropped. The ` ❯ ` mark an extension
markdown transformer prepends to a user message (pi-pretty) is dropped: the card's Markdown clone
wraps the host's composed `transform` and consumes exactly ONE leading ` ❯ ` from its answer, so the
body re-wraps at the frame's full inner width instead of hanging below a mark nothing indents, a
person who typed `❯` at the start of their own prompt keeps their own character (their run arrives
after the decoration), and a prompt no transformer decorated is drawn byte for byte as before.
It obeys the shell's
card style on every paint, so `float` draws its rail and `neon` its closed frame, and a
style switch repaints the prompts already on screen.

Pi publishes no extension seam for a `role: "user"` transcript entry —
`UserMessageComponent` is constructed inside interactive mode, and `registerMessageRenderer`
is for custom types only — so this is one of the two host classes the package patches: its
`render(width)` is wrapped once per process through `lib/shared/host-render-shim.ts` and this card's
own `Symbol.for` slot, the live logic replaced rather than double-wrapped on a second evaluation or
`/reload`, re-installed on `session_start`, and restored to the original function BY REFERENCE on
`session_shutdown`.

The class comes from the LIVE conversation, not from an import. The CLI that runs is the bundle
(`dist/bundle/cli.js`), which carries its own copy of every component; the package's declared entry
(`dist/index.js`) exports a DIFFERENT class object (measured on Pi 1.9.0:
`bundle.UserMessageComponent !== entry.UserMessageComponent`), so a class read from the declared
entry is a class the running conversation never instantiates — patching it left the selected `chat`
design invisible. The shell API already captures the one `tui` Pi hands out, and
`tui.children[0].children[2]` is the chat container (`interactive-mode.js:479-485`); every prompt the
conversation adds there is built by the running bundle's constructor. `extensions/cards.ts` hooks
that container's `addChild`, scans the prompts a restored transcript already has, and hands each
new class to this card, which imports nothing from Pi. The `tui` arrives after the entries'
`session_start`, so the hook is retried (100 ms, 50 attempts, `unref`, stopped by shutdown) exactly
like the rail; a prompt typed before the hook lands is picked up by the scan when it binds, and the
first install asks for one repaint so it is drawn as a card.

A test that injects a loader keeps an SDK-shaped route (`setUserPromptCardHostLoader`) for the cases
that measure a resolve landing after shutdown; the production answer is the live class.

- **When it draws.** Only while the `Card message` line says `chat`
  ([above](#the-card-message-switch)), asked INSIDE the patched `render` on every paint and never
  cached — that is what repaints a prompt already on screen when the line changes. The shell API's
  `Card tool` line no longer decides it: that line keeps the file cards, the jobs card, the image
  card, the CodeGraph card and the advisory message cards.
- **The heading is the name you stored.** `/identity <name>` keeps it in the shell API's own store and
  the card reads that document on every paint, never cached, so a name set or cleared while the
  transcript is on screen heads the prompts already on it too; after a write or a clear that
  changed the name the command asks the shell API for ONE `requestRepaint` — the same call the install
  makes — and an unchanged or refused value writes nothing and repaints nothing. The name is
  normalized once, when it is stored: trimmed, internal whitespace runs collapsed to one space,
  C0/C1 controls dropped, no markdown heading run (`## `), one to 40 code points after that, and a
  value that does not normalize is
  refused with `identity: a name needs 1-40 printable characters and no markdown heading`, said as
  an error, with nothing
  written. With no usable name — nothing stored, or a document that is missing, malformed or of
  another schema — the heading is `You`.
- **A restored session repaints.** The transcript a session restores is built before the deferred
  host import resolves, so the install asks the shell API for ONE repaint when it succeeds — the
  shell API's optional `requestRepaint`, one differential frame — and the prompts already on screen
  come back as cards instead of waiting for unrelated input. A refused install, a closed session
  and a shell API without that member request nothing. The `session_start`/`session_shutdown` pair
  that drives all of it is registered once per FACTORY CALL, not once per load: Pi caches the
  factory and calls it again on `/resume`, `/new` and `/fork` with a new `pi` object, so a boundary
  left on the replaced session's object would never run again and a resumed transcript would keep
  Pi's own prompt rows for the whole session.
- **Switch it off and Pi owns the prompt again.** `Card message` on `default`, an absent or throwing shell
  API, a width below six columns, or a Markdown shape that is not Pi's all hand the host's own rows
  back BYTE FOR BYTE (the very array the host handed over). Unlike the file cards — whose
  pre-switch answer paints — this card fails CLOSED, because a prompt is the host's own text and a
  guess would restyle a message nobody asked to restyle.
- **The prompt zone stays.** Pi PREFIXES the first row with the OSC 133 zone-start sequence and
  PREFIXES the last row with the zone-end and final markers, in that order; the card carries the
  same three markers the same way — once each, never appended (Pi's own screen filters strip
  OSC 133 prefixes only, so a suffix would survive where Pi's own would not) — and the native
  path stays byte-identical, so click-to-jump and shell integration keep working.
- **Cost.** An active card paint pays three live reads and nothing else: the gate (`Card message`,
  one reader call on the shell API's published object, which is what
  makes the flip instant), the stored name (`lib/shared/user-identity.ts`, one synchronous `get` through
  the same published store, made only once the gate has answered On and the width and the body can
  draw, so a native frame pays none of it) and the shell's style (`lib/cards/card-style.ts`, the
  published slot, or `<home>/card-style.json` when no live slot is published — so a style picked by
  hand repaints too).
  Everything about the
  drawing itself is memoized per component on the width the frame really draws at, the
  resolved paint, the name and the rendered Markdown rows: a steady frame spends those reads and a
  few comparisons, recomposes nothing, and no error on this side ever reaches the host.
- **Tests.** `tests/cards/user-prompt-card.test.ts` drives the public seam — the `Card message` gate and
  its live flip on one mounted instance, the byte-for-byte native answers, the accent cells in
  `float` and `neon`, the zone markers, the wrap-once and uninstall-by-reference claims.

## The Card file line

A second design, `lib/shared/diff-design.ts`, registers on the line `file` through the same
`registerToolDesign` API, so `/gentle:customize` → `Cards` grows the row `Card file` over
`write` and `edit` with the host's own card as `default` (stored `native`) and this package's
`color` beside it. Nothing selects itself: on a first run the line reads `default` (stored
`native`) and this module writes nothing, and a later `default` is never undone either. The ONE write
it can make is a carry-over: a choice the line saved under its previous key, `diff`, becomes the
`file` choice — the id `odd-worktree.diff` mapped to `odd-worktree.file`, any other stored value
(`native` included) left as it stands — and the old key is never deleted, so nobody's cards turn off
on the rename.
The choice is read on every paint, so a mid-session switch repaints cards already on screen.

What `color` draws is the same highlighter `/files` previews with, and never a palette:
`agent.highlightCode(code, language)` answers one string per line with the ACTIVE theme's own
syntax roles already applied, and `agent.getLanguageFromPath(path)` names the language. The
seam is resolved once at registration and handed to the design, so the design itself imports
no host package and writes no colour of its own. The highlighter has TWO sources, in order:
the LIVE conversation's own function (taken from the first prompt's
`markdownTheme.highlightCode`, which is the running bundle's own `highlightCode` — measured on Pi
1.9.0: `instance.markdownTheme.highlightCode === bundle.highlightCode`, and the instance's
constructor IS the bundle class), and then the host's declared entry
(`lib/extension-support/files-seams.ts` walks up from `process.argv[1]` — the launcher Pi runs
from, inside its own package — to the `package.json` that names
`@earendil-works/pi-coding-agent` and imports the entry it declares, because a plugin's install
carries no Pi packages for the bare specifier to resolve against). The live one is asked on every
call, so a theme change on that module reaches the next frame with no re-warm; the declared
entry is the fallback for the frames before the first prompt exists, and the plain specifier when
no launcher names the package. On a real install both copies read Pi's process-wide theme slot
(`Symbol.for("@earendil-works/pi-coding-agent:theme")`), so the bytes match — the identity of the
live function is what removes the second copy from the paint. With neither source the pane is
drawn in the theme's `text` role.

* A `write` is drawn as an IDE pane: the call's own `content`, behind a line-number gutter, in
the theme's syntax roles, painted INSIDE the host's own frame. The shell API hands the call half
and the result half separately, so the call half — the frame's top rule, which is where the
host states `ctrl+o to expand` — comes back byte for byte, and the pane replaces the body rows
on the result half, reusing the host's own frame bytes and its inner width. Rows are measured
and clipped as PLAIN text and painted afterwards (invariant 17), so a painted row is never cut.
The host's folded budget and its `… +N lines` fold row are kept, and `ctx.render.expanded`
shows all of it. A host whose rows carry no frame gets the whole pane on the call half, with
the host's own hint row kept after the fold row — and never a hint the host did not draw. An
error result, and a body the host draws empty, stay the host's rows.
* A `read` of a path that is NOT a skill and NOT an ODD artifact is drawn by the FILE CARD, never
by this design: the design does not claim `read` at all (`Card tool` holds that tool), it
supplies that read's SELECTION. See [the plain read](#a-read-outside-skills-and-odd) below.
* An `edit` is drawn from the diff the host already carries, like `git diff` in the theme's own
roles: a row the call DELETED wears the theme's `toolDiffRemoved` — the warning tone — and a row it
ADDED its `toolDiffAdded` as the ONE foreground paint of that whole row: the `+`/`-` marker, the line
number, the `│` divider and the code are one run of that role, so a change reads as the line's own
text colour. No cell of a changed row carries a background, no fill sits behind its glyphs and no span
is padded out to the row's width: the row keeps the host's own padding and still ends in the host's
chrome. Neither changed row carries a syntax colour of its own, and a context row is `muted`/`text`
with the code in the syntax roles of the language `args.path` names. Those two are FOREGROUND roles,
which is what painting the text needs and what a band could not use: `theme.bg` answers an escape only
for a token the host resolves in its BACKGROUND slot and throws `Unknown theme color` on every other
one, so a background band had to borrow `toolErrorBg`/`toolSuccessBg` while this design painted one.
An `edit` row states its line behind the same `N │ code` gutter the `write` pane draws, with the
rule in the same `dim` role on a context row (a changed row's divider is part of its one role); a
hunk header and a skip marker state no line, so they
keep the role they have. The divider is measured as PLAIN text, and the two columns it costs come out
of the row's own padding — a row with none loses the tail of its code to an ellipsis (measured as
plain text too, invariant 17) — so the row keeps the width the host gave it and the frame is never
pushed out. The row text and every cell of the host's frame are the host's; a row that is not a diff
row — a heading, a blank line, a fold notice — is left exactly as drawn, and repainting a row that
already wears this drawing answers it identically, divider and colour included.

A long diff line is ONE row, like a long `write` line: the host wraps it onto rows that state no
number, so the design puts the line back together, drops those rows and ends the numbered one in
`…`, which keeps the divider, the gutter indent and the frame on every row. A line that fits is
never marked.

The heading states what the call changed, the way the `write` heading states its lines: after
the path, in the `muted` role, `(+3 · -1)` — the lines the call added and the lines it removed,
counted from the call's own `edits` (a line that is the same before and after is neither). A count
of zero is not written, so a pure addition is `(+3)`, and a call that changes no line writes
nothing. The columns come out of the rule that follows the path, so the heading keeps its width; a
heading with no room for it, and a failed call, stay the host's.

A call whose `args.path` is a skill or an ODD artifact comes back byte-identical, on both
halves and for both tools: those rows belong to the file card, and the `Card tool` line claims
exactly those calls through its scope, so the specific claim wins and the two designs can never
paint the same call. Choosing `default` keeps the host's own card for both tools and leaves
every other surface exactly as it was.

### A read outside skills and ODD

The BODY of a `read` whose path names neither a skill nor an ODD artifact is drawn by the FILE CARD
(`lib/files/file-card.ts`) while `Card file` answers `color`, in the same layout as the other two: the
`N │ code` gutter with the rule in `dim`, the code in the theme's syntax roles, and a long line cut
with `…`. It is built from the rows the tool READ, with the very builders the `write` pane uses
(`contentLines`, `codeRow`, `highlightLines`, `languageOf` in `lib/shared/diff-design.ts`), so the three
tools cannot drift apart. Its CALL is not the card's: Pi draws it exactly as before.

* **Who draws it.** `Card file` — this line — supplies the SELECTION for that read's output pane;
the design claims no `read` at all. The card asks the shell API's own reader on every paint and
draws the pane only while the answer names this package's design (`odd-worktree.file`): `default`,
another design, a value naming a design that is gone, no shell API, a shell API older than the
reader, a foreign object on the slot and a reader that throws all leave Pi's own body exactly as it
was. The selection reaches the BODY only, which is what keeps one read drawn ONCE: `Card tool`'s
design answers a read unchanged, this line never paints one, and the call half is always Pi's own.
* **The call row is the host's own.** `≡ read src/app.js:10-13`, with Pi's own box and its
`ctrl+o to expand` hint, byte for byte. The card invents no `✿ read` heading and states no range of
its own for a call outside skills and ODD; the line range still appears on an identity read's
heading, and on the pane's first numbered row for this one.
* **Placed inside the host's own frame, exactly as a `write` is.** A renderer's declared render shape
— `renderShell`, the same signal that decides whether Pi wraps it in a box — is what says whether
the chain drew a frame; a row's own text never is. Gentle Shell's quiet tool card declares
`renderShell: 'self'` and frames itself (the call is its top rule, the result its sides plus closing
rule), so this card draws only the BODY — the pane — and hands it to the one placement both pane
cards use (`inHostFrame`, `lib/shared/diff-design.ts`): the host's leading band row and its closing rule
come back byte for byte, and every pane row reuses the host's own frame cells, so the host's tone
paint, its background reset and its elapsed time stay exactly where it put them and no frame, band or
rule of ours is painted beside or over its card. One card is painted in one colour. A
`renderShell: 'default'` renderer frames nothing inside itself (Pi draws its box AROUND it), so its
padded body rows are literal output — a body row starting with `▎` is text, not chrome — and the card
draws its own frame exactly as before. When the chain frames itself but this card places no pane — a
width too narrow for the gutter, an empty read, a failure, the collapsed `minimal` level — the
chain's own rows are kept byte for byte, so the card never grows a second frame or a second tone. The
card owns only the rows it DRAWS: at the collapsed `minimal` level it withholds its OWN pane and
nothing else, so whatever body the chain drew comes back as it came — a chain that supplies no body
row answers the same bytes it always did, and one that supplies a body row keeps it. A width too
narrow for the chain's frame to hold the pane therefore falls back to the chain's own body, never to
this card's frame.
* **The body** is source code, numbered from `offset` (the first line the call asked for — the same
reading the heading states as `:10-13` for `offset: 10, limit: 4`), or from line 1 when the call
asked for no offset. Collapsed it is the first THREE rows — the card's own read budget, not the write
pane's ten — and `ctrl+o` draws the whole file; `minimal` withholds this card's own body exactly as
it does for every other read, while the rows the chain itself drew are forwarded untouched. The
columns are measured and clipped as plain text and painted afterwards (invariant 17), so an ellipsis
never cuts through an escape.
* **The language is the path's, never a document.** `agent.getLanguageFromPath(path)` decides and
`agent.highlightCode(code, language)` paints; that is the same `/files` seam, handed to the card at
registration. A `.md` file outside `skills/` and `odd/` is therefore just a language like any
other — no Markdown renderer is opened for it, and no Markdown element is drawn. With no seam, or
one that throws, or a paint that does not hand back the very text it was given, the same pane is
drawn in the theme's `text` role: plain, never absent. A width too narrow to hold the gutter
falls back to the card's wrapped plain body instead of a broken layout — or, inside a chain frame
that is already drawn, to that frame's own rows, byte for byte.

The line needs shell API `0.9.0`, the release that introduced the per-`(line, tool)`
claim: on an older shell API, or one whose release string cannot be read, NOTHING is registered
and `Card file` never appears, because a registration that release would refuse costs the
whole design. Releases are compared by semver order at both of this package's cutoffs, so a
release whose own numbers equal `0.9.0` but carry a prerelease or a build suffix
(`0.9.0-rc.1`, `0.9.0+build.7`) is BELOW it and registers nothing either, while `0.9.1-rc.1`
and `0.10.0+local.2` are newer and register. An absent `registerToolDesign` or a refused
registration is no design and never a throw; a shell API that cannot store the choice still gets
the row — `Card file` IS registered and nothing is selected, so the line opens on the host's own card
(`default`) until a choice is made.

## The module switches

`/gentle:customize` gains a `Tools` page when `gentle-pi` is installed, with four Off/On lines.
All four are Off by default, and everything not named here (the issues surfaces, `/odd`, `/files`,
`/identity`, `/image-generation`, `/video-generation`, the image tool, the two video tools, every card,
the skill-read guard) is transversal and has
no switch.

The page sits right after the host's `Sections` page and before `Keymaps`: the provider asks for that
position with `categoryPlacement: { after: "Sections" }`, because the shell API derives its page list from
the order of the rows while it builds the menu. A shell API older than `0.16.1` ignores the field, and the
page opens at the end instead — everything else works the same.

| Switch | Default | Off leaves out |
| --- | --- | --- |
| `Codegraph+` | **Off** (needs the `codegraph` CLI on `PATH`) | the `## Code exploration` prompt text for every role and the whole CodeGraph session wiring (the six native tools, index, daemon, the MCP-entry removal, edit sync), and the native names it had added to the agents' `tools.json` are taken back out. The CodeGraph CARD is not here: it is a design, so it follows `Card tool` → `activity` |
| `Worktrees+` | **Off** | the `## ODD worktrees` prompt text, the tools `worktree_create` and `worktree_list`, `/warp` with its card, queue and bookkeeping, the bash and write guards and the active-session guard a removal runs |
| `Skills+` | **Off** | the skill-read guard — a `bash` reader pointed at a skill file is refused — the whole-read rule that drops `offset` and `limit` from a `read` of a skill's or an ODD's Markdown, and the [skill-trigger reminders](#skill-triggers) |
| `Comments+` | **Off** | the [`## Code comments` block](#the--code-comments-block-in-the-system-prompt): the two rules that keep a comment to a fact the code cannot say itself. It reaches the primary session and a `gentle-ai-worker` child, and nothing else |

The choice is one document in the shell API's own store (`odd-worktree` → `modules`), read once when the
extension registers. A change is saved at once and says so in one line — `Codegraph+ Off · run /reload
and start a new session to apply` — because a reload alone is not enough: the session in progress already
carries the prompt text and the registered guards. Choosing the value a line already has changes nothing
and says nothing. A missing, malformed or unreadable document reads both Off, and a value counts as On only
when it is exactly `true`.

**`Codegraph+` needs the CLI.** Choosing On while no `codegraph` file is on `PATH` (a local walk, never a
child process, asked at that moment) saves nothing and says one line instead —
`Codegraph+ needs the codegraph CLI on PATH · install it first`. Choosing On with the CLI there saves the
value, says the restart line, and wires what the next `/reload` needs: this package's `codegraph` entry is taken out
of `<agent dir>/mcp.json`, so the native tools replace it, and the CodeGraph agents get their native names in
`<config home>/tools.json` ([the agents' `tools.json`](#the-agents-toolsjson)). Choosing Off takes those names out of
`tools.json` and leaves the user's MCP configuration alone. `Worktrees+` needs nothing and wires nothing.

## `/odd-settings`: this package's own settings panel

`/odd-settings` is the package's OWN settings command: one in-TUI panel over every page this
package registers, so those pages are reachable with or without a host.

**What it draws.** The rows the package's own providers contribute, one page per category, plus the
`Card style` switch at the end of the `Cards` page — the `Tools` module switches (`Codegraph+`, `Worktrees+`,
`Skills+`, `Comments+`), the `Alert` peak rows (`Deepseek peak`, `Claude peak`) and the `Cards`
lines this package supplies (`Card tool`, `Card file`, `Card message`). With a host (`gentle-pi`
present) the same rows keep going to its `/gentle:customize` as well; without one this panel is the
only place they appear. Nothing is drawn twice there: the `Card style` switch has no host
provider on purpose, because a provider would put a second line for a choice the host already owns
in its own Customize. A page is built when the command opens, so a page an entry registers on
`session_start` is in the very next open, and a provider that throws loses only its own rows.

**The keys.**

| Key | Effect |
| --- | --- |
| `tab` / `shift+tab` | next / previous page |
| `↑` / `↓` | previous / next row |
| `←` / `→` | previous / next value of the focused line |
| `enter` | runs that row's own action, exactly once |
| `esc`, `ctrl+c` | closes the panel |

A TOGGLE line is the consecutive run of values that share one setting: `●` marks the value in
force, `›` the cursor, and a line opens on that value. A BUTTON line is one row that applies on
`enter`. A landed action needs no announcement, because the next frame reads the row's own state;
a refusal is that row's own sentence under the list, and the focused row's preview, when it has
one, sits on the line under it. Nothing here writes a store or a document directly: every write is
the row's own, so the panel can never invent a preference. It needs an overlay — a session without
one gets `odd-settings: the settings panel needs an interactive session with overlay support`, and
an unexpected failure opening it is one line in the chat, never a throw into the command dispatch.

**The `Card style` switch.** Two modes, decided on every build:

- **With a host**, it is a read-only row naming the style the host applies, and its note and its
action say the value is `changed in the host's Customize`. The host rereads `<home>/card-style.json`
only at its startup or after its own Customize save, so a write from here would not take effect and
would drift from the style the cards show.
- **With no host**, every value is offered and editable, and a pick writes the host's own strict
document — `<home>/card-style.json`, `{ "schema": "gentle-pi.card-style/v1", "style": "neon" |
"float" }` and nothing else — atomically, as a temporary file renamed over the document, so a
concurrent read sees the old preference or the new one and a host started later reads the same file
it wrote itself.

`float` stays the DEFAULT everywhere: an absent host, an absent document and every malformed
document read as `float`, and the switch writes nothing until a person picks. A write that cannot
land is reported with its reason and changes no document: `host` (a live host owns the choice),
`invalid` (the value is not a card style) and `io` (no `<home>` resolves, or the file could not be
written).

## Skill triggers

This package's own skill uses one: `skills/image-generation/hooks/triggers.json` declares twenty `prompt` phrases, English and Spanish, and no tool rule — a person who runs those scripts or opens the design file has already read the skill, so a `bash` or `write` guard would only refuse work that is already informed.

A skill can declare the tool calls that should remind the model to read it. The declaration is DATA next to the
skill's own `SKILL.md`, inside a `hooks` folder, and it is the only file read:

```text
<skill baseDir>/hooks/triggers.json
{
  "bash": [
    "git diff --stat",
    { "match": ["gh pr create"], "when": "before" }
  ],
  "write": [{ "match": ["**/auth/**"], "when": "before" }, "**/config/*.json"],
  "edit": ["login.*"],
  "read": [{ "match": ["**/vendored/**"], "when": "before" }],
  "prompt": ["partilo en prs", "armá la cadena"]
}
```

The five keys are the tools a rule can ride, and there are no others: `bash` matches the whole command text,
`read`/`write`/`edit` match the PATH the call names, and `prompt` matches a PHRASE of the user's prompt. A `bash`
entry is a literal substring of the command, and a `prompt` entry is a literal phrase whose two edges must fall on a
word boundary — `pr` is never read inside `chained-pr`, while `chained pr` is, so a fragment that names nothing but an
abbreviation cannot fire on the name of a skill. Fragment and text are compared **case- and accent-insensitively** on
both sides, with every run of whitespace collapsed to one space — `armá la cadena` finds `arma    la cadena` and the
reverse — because an accent a person skipped or a second space must never cost them the reminder. Neither is a regular
expression, because an author-supplied pattern runs
synchronously inside an awaited handler where one catastrophic backtrack stalls the run and no length cap bounds the
time. A path entry is a GLOB this package compiles: `**` spans any depth, `*` and `?` stay inside one segment, and
everything else is literal — so `**/auth/**` is that folder wherever it is, and `login.*` is a file called that with
any extension, at any depth. A path entry matches the absolute path and EVERY SUFFIX of it that starts at a
path-segment boundary, so `docs/*.md` is that folder in this checkout or in any other — a worktree, a sibling
repository — whatever the session's own cwd is, once a relative input has been resolved against it, and the file
name is simply the last of those suffixes. The match
falls on a segment boundary and never inside a segment: `docs/*.md` does not match `mydocs/a.md`. The pattern's
own slashes set the depth, so `docs/*.md` is one level and `docs/**/*.md` is one or more levels below it, while
`**` alone may consume nothing. A pattern is therefore not confined to a checkout's root either: `src/*.ts` also
fits a vendored copy's `src/a.ts`, and an author who means that root alone anchors the pattern with a leading `/`.
The path relative to the session is tried too, so a pattern naming a LITERAL `..` segment still fits.

Every tool entry declares WHEN it acts. `after` — the default, and what a bare string means — rides the result and
sends the reminder. `before` rides the call's preflight and REFUSES it once, with the reminder as the reason, so the
skill is read before the command or the write: "read it before you create the PR" cannot be true of a message
delivered afterwards. One entry per moment, so a skill that needs both declares two — and it still reminds only
once per session, so the first moment that matches is the one that speaks.

Each entry is either a non-empty string or an object with `match` and an optional `when` of `before` or `after`.
An unknown key — at the top level or inside an entry — a value that is not a list, or a fragment that is not a
non-empty string rejects the WHOLE file, so a typo never half-loads. A missing, unreadable, unparseable or invalid
manifest is silent: the skill simply has no triggers. Nothing under a skill directory is executed — a skill may
arrive from an npm or git package, so the manifest is parsed and never run. A manifest is read only when it is a
regular file of at most 16 KiB: a directory, a FIFO or an oversized document named `triggers.json` contributes
nothing, because this read is synchronous inside an awaited handler and a blocking reminder is what the feature must
never be. The decision is made on ONE open descriptor — a non-blocking open, `fstat` on that descriptor, and a read
that stops one byte past the cap — so the file cannot be swapped for a FIFO or grown past the limit between a check
and the read.

The reminder is user-facing text, not a tool, and it says one thing: read the skill and follow it. For one skill it
is ``Read and follow the skill `<name>`: `<path>` ``; for several, ``Read and follow the skills `<name>`, `<name>`:
`<path>`, `<path>` ``. It is English, it names the exact `SKILL.md` path, and it carries no condition to weigh,
because it only fires for a skill this session never read. Skills matched by the SAME moment are ONE reminder
naming all of them — one instruction, never one message each. It reaches the model by the seam the moment needs. A
`before` match rides the refusal itself, since a `tool_call` preflight is the one seam the host lets refuse: the
reason is exactly that sentence. An `after` match sends ONE
`pi.sendMessage({ customType: "odd-worktree.skill-trigger", content, display: true }, { deliverAs: "steer" })`
with it, drawn in the transcript as a `✦ Skill trigger` card in whichever style the shell has chosen
([the message cards](#the-message-cards)). A `prompt` match is judged ONLY in `before_agent_start`, once the run's skill list is known —
which is what lets the first prompt of a session count, since `input` fires before a turn exists, and what keeps a
later prompt on the same seam — and it rides as that handler's own `message` for the run it starts. An `input` never
consumes a prompt match, because a steered message from there can land after the model's first step.

Each skill is `pending`, `read` or `notified` for a session, and only `pending` is matched. The reminder fires AT
MOST ONCE per skill per session, and the skill is silenced when the session read its `SKILL.md` through the `read`
tool or invoked it as `/skill:<name>`. A matched skill leaves the index at once, so the matchers never visit it
again, and a session with nothing pending matches nothing. Each manifest is read at most once per session, not
once per run. The skill list is the host's own `event.systemPromptOptions.skills` from `before_agent_start` — what
Pi actually loaded, never a registry file — and a skill whose frontmatter sets `disable-model-invocation: true`
contributes no reminder.

The read signal is a path comparison, and it is lexical: a `read` whose resolved path is exactly the skill's
`SKILL.md`, so the same file reached through a symlink settles nothing. Invariant 22 is what makes this exact on
the other side: a `bash` reader pointed at a skill file is refused and redirected to `read`.

All of it follows `Skills+` ([the module switches](#the-module-switches)): with the switch Off — its default — no
manifest is read, no handler is registered and no message is sent. It is also the PRIMARY session's alone: a
delegated child (`GENTLE_PI_AGENTS_CHILD=1`) reads no manifest, refuses no call and receives no reminder, because
the orchestrator that launched it is what tells it to read a skill — by naming the document, the task and the specs.
That is the same split the two worktree guards make, and for the same reason: a child is handed its work, never left
to discover the rule. The state machine lives only in the session
(`lib/skills/skill-triggers.ts`, a pure module over the parsed data), so a `/reload` or a new session starts with every
skill pending again.
## The OpenCode Go usage source and the peak rows above the editor

`gentle-pi:usage-source/v1` is how Gentle Shell's usage reader learns a provider it does not ship
itself. This package registers `opencode-go` on that event, so `/gentle:usage` (behind `alt+u`), the
status-bar usage segment and the panel's own `r` refresh treat it exactly like a built-in provider: the
shell owns the refresh schedule and nothing here polls. The panel prints `plan` between the provider
name and its `updated …` note, so the schedule rides there whether the window is peak or off-peak, and
the window rows keep their plain `go 5h` / `go week` / `go month` names.

The peak rows above the editor are a different surface, and they belong to this package. One registry —
`lib/shared/peak-providers.ts` — declares the windows, in display order:

| Provider | Window | What peak changes |
| --- | --- | --- |
| `deepseek` | `01:00–04:00` and `06:00–10:00` UTC, Monday to Friday | the price: OpenCode Go bills the DeepSeek family at **2×**, so the row says `2× deepseek` |
| `claude` | `05:00–11:00` **Pacific**, Monday to Friday | no published price and no published multiplier: the 5-hour subscription window drains faster (measured ~1.4×, and Anthropic lifted the reduction for Claude Code on Pro/Max/Ultra on 2026-05-06), so the row says `claude`, with no number to claim |

Claude's window is defined in Pacific time on purpose: it is `12:00–18:00` UTC under PDT and
`13:00–19:00` UTC under PST, and the engine converts each local wall instant per the zone, so the
schedule follows the clock changes by itself. Both windows are half-open and both skip weekends.
**The two windows never overlap today**, which is why a coincidence is not something you will see yet:
the design is what makes a third provider — or a future window — cost nothing here.

**One row per provider in peak**, in the registry's order, so two coinciding windows read as two lines
instead of one truncated sentence:

```text
peak · 2× deepseek · until 04:00
```

A row depends on exactly two things: that provider's switch, and its window. It does **not** depend on
the model this session uses, on the provider being the session's, or on a usage key being present — an
alert is about a billing or quota window, not about what you are running. A single timer targets the
earliest boundary among the ENABLED providers — a window that is closing or one that is about to open —
and re-arms here at that instant, so a row appears and disappears with its window instead of on the next
turn. Off-peak has no row at all rather than an off-peak one.

### The `Alert` page

`/gentle:customize` gains an `Alert` page with one Off/On line per provider — `Deepseek peak`, then
`Claude peak` — and **every one of them is Off on a first run**. The page opens between `Notifications`
and `Layout`: the provider asks for that position with
`categoryPlacement: { after: "Notifications" }`, because the shell API derives its page list from the order
of the rows while it builds the menu. A shell API older than `0.16.1` ignores the field and the page opens
at the end instead — everything else works the same.

`Off` withholds that provider's row and nothing else: the usage panel, the status-bar segment, the
`plan` line and the other providers are untouched. Each value is read on every sync — including the
switch's own action — so a change applies to the session in progress with no `/reload` and no new
session. They live in the shell API's own store (`odd-worktree` → `alerts` →
`{ peaks: { <provider>: boolean } }`), and a missing, malformed or unreadable document reads Off.

Both values of a setting carry one short clause — what the switch does — because that is the slot the
host prints after the setting's name (`Claude peak — Alerts only while the peak window runs`), and the
clause is the same on `Off` and `On`. What the value *means* is the row's read-only sample, under it: the
row this switch lets the shell draw, in the provider's own published window (`peak · claude · weekdays
05:00–11:00 America/Los_Angeles`), or `no peak row above the editor` for `Off`. Plain text, one line, no
widget color: a sample is never an application, and a setting with a sample never falls back to the
host's `No read-only sample for this choice`.

## The Claude usage source

The same event carries this package's Anthropic source, under **two provider ids**: `anthropic` and
`claude-bridge`, the two names one Claude subscription lists itself under. The source is emitted at load
and again at every `session_start`, exactly like the OpenCode Go one, and the panel draws a section for
an id whenever the session or the active profile's routes target it. Without the `claude-bridge` source
that section would show only the shell's raw header snapshot, with no tier and no peak schedule. No other
id is served. The account still answers **once per refresh wave**: the host
hands the same instant to every source it refreshes, and the first read of that account within the wave
claims it, so a second read in the same wave shows the host's own note instead of a copy of the numbers.
The claim is a hash of the token, kept in memory as a single entry and never logged, and the next wave is
free again — so the provider the session actually runs keeps its numbers on every refresh. Everything this
package prints says `claude`: the pending note reads `claude · press r to fetch`, and the rows read
`claude 5h` / `claude 7d`. The heading above them is the provider id the shell itself listed, which is the
host's text, not this package's.

The token is resolved in one fixed order, first usable candidate wins:

1. `claudeAiOauth.accessToken` in the Claude Code credentials file (`~/.claude/.credentials.json`).
2. The key pi holds for the provider that is running.

A **Console key is never sent**: `sk-ant-api…` cannot call this route, so it is treated as no token at all
rather than as a request that fails later. A value is trimmed before either check and the trimmed string is
what travels in the header, so surrounding whitespace can neither hide a Console prefix nor ride along in
the `Authorization` line. A file whose explicit, non-empty `scopes` array lacks `user:profile` describes a
`setup-token`, which this route refuses, so that token is not used either — and a file with no `scopes`
array at all is read as an older one and stays usable. The credentials file is **read, never refreshed and
never written** — its refresh token is single-use and rotates, so rewriting it would break the human's own
`claude` login. An `expiresAt` already in the past (13-digit milliseconds in current builds, 10-digit
seconds in older ones) means that token is not used; when nothing else can serve, the attempt reports
`expired-token` and the panel keeps its last good numbers. A rejected credential is never tried twice: when
the host's own key for the provider is that same string, nothing is sent at all. The tier is read from the
same block's `subscriptionType`, and **only** when the file's token was the one that answered.

One `GET https://api.anthropic.com/api/oauth/usage`, with `Authorization: Bearer …`,
`anthropic-beta: oauth-2025-04-20`, `User-Agent: claude-code/2.0.55` and `Accept: application/json`. The
beta flag is what opens the OAuth route and the User-Agent is not cosmetic: without it the route
rate-limits aggressively. Redirects are refused rather than followed, so the bearer cannot be replayed to
another origin, and the attempt has the same 10-second window as the other sources.

The two universal buckets map to `claude 5h` and `claude 7d` (18000 s and 604800 s) — the labels and the
limit name mirror the shell's own header parser, so a header-driven snapshot and a fetched one draw the
same rows. The nullable per-model buckets (`seven_day_opus`, `seven_day_sonnet`, `seven_day_oauth_apps`)
are ignored: they are absent for most accounts and reading them would reject every snapshot. Either
universal bucket missing or malformed rejects the whole snapshot, and a window at 100 % marks the limit
reached. A bucket whose `resets_at` is `null` is not malformed: the route answers that for a window with
nothing used yet (a `5h` at 0 % while no five-hour window is running), so the row is drawn at its
percentage with no reset text. Any other non-string `resets_at`, and a bucket that omits the key, still
rejects the snapshot.

The `plan` slot is the tier when the file offered one, then Claude's peak schedule — `max · peak 2hr`,
`max · off-peak 1d 17hr`, or `peak 2hr` / `off-peak 1d 17hr` when no tier was offered. The schedule is the
`claude` entry of `lib/shared/peak-providers.ts`, so no hours and no multiplier are copied here; the tier is
printed only when `subscriptionType` reads as a plain plan word, never guessed at.

Failures resolve to no snapshot and report a fixed reason code only — `missing-key`, `timeout`, `network`,
`redirect`, `http-<status>`, `http-unknown`, `invalid-json`, `unexpected-shape`, `expired-token`,
`unusable-token`, `duplicate-account` — never a token, a header value or a response body. `http-<status>` is
printed only for a real HTTP code (an integer from 100 to 599); an adapter that answers anything else is
reported as `http-unknown`, so no unchecked value can reach a reason. Readiness is `ready` when a snapshot
came back, `missing-key` only when there was no token to send, and `unknown` for every other failure, so a
transient error never clears the peak line of a provider that is logged in. Nothing here polls, the shell
keeps owning the refresh schedule, and nothing writes host state.

## The list

`worktree_list` prints the main checkout first and unnumbered, as the `base: <branch>@<sha>`
line `worktree_create` also prints (the branch it stands on is always named), then one numbered
row per checkout this package created under `<repo-name>-worktrees`, in name order.
A row is the checkout's absolute path — whose last segment IS the ODD — then ` · ` and the
branch Git reports. With `all: true`, the worktrees Git knows outside that directory follow,
and a footer counts them while they are hidden. The text is fixed-field and
undecorated, so it reads the same on every run:

```text
project: repo
path: /code/repo
base: main@1a2b3c4
1 /code/repo-worktrees/billing · feat/billing
2 /code/repo-worktrees/worktree-tools · feat/worktree-tools
```

There is no `odd:` field, no date, no setup line, no hooks line and no stored
state: the name already says which ODD a checkout serves, and the path already
says whether it is one of ours. A directory that exists and is a worktree is
listed; one that does not exist, or that Git no longer knows, is simply not
listed. Nothing is reported as `gone` or `missing`, because nothing was stored
to go stale.

The listing is **read-only**: it reads Git's own worktree set, writes nothing and
prunes nothing.

## Where state lives

Nowhere for worktrees. A create always lands at
`<repo-parent>/<repo-name>-worktrees/<odd>`, so the directory is the record: the
list, `/warp` and the deletion guard all derive what exists from Git's listing
and that one path rule. There is no `<git-common-dir>/pi-worktrees.json`, no
lock file and no second document in its place, so two versions of this package
can never disagree about a stored row.

ODD touch records and the warp's fork/resume bookkeeping travel in the Pi session
files the host already owns. The session name belongs to the host's session identity tool, with one
narrow exception: the first ODD document a session writes names an UNNAMED session after that ODD,
once, and never replaces a name that already exists (`lib/odd/odd-auto-identity.ts`). The setup logs
live under the system temp directory (`odd-worktree-setup-*`), one directory per create.

One cache document lives outside the checkout and outside the host's session
files: the issues read cache, `issues-cache.json` under
`$XDG_CACHE_HOME/odd-worktree/` (`~/.cache/odd-worktree/` when `XDG_CACHE_HOME` is
unset), keyed by repository identity and bounded to the eight most recent ones.
Its sibling `prs-rail.json`, in the same directory and bounded the same way, holds
the rail's pull-request rows. Both
are caches, not preferences: deleting one costs a read and nothing else, and a
write it cannot commit is silence rather than an error ([the rail
section](#the-github-rail-section)).

One document in the shell API's own store is a stored setting and not a cache: the
user's name, kept by `/identity` as plugin id `odd-worktree` → document `identity`
→ `{ schema: 1, name: "<name>" }`, in the same store `lib/shared/modules.ts` writes its
`modules` document to and `lib/cards/card-message.ts` writes its `card-message`
document to; no command touches another's key. `/identity`
alone reports what is stored — `identity: Jona`, or `identity: not set · messages
head with "You"` — and `/identity clear`, in any case and reserved, is what unsets
it: the document is overwritten with a cleared shape, or deleted on a store that
publishes `delete`, and the next paint heads the prompts with `You` while the next
append adds no `## User identity` line — the block needs `Card message` on `chat` as well,
and `/identity` itself works whatever that switch says. A missing, malformed,
wrong-schema or unreadable document is simply no name, never an error.

One more setting in that store is the language the tasks brief is written in: `alt+l` on the board
writes plugin id `odd-worktree` → document `language` → `{ schema: 1, language: "es" | "en" }` — a
choice the board offers only while the store can take that write — the panel's title rule reads it
on every paint and every dispatch reads it at that instant, and a missing, malformed, wrong-schema
or unreadable document is `es`, the default, never an error.

Apart from those four documents in the shell API's own store (`identity`, `modules`, `card-message`
and `language`), this package writes no preference store of its own: the file cards obey the
shell API's `Card tool` choice, which belongs to the shell API and lives in its own
store ([the cards](#the-cards-the-activity-design-paints)), and
[the file cards](#the-file-cards) own no switch, no document and no customize
row. Nothing else in user configuration is written by this package, except — with
the `codegraph` CLI installed — the native names it adds to the agents in
`<config home>/tools.json` and the one `codegraph` entry it takes out of
`<agent dir>/mcp.json` (see [CodeGraph:
index, daemon and MCP entry](#codegraph-index-daemon-and-mcp-entry)). The host's
own `<home>/card-style.json` is read here on every render, and written in exactly ONE case: the
`Card style` switch of [`/odd-settings`](#odd-settings-this-packages-own-settings-panel) while no
live host owns that choice. The write keeps the host's strict document and lands atomically (a
temporary file renamed over it), so a host started later reads it unchanged; a running host
refuses it with `host`, a value that is not a style with `invalid`, and a home or a write that
cannot land with `io`, leaving an existing document exactly as it was.

## The `bash` guards

The extension watches every `bash` tool call and refuses four things before the command
runs. The refusal is the call's result: it says the command did not run and names the
tool that replaces it — `worktree_create` for
a creation, the ODD's checkout for a branch switch, `worktree_list` / `worktree_create`
for a commit — and `read` for a skill file. The prompt block above is what is meant to keep the agent from ever
reaching them.

| Refused | Where |
| --- | --- |
| `git worktree add` | any cwd |
| a command that leaves the branch the checkout is on (`checkout`/`switch <other>`, `-`, a detached checkout, `checkout -b/-B/--orphan`, `switch -c/-C/--create/--force-create`) | the principal checkout only, and only while that branch is the repository's default |
| a command that writes a commit (`commit`, `merge`, `rebase`, `cherry-pick`, `revert`, `am`, and a `pull` that is not `--ff-only`) | the primary checkout of the session's own repository only, and only while that checkout is on the repository's default branch. A `commit --dry-run`, a `merge --ff-only`, a `rebase --abort` / `--quit` and a `pull --ff-only` write no commit and always pass; `git commit -n` is git's `--no-verify`, which writes one, so it is refused |

- **Text only.** The guard reads the command string and nothing else: it finds the
  `git` … `worktree` … `add` sequence anywhere in it, also after `&&`, `||`, `;`,
  `|`, a newline, a subshell, a line continuation, inside `$(…)` or inside a quoted
  `bash -c '…'`, and tolerates git's global options (`-C <dir>`, `--no-pager`) and a
  `git` given by path. It never opens a script, an alias or a file, so a script that
  runs `git worktree add` inside passes. A string that only prints the sequence
  (`echo git worktree add`) is refused too: what surrounds it never matters.
- **Principal checkout.** A linked worktree shares the principal's git common dir, so
  its root is never that dir's parent and the branch and commit rules below do nothing
  there. A cwd that is not a repository, or an identity that cannot be read, blocks
  nothing.
- **Default branch, and the branch the checkout is on.** The default is resolved like
  the create's base: the local `main`, else the branch `origin/HEAD` names, else
  `init.defaultBranch`, once per checkout. There is no `main`/`master` list. The branch
  the checkout is ON is read from the checkout itself (`git symbolic-ref --quiet
  --short HEAD`), fresh at each judgement and never cached, because it changes outside
  this process; a detached HEAD is not the default branch, so a switch there is allowed
  and no commit is refused there, and with no resolvable default branch neither rule
  refuses.
- **The command's own `cd` decides.** Segments are walked in order and a `cd <literal
  path>` moves the effective cwd for the segments after it, so `cd <worktree> && git
  switch x` is judged against that worktree and refused by nothing. Only a `cd` a shell
  runs moves it: one inside a quoted argument (`echo 'cd <worktree>'`) is argument text
  and moves nothing, while one inside `bash -c '…'`, `$(…)` or backticks is run. A `cd`
  argument that is not a literal path (`$VAR`, `~`, `-`, a glob, a backtick) leaves the
  checkout unknown, and an unknown cwd refuses nothing of the branch rule.
- **`checkout <ref>`.** `git switch` never takes a path, so its argument is a ref. For
  `git checkout`, an argument is a restore only when that path exists in the cwd, which
  is how Git settles the ambiguity; `feat/x`, `origin/main` and a bare `develop` are refs.
  `git checkout <ref> -- <path>` and `git checkout -- <path>` are always restores. Every
  segment of a compound command counts, so an allowed switch never hides a later one.
- **A commit is never written onto the primary checkout's default branch.** A `bash`
  command that would write a commit onto the branch — `git commit`, `git merge`,
  `git rebase`, `git cherry-pick`, `git revert`, `git am`, and a `git pull` that is not
  `--ff-only`, since a fast-forward writes no commit — is refused before it runs while
  that checkout is on the repository's default branch, with one fixed sentence:

  ```text
  The commit did not run: <root> is the primary checkout on `<branch>`. Work in a worktree (`worktree_list` / `worktree_create`).
  ```

  It names the checkout root and the branch the guard READ, and nothing it did not. The
  rule protects exactly that one checkout on exactly that one branch: a linked worktree
  is never a primary checkout, a commit in another repository is not this session's own,
  a cwd outside version control places no primary checkout, and a primary checkout on any
  other branch commits freely — a feature branch checked out there is legitimate work,
  not a violation. The command's own `cd` and every `git -C` are judged in the cwd in
  force, exactly as the branch-switch rule above, so `cd <primary> && git commit` from a
  linked worktree is refused too. `git add`, `git reset`, `git restore`, `git stash`,
  `git fetch`, `git push`, `git tag` and every `git branch` form write no commit and are
  untouched by it.
- **The forms that write no commit pass, in every checkout and on every branch.** A guard
  that refused a command writing nothing would teach its reader to bypass it, so each
  commit-creating verb's own no-commit form is allowed: `git commit --dry-run`,
  `git merge --ff-only`, `git rebase --abort`, `git rebase --quit` and
  `git pull --ff-only`. They are settled from the text alone, with no repository read, in
  the primary checkout, in a linked worktree and everywhere else. Everything else in each
  family stays refused — `git commit -n` and `--no-verify` (`-n` is git's spelling of
  `--no-verify`, which writes the commit; it is not a dry run), `git merge --no-ff`,
  `git merge --no-edit`, `git rebase --continue`, `--skip`, `-i`, `--autosquash`, and a
  `pull` that is not `--ff-only` — so an allowance can never widen its family. Only a flag
  git READS as an option counts: the value of `-m`, `--message`, `-F`, `--file`, `-x`,
  `--exec` and the other value-taking options is argument text, and so is every token
  after `--`, so `git commit -m "--dry-run"` and `git commit -- --dry-run` still commit
  and are refused.
- **Everything else passes**: `git status`, every `git branch` form — creating, moving,
  copying, deleting or listing a branch changes no checkout — `git restore`,
  `git worktree remove|prune|move`, and every tool but `bash`.
- **A skill is read with `read`, not bash.** A second refusal on the same path, decided in
  `lib/skills/skill-read-guard.ts`: a `bash` call whose reader (`cat`, `head`, `tail`, `less`, `more`, `bat`,
  `batcat`, `nl`, `awk`, `sed` without `-i`, also behind `timeout`/`sudo`/`env`, and including a `< file` input redirect) takes a skill file — a path below a `skills` folder, the file
  card's own identity — is refused whole with: ``This bash call was not run: it reads the skill file
  <path> — read skill files with the `read` tool instead.`` Not refused: general `*.md` and `docs/**`, ODD
  artifacts, a skill path inside quoted text (`echo`, `git commit -m`), a heredoc body, `grep`/`rg` over
  skills, writes (`sed -i`, `cat >`, `tee`) and `ls skills/`. The worktree guard decides first. It
  follows the `Skills+` switch, not `Worktrees+`: the two read rules are their own half, and that half is
  Off until it is turned on.
- **They judge the orchestrator, not a subagent child.** Creating a worktree, leaving the default
  branch and committing in the primary checkout are the primary session's actions (a child is handed
  the worktree it works in), so a session started as a child (`GENTLE_PI_AGENTS_CHILD=1`) is judged by
  none of this guard's refusals and not by the `edit` and `write` guard below. The skill-read guard
  still applies to every session.
- `ODD_WORKTREE_GUARD=0` turns them off for the process, like `ODD_WORKTREE_PROMPT=0`
  for the prompt blocks and `ODD_WORKTREE_CODEGRAPH_INDEX=0` for the automatic index
  below. No other value does, and nothing else configures them.

### The `edit` and `write` guard

The same extension refuses an `edit` or a `write` into the principal checkout while that
checkout is on the repository's default branch, before the file is touched, with one
sentence that is a reminder and not a copy of the rule:

```text
<path> is in the primary checkout on `main`. Work in a worktree (`worktree_list` / `worktree_create`).
```

- **Only the session's own repository is judged.** The path must lie inside the
  principal checkout of the same repository as the session's cwd, and the checkout that
  owns the path's directory must be that principal, so a linked worktree or a nested
  repository inside it passes. The branch the checkout is on is read fresh each time
  and must be the default branch (resolved as above).
- **A skill's or an ODD's Markdown is read WHOLE.** A `read` of a `.md` below a `skills/` or an
  `odd/` folder has its `offset` and `limit` dropped before the tool runs, so the call delivers
  the file from its first line to its last: half a skill states an incomplete procedure. The
  folders decide, by the file card's own identity, and the host's own read budget (2000 lines or
  50 KB) still applies. It blocks nothing and adds no name. Like the other read rule, it exists
  only while `Skills+` is on, and that switch is Off by default.
- **An `odd/` path always passes.** A path below an `odd/` folder is never refused, on any
  branch: that folder is where an ODD is written down, so the branch a checkout happens to
  stand on cannot be a reason to block it. The folders decide, by the same identity the
  file card uses, so a nested `odd/` is one and a file whose own name is `odd` is not. It is
  settled before any git read, like a temp path.
- **What never blocks.** A path outside every git repository; a path under the OS temp
  directories (`os.tmpdir()`, `TMPDIR`, `/tmp`, `/var/tmp`) even when a scratch
  repository lives there; a path below an `odd/` folder; a path in another repository; a
  path in a linked worktree; a session cwd outside version control; an unreadable
  identity; a detached HEAD; another branch; a default branch that does not resolve.
  Anything it cannot place passes.
- **No file content is read.** The guard only resolves a path's existing parent
  directory (so a new file is judged by its directory and a symlink spelling neither
  dodges nor false-trips it). `bash` redirects such as `sed -i` or `tee` are not
  `edit`/`write` calls and are not judged.
- **The path the tool will touch is the one judged.** A leading `@`, which Pi strips
  before it opens the file, is stripped here too, and a spelling under a temp directory
  that is a symlink into the principal is judged by where it really points. Who owns the
  path's directory is read live, never remembered, so a nested worktree created during
  the session is seen.
- The same `ODD_WORKTREE_GUARD=0` turns it off.

## The `## ODD worktrees` block in the system prompt

The primary session's system prompt gains a short section that opens with the rule the
rest hangs from: every write goes in a worktree, whatever the size of the task, a one-line
fix included, and never in the primary checkout or on the default branch (reading anywhere
is fine; a request that stays read-only needs no worktree). It then applies it before the
first write, the session's or an agent's: `worktree_list` and work in the ODD's worktree
when it has one, `worktree_create` it when it has none (`copy_changes: true` when the
current checkout's pending changes belong to that work). Delegation is its own paragraph,
not a step of the write path, because the reason for it decides nothing and a read-only
task delegates the same way: it starts from the checkout the task belongs to and names ONE root
only where the child works somewhere else — `workspace_root` for a worktree of this clone,
`repository_root` for another repository, and neither for a child working in this same
checkout. Nothing that a parameter already declares is repeated: neither the worktrees
`workspace_root` accepts nor the consent `repository_root` needs, which are that tool's own
declaration and the runtime gate behind it. One ODD is one worktree —
a request and its follow-ups share it, an unrelated request gets its own — and independent
units run in parallel agents, never two on the same file. After the merge, `git pull` the default
branch in the primary checkout (usually `main`), and then the checkout is removed with its branch
kept, unless its tree is dirty or a live session stands in it. Moving the session stays the human's.

The block names neither the worktree path nor the rule that the directory is the ODD:
`worktree_list` and `worktree_create` describe both, so the prompt spends no token on
them. `copy_changes` keeps only the rule for when to use it; what it does is the tool's
own description.

It is **appended**, never substituted: the block rides
`systemPromptOptions.appendSystemPrompt`, so whatever Gentle Shell (or any other
extension) put there is preserved as it was and our text lands after it. It is injected
only into the primary session, from one text read from `assets/prompts/worktree/odd-worktrees.md` at
load. A child gets nothing, and neither does a named agent: they work where the primary
session's handoff put them (its `workspace_root`), so the rule is the primary session's to
apply. `ODD_WORKTREE_PROMPT=0` suppresses it.

One limit, stated plainly: a string has no "must be last" flag, so the block's
position follows extension load order. It can sit before a later extension's
short hint; it can never land inside or in place of another extension's text.

## The `## Code comments` block in the system prompt

With `Comments+` On, a second block rides the same channel: two rules that keep a comment to what
the code cannot say itself. A comment is added only when omitting it would hide a non-obvious fact
needed to use or change the code correctly, and it states that fact next to the code — the task ID,
the request's quote and the decision's history belong to the project records, and the comment has to
make sense without opening a reference. It targets excess and history-in-code, so it says nothing
about attribution markers, commented-out code or restating the line below it: this package's own
comments were audited and have none of those.

The block sits in its own file, `assets/prompts/comments/code-comments.md`, read once at load, so it can
be reviewed as prose. It is **appended**, never substituted: it lands on
`systemPromptOptions.appendSystemPrompt` after whatever text is already there — the `## ODD worktrees`
and `## Code exploration` blocks included — and `event.systemPrompt` is never assigned. Every existing
byte stays the prefix of the new value. A missing, empty or unreadable file falls back to the heading
alone, so the block still injects and the idempotency marker still works, and no malformed event,
broken store or unreadable file throws out of the append. The heading is the marker: a text that
already carries `## Code comments` is left alone, so the block appears at most once.

It reaches exactly two sessions. The primary session gets it, unless the event names an agent (a
named-agent event carries the text of a session of its own). A child session (`GENTLE_PI_AGENTS_CHILD=1`)
gets it only when its agent is `gentle-ai-worker`, read here from the child's own
`process.argv` by `workerChildOf` in `lib/shared/comments-prompt.ts`: only the host's own prompt file counts —
an absolute path with no whitespace, named `instructions.md`, inside a
`gentle-pi-subagent-gentle-ai-worker-<random>` directory — so `gentle-ai-explore`, `gentle-ai-verify`,
the judges, a `review-*` child, a `gentle-ai-worker-review` child and an argument that merely mentions
such a path get nothing. `Comments+` is the only control: this block does **not** honour
`ODD_WORKTREE_PROMPT=0`, which keeps suppressing only the blocks that already did.

## The `## Code exploration` block in the system prompt

A session holding `explore_code` gets the rule for its role, read from
`assets/prompts/codegraph/<role>.md`, when its directory is inside an indexed project
(`.codegraph/codegraph.db` at or above it) or a git checkout (looking upward; anywhere else the text
would only cost context). A text never names a tool its session does not hold: a numbered step naming
an absent native tool is dropped and the rest renumbered from 1, `explore_code` being
the gate so its step always stays; a step or line whose action is the native `ls` is dropped the same
way when the session does not hold `ls` (named explicitly, no wildcard standing in), and `ls` follows the
session's own selection: a non-empty `selectedTools` decides it, only an empty one lets the requested
list add it. The orchestrator's rule is added everywhere,
because it may point `projectPath` at another checkout; the omission is the child roles' alone. Each tool's
own declaration
already says what it does, so a rule says when to use which one, never what it does: `explore`
first, with the symbols or paths you know or a focused question, refining with a symbol or path it surfaced
when the answer is too broad and asking again whenever a new question opens; `search` when only part of a name is known;
`callers`, confirmed with `explore` when the call may go through an injected object or a callback;
`impact` before sizing, handing off or editing shared code; `read` for Markdown docs and the file text the graph
omitted (in the orchestrator's text a skill or an ODD too). `grep` for literal text and `find` for file names or patterns
are steps of the same workflow, and so is `ls` for a directory's entries in the orchestrator's text alone,
the one role handed no paths — the other children receive the files they must read — and only the orchestrator's text names `bash` for command execution. The two exploration menus (orchestrator, explore) match each need to its step;
verify, worker, fix and the judges stay ordered workflows. Each role names only the tools that fit its
work and uses its own terms:

| Role | Workflow |
| --- | --- |
| orchestrator | explore, search, callers, then `impact` before sizing or a handoff (what it reaches informs the handoff; those files and tests are not authorized edits), `changed_tests` when focused checks are unclear (it reads the diff and names the cases), `run_tests` to run them, `read` for Markdown docs and text the graph omitted, a skill or an ODD; `ls` for a directory's entries; batching independent lookups is its own base rule; sets `projectPath` |
| explore | the four navigation tools plus `read`; use `impact` when the handoff needs to explain what a proposed change reaches |
| worker | `explore` or `search` for the symbol first (`search` for part of a name or the old name after a rename, then `explore` the match), `impact` and `callers` on it before editing shared code (`callers` confirmed with `explore` for an injected object or a callback), `explore` by behavior to choose an existing implementation before adding code, `changed_tests` to find the tests a change reaches when the planned checks miss an interaction, `run_tests` to run them, and report the gap in the handoff, `read` the files it will edit (an ordinary edit too; the lines `explore` printed count as read for the rest, and a `(gap)` it left out is read before editing it); batching independent edits is its own base rule |
| fix | `explore` the finding, `callers` if the fix changes what callers rely on, `impact` for shared code, `read` the files it will edit |
| verify | `explore` the affected code and its tests, `impact` to probe what a change reaches, `changed_tests` to find existing tests to read when a spec-derived probe needs examples, `run_tests` to run what a probe reaches, `callers`, `read` for Markdown docs and text the graph omitted |
| judges | with an index that matches `initial_review_tree`, follow a regression hypothesis from the diff: `explore` for missing context, `callers` for a changed contract, `impact` when shared code can affect behavior beyond the diff; scoped re-judgment leaves the graph aside |

The lines `explore` prints count as read, and a `(gap)` stands for the lines it left out: the worker
reads it before editing the zone, every other role when the answer needs it. None of the rules
explains how CodeGraph works: indexing, sync and init belong to the package and never to the agent. The tool is support, never authority: no
rule lets it widen a scope, an edit surface or a batch. A child whose agent name is unknown or cannot be read gets no rule, and
neither does a `review-*` agent or a session without the tool; a role whose file is missing or
does not open with the heading gets no section, never another role's text.

It is appended the same way as the worktrees block, after whatever the host put
there, and skipped when its heading is already present. The prompt section only
advises and runs nothing; what the package does with CodeGraph itself is in
[CodeGraph: index, daemon and MCP entry](#codegraph-index-daemon-and-mcp-entry).
`ODD_WORKTREE_PROMPT=0` suppresses both blocks.

## The `## User identity` block in the system prompt

A session whose store holds a name AND whose `Card message` line says `chat` gains one line that states
it: the `## User identity` heading, a blank line, and `The user's name is Jona.` — nothing else, and
no relation or instruction around it. With either missing, nothing is appended: the name is the
first condition and `Card message` the second ([the card message switch](#the-card-message-switch)), and
`/identity` keeps setting, reporting and clearing the name whatever that switch says. The text lives
in its own Markdown file, `assets/prompts/identity/user-identity.md`, beside the worktree and CodeGraph
rule files, with `{{name}}` where the normalized name goes: a missing file, or one that does not open
with the heading, falls back to the same text in code, so the block never disappears silently. It
rides `systemPromptOptions.appendSystemPrompt` like the two blocks
above: appended after whatever the host and the earlier blocks put there, and skipped when a
line of it already IS its heading (prose that merely mentions the heading is not the block). The
name is read from the shell API's store at every append
(`lib/shared/user-identity.ts`), so setting or clearing it decides the NEXT append and never
rewrites text already sent. A `GENTLE_PI_AGENTS_CHILD=1` session and a named-agent event
get nothing, because the line is the orchestrator's, and there is no environment switch:
the stored name and the switch decide it, so `ODD_WORKTREE_PROMPT=0` does not touch this block.
The name is normalized before it is stored and may not carry a markdown heading run (`## `),
so it can never form the marker of this block or of the two above it; `C#` and `#designer`
are names, and the refusal says what a name may be.

## CodeGraph: index, daemon and MCP entry

Everything here applies **only when the `codegraph` CLI is installed**. The CLI is probed
once per process, so installing it after a session started needs a restart. Without it the
package registers nothing for CodeGraph. Everything runs in the background behind bounded
children, and none of it can fail or wait for the host.

| When | What happens |
| --- | --- |
| Session start (new, resume, fork; not `/reload`, not a subagent child) | This package's MCP entry is taken out of the global configuration once per process. Then the checkout's index is created (`init`) or synced, and its daemon is warmed. A linked worktree without an index is seeded from the main checkout's index and synced once; it never shares it. |
| A subagent child on a checkout of its own | The same decision for the checkout it was given, never a wider one: a linked worktree with no index is seeded from the main checkout's, any other git checkout with no `.codegraph` is initialised, and a path that already has an index is left alone. |
| Before a CodeGraph search | The checkout the search is about — its `projectPath`, else the session's — is awaited while index work for it is already in flight. When that checkout has no index at all, the same decision runs for it first and the search waits under the cold budget: 45 s, `ODD_WORKTREE_CODEGRAPH_COLD_JOIN_MS`, `0` prepares nothing on demand. A read-only role starts no write. |
| After a compaction | One background sync of an existing index, never an `init`. |
| After a successful `edit` or `write` | A debounced sync of the checkout of the edited file (its git toplevel), unless a live daemon already watches that checkout. |

**Coordination.** Every index write goes through one init lock and one per-project sync lease,
so two sessions never write the same index together. A request that cannot run now is
recorded and served later; a queued, coalesced or failed run is never reported as synced.

**Read-only roles.** Verify and the judges (a command tool and no file-writing tool) never
start an index write.

**The MCP entry.** In a primary session, once per process, the package takes its own entry
back out of `mcpServers.codegraph` of `<agent dir>/mcp.json` (`~/.pi/agent` unless
`PI_CODING_AGENT_DIR` names another), because the native tools replace it. The entry it removes is
exactly the one it used to write, field for field:

```json
{
  "command": "codegraph",
  "args": ["serve", "--mcp"],
  "exposure": "direct",
  "env": { "CODEGRAPH_MCP_TOOLS": "explore,search,callers,impact" }
}
```

`CODEGRAPH_MCP_TOOLS` is the server's own allowlist and `exposure: "direct"` declares each of the
four like a built-in tool. Pi's own `enabled: true` default is allowed on that entry and changes
nothing. Every other entry is the user's and stays: a server set to `hidden`, an env key or a value of
their own, a per-tool `toolExposure`, a field of their own, `enabled: false`.

It removes the entry and keeps every other server and field; a file with no such entry is not
rewritten at all. When it does write, it does so atomically, with the file's permission bits and its
indentation. An invalid or unreadable file is left untouched and reported. A removal says
`reload Pi so the native tools replace it`; an entry that stayed says the same tools will appear
twice until the user removes it, and no entry says nothing. After the removal Pi must be reloaded for
the native tools to take that place. A project-level MCP file is never edited.

**Creating, rebuilding or syncing it.** A session's first `session_start` (not `/reload`) prepares
one index for its checkout, off the host's path, and a search that arrives while it runs joins it for
at most five seconds. The decision is by path: any git checkout with no `.codegraph` is initialised
with `codegraph init -y`; a linked worktree with no index of its own is seeded from the main
checkout's database and then synced; a directory that is not a git checkout is left alone. A manifest
is not consulted — CodeGraph reads the code, so a repository of any language gets its index.

An existing `.codegraph` is read before it is written. `codegraph status -j` costs about 150 ms and
carries the engine that built the index, so `sync` is not asked to do something it cannot: it
re-extracts only the files whose content changed, which means the symbols and edges a newer
extraction adds to *unchanged* files are never backfilled. A stamp older than the running engine
(`reindexRecommended`) or a build that died mid-way (`state: failed`, `partial`) is rebuilt with
`codegraph index -q`, under the same init lock an init takes. A current extraction is synced. A
verdict that cannot be read is not a verdict: the incremental sync stays the answer. No rebuild
starts while another process owns the write (`rebuildInProgress`, `state: indexing`, a held lock) —
that one is reported, never raced — and a rebuild that fails leaves the previous index in place.

A rebuild replaces the database it was given, so the index it is about to replace is copied aside
first (`.codegraph/.rebuild-backup`) and put back when the rebuild does not come back: a full disk or
a killed process must not turn a usable index into a truncated one. When that copy cannot be made,
the rebuild does not start at all — an index nobody could protect is not put at risk. The copy is
discarded as soon as the rebuild succeeds.

The one notice names the action the session took: `CodeGraph ready: init`, `: index`, `: sync` or
`: seed`; a queued, coalesced, joined or failed run is never called ready. The start line of a
rebuild names both engines (`built by 1.6.0 (extraction 25), running 1.6.5 (extraction 29)`). The
daemon is warmed per route: a delegated child warms the checkout it was given when that checkout
already has an index, and several sessions on one route share the one daemon. A warm-up that worked
adds no second line.

A compaction requests a sync, never an init, and the read-only roles (verify and the judges) never
start an index write.

A search never waits longer than its own budget, and a queued, coalesced or failed run is never
reported as synced: the notice says which of those happened. On an indexed checkout the wait joins work
already in flight and is five seconds (`ODD_WORKTREE_CODEGRAPH_JOIN_MS`). A checkout with no index at all is
the case a join cannot fix — nothing created that index — so the search prepares it first and waits
forty-five seconds (`ODD_WORKTREE_CODEGRAPH_COLD_JOIN_MS`), since an `init` is minutes where a `sync` is
seconds; `0` in either variable disables that wait. `ODD_WORKTREE_CODEGRAPH_INDEX=0` turns
the automatic preparation off for the process — the guards, the prompt block and the rest stay on —
which is what the suite uses so a scratch checkout never spawns the CLI.

### The agents' `tools.json`

Gentle Shell's `tools.json` overlays an agent's own tools: the union by name of its `add` list with the
agent's tools, minus its `remove` list.
While `Codegraph+` is On and the CLI is installed, `lib/codegraph/codegraph-agent-tools.ts` puts the native names in the
`add` list of the same six agents (`gentle-ai-explore`, `gentle-ai-verify`, `gentle-ai-worker`,
`jd-fix-agent`, `jd-judge-a`, `jd-judge-b`): `explore_code`, `symbol_search`, `callers_of` and `impact_of` in
`gentle-ai-explore` and `gentle-ai-worker`, the two whose texts search a name; `explore_code`, `callers_of`
and `impact_of` in the other four, whose texts never search a symbol by name. A run also takes back what an
earlier version of this package wrote there — the `mcp__codegraph` server name in all six, and the native `ls` it had
added to `gentle-ai-explore`, from whichever of the six still carries it — because the native tools replace both. No `review-*` agent is ever
touched. Each direction touches nothing else — another agent, another tool name, an unknown key, the indentation and the
permission bits stay — a file already right is not rewritten, and an invalid one is left alone. A
`remove` naming a name this package owns keeps the user's decision for that name only. Choosing Off takes every
name this package owns out — the native names, the server and every `mcp__codegraph__*` spelling of it, and `ls` —
and with them a `ls` the user had put there themselves: the file carries no marker saying who wrote it.

## The CodeGraph card

**Its switch is the `Card tool` line, not `Codegraph+`.** The card paints a call; it never runs
CodeGraph, so it belongs with the other cards of the `activity` design: with `activity` selected it
paints, and with `native` (or a line that no longer covers these tools) every row is handed back to
the chain exactly as it resolved — asked on every paint, inside the component the host already
mounted, so flipping the line repaints the cards already on screen. The host resolves a tool's
renderers once and never asks again, so the card claims the `codegraph` tool and the six native tools this
package registers (`explore_code`, `symbol_search`, `callers_of`, `impact_of`,
`changed_tests` and `run_tests`) on
every answer and the chain's own renderers, captured when it was built, draw the row while the line
says anything else — including a renderer that throws, which falls back to the host's own fallback
row exactly as the host catches it. When the chain resolved none (Pi's own `codegraph` ships a
definition with no renderer) the host's own fallback is reproduced instead — `formatToolCallWithArgs`
for the call and the result's text in `toolOutput` for the result, inside the host's box for a
default-shell tool and bare for one that declares `renderShell: "self"`, which is what the host draws
for a tool with no renderer at all. One surface is the exception: `bash` is decided per CALL, which a
resolver never sees, so a bash row is only wrapped while the line already claims it (a bash row's own
repaint is the shell API's design pass, not this card's) and a bash call that runs no CodeGraph keeps the
host's component itself — its rows, its mouse handling and every other behaviour untouched, on
every answer. `Codegraph+` off removes the CodeGraph wiring and its prompt text
and leaves this card alone, and a shell API with no such reader at all paints nothing of it.

With the CLI installed the package also draws CodeGraph's tool rows as a card on the same card
substrate as the worktree tools: the `codegraph` tool, the six native tools this package
registers — `explore_code`, `symbol_search`, `callers_of`, `impact_of`, `changed_tests` and `run_tests`, whose registered
names are the only spellings this card claims — and a `bash`
call that runs CodeGraph: any
command in which `codegraph` is the command word of some segment, with or without a launcher
such as `npx`, `pnpm exec`, `yarn` or `bunx`, in any pipeline or `;`/`&&`/`|`/`||`
sequence, with or without arguments after the subcommand. A command that only
mentions it (`echo codegraph init`, `git -C codegraph status`, `cat codegraph.json`,
`grep -r codegraph src`) stays the host's own `bash` row. A `bash` card names the
input after its program word (`codegraph status .` reads `· status .`), on one line
collapsed and whole when expanded, with no operation label and no knobs: the command
itself is its field.

The `codegraph` tool and the six native tools share one heading shape. A native call reads
`<mark> <short name> · <field> (knobs)`: the short name the card paints (`explore`, `search`,
`callers`, `impact`, `changed`, `run` — never the registered one), and the argument the call's own definition names — its `query`
for `explore` and `search`, its `symbol` for `callers` and `impact`, its `files` for `changed` and `run` — so a call reads
`󰆼 search · worktree (kind function · limit 5)` and `󰆼 changed · lib/a.js, lib/b.js`. A `files` field is a list: its
entries as the card draws them, joined with `, ` in the order the call sent them, and a call that sent none draws
no field at all rather than an empty one. The `codegraph` tool wears its own name instead and
names the operation and the query it ran (`codegraph · explore · <query>`). The parenthetical states only
the knobs the call ITSELF set, in the order its own definition declares them (`explore`:
`maxFiles`; `search`: `kind`, `limit`; `callers`: `file`, `limit`, `offset`; `impact`:
`file`, `depth`), separated by ` · ` inside the one pair of parentheses and painted in the
subtitle's `muted` role. A default nobody passed is never invented, and the `codegraph` tool,
`affected` and a `bash` call declare no knob. Those knobs are ALWAYS read whole: when the heading does not fit the row,
the field is what is truncated (with the shell's `…`) and the parenthetical survives
entire — never the other way round. A native tool's card continues ` · <last path segment>` only when its `projectPath` names a checkout other than the session's cwd, after the field and
before that parenthetical (`callers · listWorktrees · gentle-shell (limit 5)`); the full path
never appears, and an absent, empty or same-checkout argument adds nothing. The
comparison resolves `.` and `..` lexically and reads a relative argument against the
session cwd, so `/work/repo/../repo`, `/work/repo/.` and `../repo` from `/work/repo`
are all that same checkout and add no segment, while a resolved sibling still names
its own last segment. A `file` argument is a knob, never one of those segments. No
filesystem is read to decide it. It is
registered through the host's tool-renderer hook, adds no tool or command, and
hands every other tool back exactly as the host resolved it; a `bash` command that is not
CodeGraph's is forwarded to the host's own renderer. A host without that hook draws nothing of
ours. Every card in this package, the two worktree tools, the file cards and the CodeGraph rows alike, declares `renderShell: "self"`: it frames itself in float or neon, and the host's own filled box is never drawn under it. The collapsed card is one factual row per operation (an init, a sync, a query or explore
count); `ctrl+o` expands it to the whole output, except an `init`, which expands to
its `→ initialized`/`→ already initialized` row plus the index facts it printed and
never the CLI's `Use "codegraph index" …` advisory. The Gentle Shell card content
level (`minimal`) hides the result body while a failure still says why — except an
init's one outcome row (`→ initialized` / `→ already initialized`), which is what
the call did rather than its body and is drawn at BOTH levels; a minimized init
keeps that row alone and its index facts wait for the expansion. A `codegraph …`
`bash` call is that card's only while the CLI is installed and the `Card tool` line answers
`activity`; without either, the host draws it, and
[the design](#the-cards-the-activity-design-paints) may head it with the classifier's
`codegraph` identity.

## `/tasks`: a shared kanban board

`/tasks` (and `alt+t`, which `GENTLE_PI_TASKS_KEY` overrides; a blank override keeps `alt+t`) opens a popup like `/files`: three columns, `Backlog (n)`, `In progress (n)` and `Done (n)`. The board is ONE append-only journal per git clone, `<git-common-dir>/pi-tasks-board.jsonl`, so every worktree and every session of the project reads and edits the same tasks: each change appends one record and nothing is ever rewritten, so two sessions can never overwrite each other and there is no lock to wait on. While the card is open the file is re-read every 1.5 s, so a task another session creates or moves appears without reopening. The command has TWO forms: `/tasks` alone opens the board, and `/tasks <text>` dispatches that text plus the brief without touching the board at all (see Sending). It needs only git: `gh` serves the PR view, the issue view, `o open pr` and `i open issue`, and without it the PR number is typed and the two views say why they have no list.

**A task** has a title and a description, and it takes exactly TWO rows (S5, S9): the title row `#<id> · <title>`, and in muted text under it the meta row — how long ago the stamp its own column means was recorded, in the same vocabulary the closed age uses (`now`, `3m`, `5h`, `1d`, `2w`): `createdAt` in `Backlog`, `startedAt` in `In progress` and `doneAt` in `Done`, with no age cell at all when the card does not carry that stamp — then the related issue (`#<n>`, when the task has one), then its session as `ses: <name>`, then `PR #N`. Each cell is skipped when the task has nothing to put there, in that order, and the whole row is clipped to the column. No blank row sits between cards: the brighter title row against the dimmer meta row is what tells them apart, and the focused card is highlighted on both. One blank row always separates the rule that carries the title from the column headers (S9), so the title and the list are never stuck together. The session cell always reads as a session (S18); its label is the session's name when it has one and otherwise the first 8 characters of its id, clamped to the room the rest of the row leaves, while the full id is what is stored, so a rename shows up at once. `enter` opens the whole task (every field and the description, `↑/↓` scroll, `esc` back). On a narrow terminal only the focused column is drawn. The detail leads with the card's own identity on ONE row — `#<id> · <title>`, the same line its kanban card leads with, the number and its separator in the dim role and the title in the title role — and the stamps follow it (S13, S1); it separates the description from them with one blank row and a `Description` subtitle in the same heading role the panels paint their headings with, the text itself staying in the body role; a card with no description keeps that heading over its `(no description)` row, so the empty section never reads as one more stamp (S14). A card that carries an issue offers `i open issue` there too (S10), and the detail's own `Issue` row states the issue the card relates — the same `#<n>` its meta row and the form show — or `creates the issue` while the card carries that instruction, so the extra instruction is visible where the card is read whole and the row is never painted empty (S5). The detail prints exact dates only (S5): `Created`, `Started`, `Done` and `Reopened`, each exactly as `2026-01-02 10:30`, with no relative age and no elapsed duration appended to any of them. A card the board has no close date for prints no `Done` row rather than an invented one.

**The frame title names the project and the brief's language (S13, S10).** The rule at the top reads `Tasks · <project> · <language>`, the project half and the language half in the theme's `muted` role: the language is the one the brief is written in — `es` until the person swaps it with `alt+l`, which the board offers only while that choice can actually persist — read from its own document on every paint, so a dispatch that happens elsewhere can never disagree with the title. The name is the one the panel's own repository identity already resolved (`repoName`, else the directory the repository root ends in); a repository that names neither shows `Tasks · <language>`, and no name is ever invented. The card itself never reads git.

**`In progress` puts this session's cards first, with two marks (S4, S14).** The cards related to the session you have open — those whose stored session is this session or one it was forked from by `/warp` — lead the column, and after them come the rest in the board's own order, kept inside each group. Every in-progress card that HAS a session ends its TITLE row with ONE filled circle `●`: in the theme's `warning` role while that session is OPEN (working) and in the gray role while it is not (idle). A related card — this session's own, or one a `/warp` ancestor opened — ends its META row with the pin (U+F08D, the Nerd Font `thumbtack`, one column wide) in the theme's `accent` role (S1); another session's card draws no pin, and the two marks never share a row and are never adjacent (S1). Both marks keep ONE blank column between themselves and the card's right edge, so neither touches the frame of the focused card (S2). There are exactly those two states — a finished task is in `Done` — and a card with no session draws no circle, because its meta row already says `⚠ no session`. A theme that does not name the `warning` role paints that circle with the gray role instead, so the pair stays one warm and one gray and never an unpainted glyph. The marks and that blank column are measured BEFORE each row's text is clipped and a too-narrow column gives the room to the text, so a marked row still fills the column; `Backlog` and `Done` keep their order and carry no mark at all.

**How the circle knows a session is open.** The panel reads Gentle Shell's published presence store — the same one the worktree deletion guard consumes, `<agent home>/gentle-agents/presence/<sha256(session id)>.<incarnation>.header.json` — and counts a session open while its `heartbeat` is at most 15 s old (the store's own freshness window; nothing here invents a second path, a second hash or a second TTL). The read belongs to the panel, at most once every 5 s and never per frame, and the freshness is judged at the instant the card is painted. A session with no record, a store that is missing or unreadable, and a malformed record all draw the idle circle: a liveness signal this cheap is best effort, and "nobody is working" is the honest answer when nothing proves otherwise.

**The footer lists only what the focused task can do.** A key that would do nothing is not offered, and it is refused when pressed anyway. Every confirmation the panel asks — the delete, each manual move, the reopen and the form's save (S3) — takes the whole footer and prints ONE entry under the action's own name with `enter` as its key (`enter delete #3`, `enter started #3`, `enter save #3`), beside `esc cancel`; `y` confirms it just as silently and is never printed:

| Key | Offered for | Does |
| --- | --- | --- |
| `←/→`, `↑/↓` | always | change column / card; the wheel and a click work too. `ctrl+j`/`ctrl+k` and `ctrl+shift+j`/`ctrl+shift+k` (and the raw CSI-u / modifyOtherKeys bytes of a modern terminal) are the same move on the list and in the detail — compatibility only, so no footer ever names them (S3), and they scroll rather than open the detail even where `ctrl+j` arrives as the same LF Enter sends |
| `enter` | a task | open the detail |
| `n` | backlog | new task, in the create view of the panel body: a single-line `Title` and a multi-line `Description` |
| `e` | backlog | edit that task in the same view, prefilled with its title and description |
| `alt+i` | the create view, and the edit view of ANY backlog card | open the issue view in the same body: list MY open issues — the ones I created plus the ones assigned to me — as `#<n> <title>`, with `g` widening it to every open issue, `enter` assigns the highlighted one and `c` — in the create flow alone — assigns it and copies its title and body into the two fields (S7). No issue another task of the board already holds is ever listed (S11), and in the edit view the issue the task holds leads the list marked `current`: `enter` on that row unassigns it, and choosing another row replaces it (S12). `alt+c` (`alt+c create`, or `alt+c unmark` while the mark is on) TOGGLES the mark of a task that must CREATE its issue instead of relating one, in the create flow and in the edit view of a backlog card: setting it clears any related number and returns to the form, whose heading then reads `New task (creates the issue)` or `Edit task #<id> (creates the issue)`, and the same key takes the mark away again (S3, S5) |
| `alt+u` | any create/edit view that HOLDS an issue or the create-issue mark, and the issue view while the form holds either | clear what the form holds — the related issue, saved as `null`, or the mark, saved as its absence, with the rest of the form (S11, S12): a pick made while creating is undone by the same key |
| `alt+l` | the board, while the choice can actually persist — a published shell API store with a read and a write that has not refused one | swap the language the brief is written in — `es` ↔ `en` — persist it and repaint the title rule, so the next send, and any later `/tasks <text>`, speaks what the title now shows; with no such store, or once a write has been refused, the key is offered nowhere and does nothing (S10) |
| `alt+c` | any create/edit view with something typed | clear BOTH fields, the title and the description, leaving the related issue alone; offered only while there is something to clear |
| `x` | backlog, while this session has an id | send the card to the agent as the deep brief — the claim tag, the card's own title and description, then the delegated exploration and the closing ODD half, with no heading and no issue marker — and move it to `In progress` |
| `s` | backlog, while this session has an id | `started`: move to `In progress` under the current session, after the confirmation (S15) |
| `f` | in progress, from ANY session | `done`: move to `Done`, after the confirmation (S15) |
| `s` | in progress, from ANY session | `cancel`: send it back to `Backlog`, after the confirmation (S15) — the work is not finished, so the card is not `done` |
| `r` | done | `reopen`: back to `Backlog`, after the confirmation (S16) |
| `p` | in progress, owned by this session or its `/warp` lineage | link a pull request in the PR view of the panel body: pick an OPEN one with `↑/↓` — the list starts from mine, the ones I authored plus the ones my review is requested on, and `g` widens it to every open pull request — or type `n`, `#n` or a URL; linking closes the task (S8) |
| `o` | a task with a PR | open it in the browser (`gh pr view --web`) |
| `i` | a task with an issue | open the issue in the browser (`gh issue view --web`), from its card and from its detail (S10) |
| `d` | a task, in any column | delete, after the confirmation — the same inline confirmation every manual move uses |
| `esc` | always | close |

**Creating and editing are a VIEW of the panel (S1, S3, S12).** `n` on backlog focus and `e` on a backlog card replace the panel's BODY — every row between the frame's title rule and the frame's own footer row, at the panel's inner width — with the create/edit view, titled `New task`, or `Edit task #<id>` with the task's text — a card that must create its own issue adds ` (creates the issue)` to either heading, so the mark is stated where the form is read. The frame `Tasks · <project> · <language>`, its footer row and its bottom rule stay the panel's, the rows fill the same body region the three columns fill, and there is no second frame, no centered box and no gap row. The view holds TWO fields, a single-line `Title` and a multi-line `Description`, each named by its label column, the focused one marked `›`, the description holding the caret `▏` at the index the arrows walk. A NEW task's `Description` opens with the shape of a proposal already IN the field — `# Problem Statement`, `# Proposed Solution`, `# Alternatives Considered`, `# Additional Context`, one bare heading per line, ONE blank line between sections, plus a last empty line — as REAL text: it is typed over, deleted, saved and edited like anything else in that field, so a task saved without touching it keeps the four headings, and `alt+c` is the one key that empties it (S2). Nothing is ever painted in the field's place, so no keystroke makes visible text vanish, and an EXISTING card keeps whatever its own description is (S2). Its footer is `tab field`, `enter newline` while the description is focused, `ctrl+s save`, `alt+c clear` while there is something to clear, `alt+i issue`, `alt+u unassign` where the form holds an issue or the create mark to clear, `esc cancel`, and `↑/↓ caret` only while the description holds more text than the view shows; the arrows walk the description's caret — `↑`/`↓` line by line, `←`/`→` inside the line — so a line is edited in the middle and a keystroke lands where the caret is; `tab`/`shift+tab` still switch the field; a footer entry names ONE key, so `shift+tab` still switches the field and is never printed (S4) — `enter` does NOTHING on the title, so it is never offered there (S5). The text it writes is the one format the board reads and writes: the title, a blank line and the description. `ctrl+s` from either field is the one save key, and it ASKS first (S6): the footer then reads `enter create` for a new task or `enter save #<id>` for an edit, the confirmed `enter` writes the task and the board repaints from the saved document, and any other key — `esc` included — cancels it and changes nothing, keeping the typed title and description in the view. `esc` on the view itself returns to the board and writes nothing. A keystroke reaches a field only as TEXT: a named key, a modified key (`ctrl+…`, `alt+…`, `meta+…`), a function key, or anything carrying a control character — the `ESC` that opens a terminal sequence, the `\x03` of `ctrl+c`, any C0/C1 byte — is never written, in the `Title` and in the `Description` alike, so an arrow the terminal spells as bytes can never land in a field (S1). `↓` on the `Title` hands the focus to the `Description`; `↑`, `←`, `→`, `home` and `end` do nothing there and are consumed (S1). A confirmed save whose title is empty writes NOTHING and does not close the view: it puts the focus back on the `Title` and paints the board's own sentence `a task needs a title` as one line under it, which goes away by itself once a title is typed — the one sentence `lib/tasks/tasks-board.ts` exports, so a refusal is never described two ways (S2). While the view is open NO board key acts on the board — it consumes every key and typing goes into the focused field, at the caret the arrows walk — and the host's editor is never used, so nothing is ever drawn below the board. `n` is offered on backlog focus alone: in `In progress` or `Done` it does nothing.

**The related issue (S10, S11).** A task may name ONE GitHub issue it is related to; the card then shows `#<n>` in its meta row. The field is `issue` — a positive issue number, `null` once it is cleared, and absent on every task written before it existed, so an older journal still reads — and it is NEVER part of the title-and-description text: that one format keeps exactly the shape it had, and the issue travels beside it, written by the same save. **The issue view** is the third VIEW of the same panel, opened with `alt+i` from the create view or from the edit view of any backlog card; it opens on MY open issues — the ones I created plus the ones assigned to me, merged and deduplicated by number — one per line as `#<n> <title>`, so a related issue is visible where the choice is made, with `↑/↓` (and the silent `ctrl+j`/`ctrl+k`) moving the highlight. `g` — the same key the `/issues` panel uses for its own all toggle — widens the list to every open issue, and both the heading (`my issues` or `all issues`) and the switch entry (`g all issues` while mine is shown, `g related issues` while every one is) say which of the two lists is shown (S7). The panel's own footer reads `↑/↓ scroll`, `enter assign`, `c copy` (create flow only), that same switch and `esc back`, plus `alt+u unassign` while the form holds an issue (S4, S12), and no issue another task of this board already holds is ever listed, in either list, whatever column that other task sits in (S11). `enter` ASSIGNS the highlighted issue and leaves the two fields exactly as they were, the number then showing in the form (`issue: #12`) and saved with the task. `c`, in the create flow, assigns the issue AND copies the issue's own title and body, verbatim, into the two fields, replacing what they held, then returns to the create view so the person confirms or discards it; the issue's number is related separately and is never composed into the title, so the title is the issue's own title. That copy is the one read that needs the issue's own body, so the view says `reading the issue…` while it arrives and, if it fails, keeps its error line and leaves the form exactly as it was. `esc` returns to the form and writes nothing; while the view is open no board key reaches the board and a click does nothing. The list is read once per open and once per switch of the list, on demand and bounded, on the PR view's own pattern (`{ loading, rows, error }`), by the panel — the view is synchronous and never touches `gh` — so without `gh` the view shows the error line, the form still closes with `esc`, and the board keeps working. **An edit replaces or clears the issue the card holds (S12).** In the edit view's list the issue the task already holds is the FIRST row, marked `current` — it leads both lists, even when the read in hand does not carry it, and it is never listed twice. Choosing any other row replaces it, and `enter` on that current row — like `alt+u` — unassigns it, closing back into the form so the confirmed save writes the task with no issue (`issue: null`); the same key is offered only while there is something to unassign. Clearing is offered wherever an issue can be held: the create flow — a pick made wrongly is undone by the same key — and the edit view of a backlog card; a card in progress or done is never edited, so neither offers an issue key. **A task may instead CREATE its issue (S3, S5, S7).** The issue view offers one more key wherever the mark can be written — the create flow, and the edit view of a backlog card — `alt+c` (`alt+c create`, or `alt+c unmark` while the mark is on), which TOGGLES the mark of a task that must create the issue it proposes instead of relating an existing one: setting it clears any related number and closes back into the form, whose heading then reads `New task (creates the issue)` or `Edit task #<id> (creates the issue)`, and pressing it again takes the mark away, so the key that made it is the key that undoes it and nothing of the mark answers to `ctrl+c`, which closes the panel. The mark is the task field `createIssue`, stored as `true` and ABSENT on a task that does not carry the instruction, and BOTH saves write it: a creation stores it, and an edit sets or clears the one its card holds — the edit form opens carrying that mark — so taking a mark away, or clearing the issue to set the mark instead, is saved rather than discarded. What the two fields may hold together is ONE decision, taken in `lib/tasks/tasks-board.ts` and read by the creation, an edit and the automatic capture alike: the issue wins when both are named, a card that carries the mark relates none, and a journal entry an older build left holding both is normalized by the next edit — and the dispatch follows that same pair, so a card that relates a positive issue gets no create clause whatever an old journal says. `alt+u` clears the mark as it clears a related issue (its entry is offered while either is set), and assigning an issue with `enter` or with `c copy` clears it, because a task relates an existing issue or creates its own, never both. Both keys are ALT CHORDS because the fields take every letter: a bare `i` or `u` is a letter the person is typing and stays one.

**A created issue is linked exactly the way a created pull request is (S8).** A SUCCESSFUL `gh issue create` that is the last command of a bash call and prints the new issue's URL links that issue to the one card this session — or a session forked from it by `/warp` — has in progress, on the pull-request capture's own terms: creation only (a `gh issue view`, a comment, a close and an edit link nothing, and neither does a create the shell never ran last), the arrival snapshot read synchronously when the result lands, the repository confirmed by git before anything is written, and one line instead of an association when two cards were in progress or the claim changed meanwhile. It also has to be THIS checkout's repository, HOST included: a create that names another one (`-R owner/other`, `--repo`, `--repo=`) and a created URL whose `owner/repo` is not the origin's link nothing and announce nothing — `github.example/owner/local` is not `github.com/owner/local`, while a bare `owner/repo` compares on owner and name alone because gh resolves it against its default host — and only a whole, unquoted token is a flag, so a `--repo=` inside a quoted argument is that argument's own text and the create still counts; the origin is read beside the identity, and a checkout whose origin cannot be read compares nothing and keeps the number. A card that already holds an issue is left exactly as it was, so a created issue never replaces the one it was assigned, and the card is not completed: the task keeps working and keeps its owner, with the mark dropped by the same rule that lets the issue win. The lines it can post are `Issue #N linked to task "<title>"`, `Issue #N created, but this session has several tasks in progress: open /tasks to see them`, `Issue #N created, but the task it belonged to had changed, so nothing was linked` and, for a board this session cannot read, `Issue #N created, but this session could not read the tasks board`.

**The PR selection is a VIEW of the same panel (S1, S8, S9).** `p` replaces the panel's body with the PR view, titled `Link a PR to #<id> · my open prs` — on an in-progress card this session works, and only there, because a done card offers no PR key at all (S9) — listing one of TWO lists, both of them OPEN pull requests only: mine first, the ones I authored plus the ones my review is requested on, merged and deduplicated by number, and every open pull request once `g` widens it. A row reads `#<n> [open] <title>`, and a closed or merged pull request is never a row at all. The heading names the list on screen (`my open prs` or `all open prs`) and the switch entry names the one it would move TO (`g all open prs` while mine is shown, `g my open prs` while every one is), so the key teaches itself in both directions. The selection sits on a band that `↑/↓` move (`ctrl+j`/`ctrl+k` are the same move, compatibility only and never printed). Its footer reads exactly `↑/↓ scroll`, `enter link`, that same switch and `esc back`. `enter` links the highlighted row, and a number typed into the view wins over it: digits, `#n` or a pull-request URL, all read by the one parser the board already had, with `backspace` to edit them. `esc` goes back to the board and writes nothing. The list is read once per open and once per switch: while the answer is on its way the view says `loading…` and the rows of the other list are dropped rather than painted under this heading, and a failed read (no `gh`, an unreadable list) shows its error in the view, which still leaves with `esc` and still links a typed number, so no `gh` is required. While the view is open NO board key reaches the board and a click does nothing, the host's `select`/`input` are never used, and the overlay is never settled for it: nothing is drawn below the board.

**Ownership: the session that works a task owns it, and every session may move one by hand (S15).** Sending a backlog task moves it to `In progress` under this session. A session with no id yet — Pi opened on an empty chat, before any session exists — can neither send a card nor move one there: the panel offers neither `x` nor `s`, and the move itself is refused before any journal write with the same one line the send path uses, `tasks: this session has no id yet, so the task cannot be assigned to it`. A move to `Backlog` or `Done` needs no session. Since S15/L2 — a deliberate product rule from the person, not an incident fix — the three MANUAL moves (`in progress` to `Backlog`, `in progress` to `Done`, and `Backlog` to `In progress`) are offered to EVERY session, and each one asks for confirmation before it is applied: the same inline confirmation the delete already used, which offers `enter` in the footer and never `y`, never a silent write (S3). What ownership still decides is everything that is not a manual move: linking a PR to an in-progress card belongs to that card's owner session or to a session forked from it by `/warp`, the automatic PR capture closes only the lineage's card, the claim and its rollback are the exact owner's, and the `In progress` pin and ordering read that same lineage (S4, D12). There is no claim key. The dispatch is checked again at consumption, so a frozen sender is not a hole: a delete, a return or a re-own that lands while the sender is paused, a forward move to `Done` by a fork, and the orphan release of a card whose sender never wrote its session file are all caught by the `input` hook, which reads the journal at that moment. Three limits remain, all accepted and all stated exactly. First, the IDLE path's window is inside the host only: from the journal snapshot the `input` hook reads to the instant the host starts the turn, one turn-start away, where another session's delete, return or re-own could still land and an already-allowed prompt would start — a delivered prompt cannot be withdrawn, and nothing on the board's side is left to close it. Second, two processes under the SAME session id are one session to the board: every rule and the consumption check included is stated per session id, so both act on the card as the same owner. Third, the orphan release itself: an idle sender frozen for longer than the five minute grace has its card returned to `Backlog`, where another session may send it, before that sender resumes — its stale text is then swallowed by the `input` hook, so only the first agent receives the task, but the frozen sender's turn does not happen. **The busy case is intentionally unsupported (D22)**: a busy agent is never held a message, because every mechanism that tried to hold one either lost the person's own text or delivered one card to two agents.

**Done has exactly one move: `reopen` (S16).** Nothing else moves a done task — no `s` for `stop`, and no "remove the linked PR", that entry is gone — so a detail or a fix is a NEW task. `r` on a done card asks for confirmation and reopens it under the person's own word for the move: the card goes back to `Backlog` with its session, its start and its associated PR (`prNumber`) cleared, so it links nothing and belongs to nobody again. It KEEPS the original date record — `createdAt` and `doneAt` are never erased, and the detail keeps printing both — and adds ONE field of its own, `reopenedAt` (epoch ms, nullable like the other optional instants), replaced by the newest instant if a card is reopened twice; the detail shows a `Reopened` row with its exact date, and nothing at all while the field is absent. The journal record a reopen appends states its own `when` — the `done` card, its session, its PR and the `reopenedAt` it read — so two sessions reopening the same card end with one reopen: the second is refused instead of overwriting the first. **A done card takes no pull request (S9).** Once the task is closed its PR can no longer be assigned or changed: `p` is offered to NO session and opens nothing when pressed, no PR list is even read for it, and no closed pull request is asked for. A PR it already carries still opens with `o open pr`. `reopen` and those keys coexist on the same card. A card gets there by `p` or by the automatic capture: a SUCCESSFUL `gh pr create` that is the last command of a bash call closes the one card this session — or a session forked from it by `/warp` — has in progress, and the card then shows `PR #N`. The capture takes its SNAPSHOT the instant the command's RESULT arrives: it reads the journal synchronously, before its repository lookup awaits, and keeps the lineage's in-progress cards as `{ id, startedAt }`. None is silent; exactly one is the target, and it closes only while it is still that same claim (same card, still in progress, still this session's lineage, same `startedAt`) — a card returned and sent again during the lookup is a different claim and is refused with the same guidance; two or more are ambiguous and close NOTHING, whatever the board looks like when the lookup answers. If no single card was in progress then, the PR closes nothing and one line tells you so (`PR #N opened, but …: open /tasks and press p on the right one`); only a session with nothing in progress gets no line at all, and a board the capture cannot read is never guessed — the capture is skipped with `PR #N opened, but this session could not read the tasks board: open /tasks and press p on the right one`. The snapshot only decides WHAT the target is: the repository itself must be CONFIRMED by git before anything is written, so a directory git rejects (a real checkout whose `.git/HEAD` was moved aside, which a pure `fs` read of the leftover `.git` directory still accepts) and a confirmed checkout whose common dir resolves to a different directory are both that same skip, with no fallback to the snapshot's path and nothing written. A create the capture cannot prove ran last (piped, behind `||`, in the background, with `--help`, followed by another command, or in a command the shell reads as more than one uncommented line — an unquoted shell comment hides the rest of it, a heredoc or a newline outside quotes leaves a second command) closes nothing silently, and so does one that names another repository (`-R owner/other`, `--repo`, `--repo=`) or prints another repository's URL, because another repository's number would close this card with it — the HOST is part of it, so `github.example/owner/local` opens nothing here while a bare `owner/repo` compares on owner and name alone, and a `--repo=` inside a quoted argument is text, not an override: the origin is read beside the identity, and a checkout whose origin cannot be read compares nothing and keeps its number. Accepted: a swap you make DURING the `gh pr create` run itself, before its result arrives, cannot be detected — the capture decides from the board as read when the result arrives — so `p` stays the way to correct a card before it is closed, and `reopen` is what takes a closed card back.

**Sending.** `x` moves the task to `In progress` under the current session and dispatches the deep brief with `sendUserMessage`, in one step; if the agent refuses it the task goes back to backlog. What it dispatches is NOT the bare card (S3-S6, S11): the claim tag, a blank line, the task's own text — the title, a blank line and the description, or the title alone when there is no description (S6) — byte for byte as `agentPrompt` renders it (its trim included), then one `---` rule and the deep brief `lib/tasks/tasks-brief.ts` owns, taken from `pi-better`'s "Depth" prompt (Felix Rieseberg, *How to be more ambitious*). That instruction is deliberately SHORT — about a dozen lines — and says only what the receiving orchestrator does not already know. It ORDERS the exploration to be delegated, as the first action, to the read-only explorer subagent (S4); it hands that explorer Felix's four questions — what a top professional would do that the proposal does not ask for, the rawest material with `path:line` instead of the summary, the specific methods and tools, and what other than the agent or the person would show the result is right (S5) — and it closes in one sentence: settle the open questions with you, write the ODD of the proposal from what the exploration found, and start working on it — a card marked as one that must create its issue reads `…from what it found, create the related issue and start working on it.` there, and every other card dispatches its closing paragraph BYTE-IDENTICAL to the one it dispatched before the mark existed (S4). That prose is not code any more: it is TWO files on disk, one per language — `assets/prompts/tasks/tasks-brief.es.md`, the Spanish default, and `assets/prompts/tasks/tasks-brief.md` for English — each read at load the way the worktree and identity rules are, each with one `{{issue}}` placeholder (the comma the sentence always carried for an unmarked card, that language's clause for a marked one) and a short inline fallback in its own language that still orders the delegation when the file cannot be read (S5). Which one a send carries is decided AT the dispatch from the language document the title rule shows, so the panel's send and a later `/tasks <text>` can never speak two languages; a language the caller names wins, and a missing or unusable file never mixes the two (S10). It names no subagent, tool, path, ODD format, reason or plan, because the orchestrator already has its own rules for delegating, for how an ODD is shaped and where it lives, and for how work starts, and a sentence that restates one is padding a weaker model obeys literally (L16); the text also never calls the proposal a task. The card's issue never travels at all (S6, L3): the dispatched text has no issue section, no marker and no heading in front of the card's text — the tag above already names the card, and a heading that named it again would state the task twice — so the issue lives in the panel, the receiving session never reads it, and only the create mark S4 names changes a byte of the brief; it still belongs to a session that knows no board, no column and no card. The panel's own reason — `x` already moved the card to `In progress`, and an issue is assignable only in a BACKLOG card's edit form — stays HERE, in this document, and never reaches the prompt. Nothing about the claim changes: the tag is still the first line, and everything below it is free text. A task another session already took is never sent twice, because the write reads the fresh journal first. A BUSY agent is not supported (D22): `x` on a `Backlog` card while the agent is not idle does NOTHING to the board — no claim, no journal record, no queued follow-up, no editor access — and says one line, `tasks: the agent is busy; press x again when it finishes`. The card stays in `Backlog` with no owner, and the same key works once the agent finishes.

**`/tasks <text>` is the command's second form (S9, L4).** It dispatches that text, one `---` rule and the same brief — the person's own words as they were given, trimmed once at their edges — and nothing of the board: no task is created, and the prompt carries no claim tag, no card number and no issue mark, so no journal record is written. It is the optimized instruction around a text that is not a card, in the language in effect at that instant, and its closing sentence carries the plain comma an unmarked card gets, because there is no card to mark.

**Nothing is ever written to your input**, so nothing has to be compared or cleared: no draft, no whitespace or tab normalization, no paste counting, and your editor is yours alone.

**Every prompt the board sends carries its claim, and the claim is checked when the text is CONSUMED.** The first line is one ASCII tag — `[tasks #<id> - claim <startedAt>-<first 8 characters of the owner session>]` — then a blank line and the text the Sending paragraph describes. That text can come back to you as ordinary editor text (a restored draft, a resumed sender), so the board decides nothing on the way OUT: it decides at the host's `input` event, which fires before a turn starts and which the host awaits, so a handler's `{ action: "handled" }` really stops the turn. There the journal is read again, and the text starts a turn only while that card exists, is in progress, is owned by this EXACT session and its `startedAt` is the tag's. The hook is minimal: it acts ONLY on a text whose first characters are a claim tag, and it decides that text WHOLE — let through once, or swallowed with ONE warning naming the card (`#3 is no longer in progress under this session, so the text was not sent`, `#3 was already sent to the agent, so it was not sent again`). It never rewrites a message, never splits it into blocks, never drops a line and never returns a transformed text, so a tag quoted inside prose, in a Markdown code fence, after an instruction or in the middle of a line is your text and passes byte for byte. One claim reaches this session's agent at most once, that memory leaves only when the card leaves `In progress` or is deleted, and a stale older tag never erases the current claim's record. That memory is a process global keyed by the PARSED claim (numeric id, numeric `startedAt`, owner prefix), never by the tag text: it survives a `/reload` of the extension because it lives outside the reloaded modules and is lost only when the whole process ends, and another spelling of one claim (`#01` for `#1`, a padded `startedAt`) is not a second delivery. A journal that cannot be read fails CLOSED for a tag-prefixed text with its cause, while every other text always passes: the hook writes nothing to the journal.

**A deleted session.** The panel reads the host's session list in the background — once, and only a successful, non-empty answer counts. A done task whose session no longer exists simply loses it (the PR stays). A task still in progress whose session is gone RETURNS TO `Backlog`, with its session and its start cleared, so nothing sits orphaned; a session that has not sent a message yet has no session file, so this waits five minutes after the task was started, and until then the card's session cell reads `ses: ⚠ no session`. Only the exact `{id, sessionId, status, startedAt}` a listing started from is touched, together with the instant that snapshot was read, so a slow answer never releases an owner, a column, or a send another session (or the same one) made meanwhile; the five minutes are judged on the snapshot's own start and instant, so a listing slower than the grace never ages a send it read fresh. A task owned by an ancestor is never re-pointed to the forked session on open, and the fork acts on that card's forward actions only: since S15 it may also move the card by hand (any session may, after the confirmation), but it never becomes its owner, and a paused sender's text is refused when it is consumed because the claim it names is no longer the card's.

A journal with a line that does not fold is refused with one line and left untouched. Invariant 33 holds the rules and `tests/tasks/tasks-*.test.ts` pin them.

## The image generation command: `/image-generation`

One command, and its entry screen has exactly TWO focusable rows — `External providers` and
`Local models` — each of which opens its own list. The old flat list made the two section HEADINGS
focusable; they are headings no more. It is a COMMAND and not a tool (invariant 3): nothing here adds
a name the agent can call, and what it changes about the image tool is WHICH provider that tool
dispatches through and which model each provider sends, never a new surface. It registers inside the
shell API gate and outside every module switch, beside the login and the tool.

**The panel is the one `/warp` draws (T27).** `lib/image-generation/picker-view.ts` is a pure
component — `state + key -> new state/effect`, `render(width) -> lines` — mounted through
`ctx.ui.custom` in the INPUT SLOT, with no options object: a rounded frame whose bold title is the
panel's name alone on the entry screen (`Image generation`) and counts only what its own list holds
on each list (`Image generation · 4 providers`, `Image generation · 4 local models`), then TWO dim
header lines, a blank row, the list with the focused row on the theme's selection band, a blank row,
and the legend with bold keys and muted labels. Above every screen the two header lines are the
SELECTED PROVIDER and the SELECTED MODEL: `provider: codex · project` /
`model: gpt-6-astra · global`, `provider: codex · global`, `provider: local · global` /
`model: Stable Diffusion 1.5 · global` (the local model's label) or `provider: none` / `model: none`.
Each suffix names the DOCUMENT that supplies that half's own value (S31a, S7): `· project` for the
project value, `· global` for the global one, and
no suffix when the resolver picked the value itself (`resolved`), nothing is selected (`none`) or the
model is the provider's own default, which no document holds. A local selection is ONE document for
both halves, so its model half names that same scope.
Both lines are resolved with the same `selection.resolveSelection` call the tool makes, from Pi's
local readiness reads, the two stored scopes, the installed local models and this build's runtime
binding, so the header can never disagree with what a call would use. The view truncates with an
ellipsis rather than wrapping, never draws a line wider than the width it is given, uses no emoji and
marks focus with `▸` as well as the theme band, so state is never carried by colour alone.

**The keys, per screen.** The entry screen: `↑↓ move · enter open · esc close`. The external list:
`↑↓ move · enter model · d global · s project · esc back`. The local list:
`↑↓ move · enter install/remove · d global · s project · esc back`. `enter` on an external provider
opens its model list — and, since S31b, only when that provider is READY; on one that is not, it
closes the panel and hands the person to Pi's own `/login` (see the hand-off below). `enter` on a
local row that is installed runs its removal; one that is not installed opens the install question as
a page of this same panel (S1) — title `Image generation · Install <label>?`, the facts as rows,
`enter install · esc back`, and `esc` returns to the list at the row it asked about — so the download
starts in that frame and never from a dialog drawn behind it; a host with no `ctx.ui.custom` has no
page to draw it in, so its install question stays the host's own confirmation. `d` makes the focused
entry the GLOBAL default provider and
`s` the PROJECT one, each only when it is ready (external) or installed with the runtime binding
present (local); `s` is no longer a model key. A successful `d`/`s` confirms with one line naming
the scope — `Image provider: <id> · saved in Pi's global image settings.` or `... project ...`.
Otherwise `lib/image-generation/selection.ts`'s `canSelect` sentence is posted as ONE line in the
chat (`OpenAI is not connected or installed, so it cannot be the image provider.`, `Stable
Diffusion 1.5 is not installed, so it cannot be the image provider.`) and nothing is written. An
untrusted or unwritable project is its own fixed sentence — `This project is not trusted by Pi, so
the image provider cannot be saved for it: use d for the global default or trust the project first.`
— with nothing written to either document. A host with no `ctx.ui.custom` gets the same two levels
through `ctx.ui.select`, with one explicit `Use as image provider: <label>` row per provider (`d`'s
global capability), `Back` and `Cancel`, and the same login hand-off; only a host with no `select`
either answers the one fixed picker failure sentence.

**Two scopes, and the project wins (S31a).** `d` writes `provider` into Pi's GLOBAL document,
`<agent dir>/settings.json`; `s` writes it into the PROJECT one, `<cwd>/.pi/settings.json`, and the
project document is read and written only when Pi reports the project trusted. A generation resolves
the SELECTED provider in this order: the project value while it is ready (external) or installed
(local); else the global value under the same condition; else the resolver's own choice — the first
ready external in roster order, then the first installed local model; else nothing. A provider that
becomes ready later never takes over a stored one. When the resolver has to REPLACE a stored value
that stopped being ready, the replacement is written to the document that held the dead value
(project replaced -> project, global replaced -> global, nothing stored -> global), so it happens
once and not on every call; a failed or refused write never blocks generation. The block is READ from
those two documents first: a key a document holds is the one that wins, project over global, and Pi's
own `pi.getSettings()` snapshot supplies only the keys no document holds — and stands alone for a
host whose documents cannot be read. The order is deliberate: the documents are what
`/image-generation` writes, while the snapshot can still answer the value a pick has just replaced.
With a stale snapshot, then, the stored `background` and `outputFormat` a call omits follow the
documents too, and an explicit per-call option still beats both.

**The login hand-off (S31b).** Pi 1.8 handles `/login` in the terminal before any extension can see
it, exposes no function that starts a login and no function that stores a credential, so this
package cannot call one. Instead, `enter` on an external provider that is NOT ready closes the
panel, prefills the editor with `/login <id>` through `ctx.ui.setEditorText`, SUBMITS it for the
person and posts ONE notice — `Codex (ChatGPT subscription) is not connected: opening /login
codex-images.` Pi's own login for that provider opens without a key pressed. The submit is one
synthetic Enter pushed into the terminal's input on the next tick, after the host restored the
editor the panel was mounted over, and it is sent only while the editor still holds exactly the
command written here — a draft typed meanwhile is never submitted — and only on a real terminal: a
piped or RPC session reads that same stream as protocol lines, so nothing is pushed there. The ids are the Pi provider ids
the roster already carries: `codex` -> `codex-images` (the image login this package registers),
`openai` -> `openai`, `google` -> `google`, `openrouter` -> `openrouter`. A host without
`setEditorText` gets a notice that names the command to type, and nothing is submitted. The package
never writes a credential, never runs the login itself and never calls a Pi private module.

**The external list is the roster.** Every provider Pi knows is listed with its readiness —
`ready`, `no key`, `no login`, `unconfigured` — and the model in effect for it: the stored one
(`current: <id>`) when it belongs to that provider, otherwise that provider's own default
(`default: <id>`). One reader answers that status for the panel, the header, `canSelect`, the
resolver and the tool (S32): a credential EXISTS when Pi's `getProviderAuthStatus(id)` reports
`configured: true` and a `source` among the six the host's own `AuthStatus` declares — `stored`,
`runtime`, `environment`, `fallback`, `models_json_key`, `models_json_command` (the older
`env`/`command`/`api-key`/`oauth` spellings stay accepted as the same facts) — and whether it is an
OAuth login is the separate `isUsingOAuth({ provider: id })`, falling back to the fixed rule per
provider kind when the host cannot answer it. `codex` comes first and is the ChatGPT subscription,
NOT `openai`: it carries no image model of its own, so its readiness is an OAuth login's on either
`codex-images` or `openai-codex` (`no login` when neither is), and its list is the ROUTING ids Pi's
catalog reports for `openai-codex`, never a hardcoded list. The three key providers are `ready` on a
configured non-OAuth credential and `no key` otherwise — a plan-sharing OAuth login among them, since
it carries no images — and `unconfigured` is a registry that cannot answer at all. Its default
is the astra id (`gpt-6-astra`, the routing model the subscription transport asks for when a caller
names none) when Pi lists it, else the newest listed by id version, else the session's own
`openai-codex` model. `openai` then offers the `gpt-image` family, `google` the Gemini image ids and
`openrouter` whatever image models Pi lists for it. A provider that is not ready is SHOWN with its
reason, and `enter` on it is the S31b login hand-off rather than a model list; `d`/`s` on it are
refused with the `canSelect` sentence.

**No effort step (S10).** A model pick is the whole choice: no effort values are offered after it, no
level is stored, and none is shown in the header, in a provider row, in a model list, in the tool's
answer line or in the image card. A `<provider>Effort` a document already holds is an unknown key —
never read, never written and never removed — so a document keeps it exactly as its owner left it.

**The chosen model is written to the document the selected provider lives in, one key at a time, and
per provider (S2, S7).** A model pick goes through `settings.writeImageSetting` — the byte-preserving
single-key splice — into the `imageGeneration` block of that document: the PROJECT one,
`<cwd>/.pi/settings.json`, while the header reads `provider: … · project`, else Pi's global settings
document, `<agent dir>/settings.json` — so a model chosen for the project stays the project's even
when it names the same id the global selection names. Choosing a model writes THAT
provider's own key — `codexModel`, `openaiModel`, `googleModel` or `openrouterModel`, the bare model
id — so choosing a model for one provider never
touches another provider's model and never changes the selected provider; the notification still
names the pick provider-qualified (`openai:gpt-image-1-mini`) so a person reads the same spelling the
tool reports. The SELECTED provider is the one key that has two scopes (S31a): `d` writes it to that
same global document and `s` to `<cwd>/.pi/settings.json`. Nothing is reserialized:
neighbouring keys, indentation, escapes and line endings stay byte-identical, and a document this
command cannot splice is refused instead of rewritten. A pick is one write and collects nothing else,
so cancelling at the model prompt writes nothing at all.

**The pre-T26 `model` still works, and nothing has to be re-picked.** A document holding the older
single `model` (`<provider>:<model>`) is read as exactly that provider's model
(`settings.selectedProvider`, `modelForProvider`), and it keeps
selecting that provider until a newer key says otherwise. The old key is never rewritten or dropped:
a read never writes, and the first new pick adds that provider's own key instead of replacing
anything.

**The local list is the catalog.** Every entry of `lib/image-generation/local/catalog.ts`
is a row, and the rows come in FOCUS RUNS (S9): the focus with the most entries first as one run,
every other focus after it as its own run — a tie keeps the order the focuses first appear in — and
the catalog's own order inside each run — so today's list is the three `general` models in catalog
order and Pixel Art XL last. A row states what the model is FOR first, then its label, its installed
state and its size:
`local · pixel art · Pixel Art XL (SDXL + LoRA) · not installed · 170.5 MB + base 6.94 GB`. The
focus is one of `general`, `pixel-art`, `game-assets` and `brand`, and a focus no entry carries is
simply not shown — no model is invented to fill one. The size column states what an install would
download NOW: the components that are not already present, and, for a preset, the base it needs when
that base is not installed yet (the base alone is never downloaded twice). After an install the row
reads `installed` with the bytes on disk.

**The list is four entries, and every one of them can generate (S34).** T34 trimmed the catalog to
what the runtime can really run, so nothing is offered that would install gigabytes and then fail:

- `sd15` — Stable Diffusion 1.5, ONE 4.27 GB safetensors checkpoint, focus `general`, CreativeML
  OpenRAIL-M. The smallest general model, and the only entry with a measured CPU figure (~9.3
  s/iteration at 512×512 on an i5-12400).
- `sdxl-base-1.0` — SDXL Base 1.0, ONE 6.94 GB checkpoint, focus `general`, CreativeML
  OpenRAIL++-M. The 1024 px base, and the checkpoint the pixel-art preset reuses.
- `pixel-art-xl` — Pixel Art XL, ONE 170.5 MB LoRA that `requires` `sdxl-base-1.0`, focus `pixel-art`,
  CreativeML OpenRAIL-M. The direction preset: the 6.94 GB base is downloaded once and every preset
  on it reuses that file.
- `z-image-turbo` — Z-Image-Turbo, THREE files (a 3.68 GB Q4_0 diffusion GGUF, its 335 MB VAE and its
  2.50 GB Qwen3-4B text encoder), focus `general`, Apache-2.0. The multipart entry, and the one the
  diffusion + VAE + LLM roles are exercised on.

The five that were dropped, with the reason each was dropped:

- `sd-turbo` — non-commercial, 512 px, and superseded by `z-image-turbo`.
- `flux1-schnell-q4` and `flux1-dev-q4` — diffusion-only: a FLUX GGUF carries no VAE, no CLIP-L and
  no T5XXL, so neither entry can generate and neither could be completed by what the catalog names.
- `flux-2dhd-pixel-art` and `flux1-dev-lora-logo-design` — LoRA presets that `require` the dropped
  `flux1-dev-q4`, and inherit its non-commercial licence.

The focus `brand` is therefore empty, and the rule above applies: the row is simply not drawn. NO
shipped entry carries a non-commercial licence any more. Re-adding FLUX means ONE complete base
entry first — diffusion + VAE + CLIP-L + T5XXL — and then its presets, in that order; a preset alone
is never enough. The catalog itself states the same reasons, so the record survives in the data.

**An entry is a list of FILES, plus the entries it reuses (S33b).** `components` is what the binding
loads: each component states the binding ROLE it fills (`checkpoint` → `modelPath`, `diffusion` →
`diffusionModelPath`, `vae`, `clip-l`, `clip-g`, `t5xxl`, `llm`, and `lora` → `generateImage`'s
`loras`), its published file name, its own `source`, its EXACT published byte count and its own
SHA-256 — both read from the publisher's own metadata (`size` and `lfs.oid` of that one file) and
not measured here, so a shipped component's install is decided by the digest (`check: 'hash'`) and
the size window is never its only guard. `requires` names other entries whose files it reuses: a
LoRA preset owns only its adapter and requires its base checkpoint entry, so the 6.94 GB SDXL base is
downloaded once and used by every preset on it. A single-file entry is a one-component entry, and
its component's `file` is the very name it always had on disk, so an install from before this shape
is still seen as installed. Amount the load-time validation: unique ids, a known focus, a known
role, a plain (never nested) and unique file name, an `https` source, a positive byte count and a
64-hex digest on every component, and a `requires` list that resolves with no cycle — a broken
catalog is a `TypeError` at load, not a surprise mid-install. A not-installed row asks first, on its
own page of this panel (S1): `Download:` the sum of the missing components, `Base: <label> ·
already installed` or `Base: <label> · <n> downloaded with it` for a preset, one `File: <name>
(<size>)` line per file it will fetch, the memory requirement stated as `estimated, not a measured
minimum`, the format(s), the family, the
focus and the licence, plus `Commercial use: not allowed; this licence is NON-COMMERCIAL.` when the
licence is one, and — when the native runtime binding does not resolve — exactly one more line,
`Runtime: missing · installs with the model` (S35); its whole footer is `enter install · esc back`, and
only that answer runs the transport in the same frame, offering ONE
cancel path (`Escape`) that installs nothing. An installed row is removed after a confirmation naming
every file the entry OWNS and its size (`File: <name>`, `Size: <bytes>`) — a preset's base files
belong to the base entry and are not touched — and a removal is refused while another INSTALLED
entry requires it, with one fixed sentence: **<label> is needed by <other label>: remove that first.**

**The runtime is a native npm package, and the first local install is where it becomes visible
(S35).** Local generation needs `stable-diffusion-cpp-node-api` 0.15.0, an in-process N-API binding of
stable-diffusion.cpp with PREBUILT binaries for linux-x64, linux-arm64, win32-x64, darwin-x64 and
darwin-arm64 — so Node 18 or newer is the whole requirement on any of them, and no compiler and no
distro package is needed. It is NOT a dependency of this package: the root manifest still names no
`dependencies` at all, and nothing is written into it. The runtime lives beside Pi's own files, in
`<agent dir>/npm` — the agent directory `PI_CODING_AGENT_DIR` names, else `~/.pi/agent`, the same one
the settings document is read from. When the confirmation says the runtime is missing, confirming
installs it ONCE, before a byte of weights: one `execFile` with a fixed argv and NO shell — `npm` on
POSIX, `npm.cmd` on Windows, and then `install --prefix <agent dir>/npm
stable-diffusion-cpp-node-api@0.15.0 --no-audit --no-fund --loglevel error --ignore-scripts` — bounded
at 120 seconds, with its output captured and never printed — no raw npm output, no stack and no path
of the child's ever reaches a person. That argv is not this module's own: it lives in
`lib/shared/sd-binding.ts`, spelled once for the image slice and for the binding the local `video` options
install, and changing the prefix is the person's decision alone. `--ignore-scripts` is there
because this pinned, prebuilt binding needs no lifecycle script, while an npm config that enforces
an install-script allowlist (`strict-allow-scripts=true`) would otherwise refuse the install
outright. The binding is then probed AGAIN, and only a binding that now resolves lets the model
download start. If npm is absent (`ENOENT`), the install fails, or the binding still does not
resolve, nothing is downloaded and the entry stays not installed, with ONE fixed sentence naming
the remedy and the exact command: **The local image runtime could not be installed, so no model
was downloaded: run `npm install --prefix <agent dir>/npm stable-diffusion-cpp-node-api@0.15.0
--ignore-scripts` and try
again.** A cancelled confirmation installs neither the runtime nor the model, and a build whose
binding already resolves never runs the installer at all.

**The install is ONE HTTPS download per missing component, and it is the store's transport.**
`lib/image-generation/local/download.ts` moves the bytes into each component's `.partial` file — the
registered command hands it the platform `fetch` unless a suite injects its own transport — and it
makes ONE attempt per component, never a retry, asking with `Range: bytes=<size>-` from the bytes
already on disk and APPENDING each chunk as it arrives, so a multi-gigabyte model is never held in
memory. A cancel REMOVES NOTHING: every byte received is a valid prefix, which is what makes the
next install resume. The bound is the size the catalog states plus the store's own 2% window
(`SIZE_TOLERANCE`), so the transport never writes a byte the store would refuse and never truncates
a legitimate file down to a rounded figure; a declared length past that cap is refused before any
file is created (`The model source declares more bytes than the catalog states; nothing was
downloaded.`), and a stream that grows past it is stopped (`The download grew past the size the
catalog states, so it was stopped.`). Only an `https:` source is fetched, and the URL and host come
from the COMPONENT the request names in the catalog — a caller-supplied `source` is never read, and a
file name the catalog does not state for that entry is refused before any request exists (`Refused:
the catalog states no such file for that model.`): a non-`https` scheme is `Refused: that model
source is not an https URL.`, a foreign host `Refused: that model source is not the host the catalog
names.`, and a redirect is never followed (`The model source answered with a redirect; nothing was
downloaded.`) — with ONE narrow exception, because every shipped model needs it. Every entry here
is a Hugging Face LFS/Xet file, and the Hub answers `resolve/` with an HTTPS 302 to its operator
CDN: measured on the five original entries, all five answered 302 to `us.aws.cdn.hf.co`, whose own
answer was 200 — or 206 for a resumed `Range` — and never a second redirect. A component whose own
`source` is `https://huggingface.co` AND that states a pinned `sha256` may therefore reach at most
TWO explicit redirects, each one an `https:` URL with no userinfo, no nondefault port and an EXACT
hostname pinned in `lib/image-generation/local/download.ts` from the publisher's own `https://huggingface.co/.well-known/
meta.json` (`cdnDomains` and `lfsDomains`, minus the two bare `s3.<region>.amazonaws.com` LFS
buckets, whose hostnames every AWS customer shares). That list is copied, never fetched at runtime,
no wildcard or sibling domain matches, and the redirect is followed by this module rather than by
`fetch` (`redirect: 'manual'`), which is kept for every request including the hop; a `fetch` that
followed a redirect on its own is refused. Every other entry — no digest, another publisher, a
digest that is not a whole SHA-256 — keeps the closed policy for every redirect, and the hop is
never retried. Each hop's answer is checked BEFORE the next request is made: a destination outside
the pinned set, a plain-`http` one, one with userinfo or a nondefault port and an unreadable or
missing `Location` are all `The model source redirected somewhere this download never follows;
nothing was downloaded.`; a destination already visited is `The model source redirected in a loop;
nothing was downloaded.`; and a third redirect is `The model source redirected more often than this
download follows; nothing was downloaded.` The signed `Location` — a bearer for that one object — is
never formatted into a message, a code or a progress event, and the request carries nothing but the
`Range` the partial needs: no credential, cookie, referer or other header.

**Three answers exist for a resumed download that cannot continue.** A source that answers the
`Range` request with the whole file would append it a second time, so it is refused with `The
source did not resume the partial download, so nothing was written.`; a body shorter than the
length it declared is `The download ended before the size the source declared, so it was stopped.`;
and a `.partial` already past the cap is never extended (`The partial download is already larger
than the catalog states; nothing was written.`). The abort is honoured at every await, so a stalled
source wakes at once. With neither an injected transport nor a platform `fetch` there is nothing to
download with, and the install answers `image-generation cannot download that model: this build has no
download transport. Nothing was downloaded.`

**The panel itself shows the download while it runs (T36).** The install runs INSIDE the mounted panel — `enter` on a local row confirms and then downloads without the frame ever going away — so while the bytes arrive a progress BLOCK is drawn in that same frame, between the list and the legend: one line for the phase and one for the bar, for example

```
↓ SDXL Base 1.0 · 2.31 GB of 6.94 GB · 33%
████████░░░░░░░░░░░░░░░░ 33%
```

The first line names the component being fetched — the catalog entry that owns the file, so a preset's base reads as that base — its own bytes, and, when the install fetches more than one file and the set's total is known, the whole set's received/total and percentage. The bar is 24 cells, filled in the theme's `accent` role and empty in `dim`, the shape gentle-shell's own voice download draws. The phase words are the three the store and its transport really enter and nothing else: `downloading` (with the `↓` mark) while bytes arrive, `verifying` while the downloaded file's SHA-256 is checked, and `publishing` while the `.partial` takes the entry's name, each printed after the bytes — `SDXL Base 1.0 · 4096 B of 12288 B · 33% · verifying` — with the bar holding the bytes that really are on disk rather than a 100% nothing has verified yet. A source that declared no length gets bytes and NO percentage and no bar (`↓ <label> · <n> downloaded`), never an invented denominator. While the block is up the legend is the one key that works, `esc cancel`, and that key aborts the download from the panel exactly as `Escape` at the terminal does; the block disappears on every ending — installed, refused, failed or cancelled — because the view clears it when the install settles and the command mounts the panel again with the ground read fresh, so the row comes back reading `installed` with its bytes on disk or still `not installed`. A redraw per progress tick only replaces the block's state: it re-reads no ground, re-probes no runtime and re-lists no model, and the panel is never remounted for one. The block is drawn through the view's own frame, so it truncates with an ellipsis, never wraps and never exceeds the width the panel was given at 80 or 120 columns, and it uses no emoji. A host with no `ctx.ui.custom` has no panel to draw it in, so its install keeps the footer status line alone.

**The footer reports bytes, and a percentage only when there is a total.** The line is
`image-generation: downloading <label> <percent>%` when a total is known — the length the source
declares, or the catalog's stated size before the first byte arrives — and
`image-generation: downloading <label> <n> downloaded` when `percentOf` has none to divide by, so a
source that declares no length never gets a percentage made up for it. The digest stays the STORE's
check and never the transport's: a completed download whose bytes are not the one the entry's
`sha256` names is refused with `The downloaded file is not the one the catalog states (sha256);
nothing was installed.`, and the `.partial` is left exactly as it is, so the next install resumes
it.

**Every failure is one fixed sentence**, with no raw path, OS message or stack. A cancelled download
says `The download was cancelled; nothing was installed.`; a settings write that cannot happen says
`The choice could not be saved in Pi's image settings document.`, or — for a write into the project
document — `This project is not trusted by Pi, so the image provider cannot be saved for it: use d
for the global default or trust the project first.`; the local store's own fixed
sentences are reused as they are, `The download did not finish, so nothing was installed.` included.
`/image-generation` takes no argument: what it reports, it reports through the picker.

The one image tool uses what this command selected: the provider it stored in the scope that wins
(the project document over the global one), and the model stored for that provider — the pick is not
inert, and the command and the tool agree on one spelling. That model is what the tool's own
answer names in its first line, `image_generate · <model> · <mime> · <bytes>`: no thinking level is
printed, because none is stored or sent (S10). A provider
this build cannot dispatch is never selected, and the tool never swaps it for another one. When a
stored provider stops being ready the tool falls back to the other scope and then to the resolver,
and writes the replacement into the document that held the dead value — once, not on every call.

## The image tool: `image_generate`

One tool, one skill. `image_generate` is a SURFACE, so it registers inside the shell
API gate like every other one, and outside the module switches: it is there with `Worktrees+`,
`Skills+` and `Codegraph+` off. Its login is Pi's OWN `/login` menu entry, never a command of this
package: the extension registers the auth-only `codex-images` provider from one `session_start`
handler, and only when `ctx.modelRegistry.getProvider` shows that id is absent — a factory
`registerProvider` is queued and applied blind in Pi 1.8, so the factory writes the tool only — and
the ChatGPT/Codex account login Pi already stores
(`openai-codex`) serves as the fallback — so a host with no lifecycle or provider API, a refused
registration, or one whose `codex-images` id another extension or a composed provider already owns,
keeps the tool (invariant 3). Nothing is ever unregistered. No command, no
`/login` of our own and no second account.

**The schema names no provider and no model (S16).** `prompt` is required, a string, at most 32,000
characters; `saveDir` is optional and, when
given, is the non-empty path of the directory to save the original in; `background`
(`transparent` | `opaque` | `auto`) and `outputFormat` (`png` | `jpeg` | `webp`) are optional and
override the settings block's keys of the same names; `referencedImagePaths` is optional, one to five
local png, jpeg or webp paths (at most 20 MiB each and 50 MiB together, relative paths resolved against
the call's cwd, the format read from the bytes), and it is declared for every provider because the
schema is fixed at registration — the route decides per call. The subscription (the Responses body
carries each image as an `input_image` data URL after the prompt), the `openai` images wire
(multipart `/images/edits`) and an openrouter model that accepts image input read them; google and a
local model do not, and a call that names a reference there is refused with **image_generate cannot
use reference images on this provider: only the ChatGPT subscription, the `openai` images wire and an
openrouter model that accepts image input can; choose one with /image-generation. Nothing was sent.**
It is refused, never ignored, because a generation without the image would still spend quota. A path
that is missing, not a regular file or not one of the three formats, and a size over the bounds, are
refused with their own fixed sentences before a directory or a request exists. `seed` and `size` are
optional and belong to the
LOCAL route alone: `seed` is an integer from 0 to 4294967295, and `size` one of the sizes the selected
local model states. There is no step-count parameter: the catalog entry decides it per model. Those
seven are the ONLY parameters:
the schema declares `additionalProperties: false`, and the tool re-checks the key set when it runs,
so a request carrying `quality`, `count`/`n`, an aspect ratio or any other key is refused
before a directory or an adapter is touched, with the fixed sentence **image_generate takes only
`prompt`, `saveDir`, `background`, `outputFormat` and `referencedImagePaths`, and `seed` and `size` for a local model;
it has no quality, count, aspect-ratio or provider control.** A call that carries `model` is refused with its own sentence,
**image_generate has no `model` option: the image provider is the one selected in /image-generation, and
its stored model is what a call sends. Nothing was sent.** — the provider cannot be chosen per call
at all. The
rejected value is
never echoed and never silently dropped. A generation option on a route that cannot apply it does NOT
stop the call: the image is generated, and the answer carries the line
**ignored: `seed` — <model> produces the image and takes no such value; `seed` applies only to a local
model.** (one clause per option, `and` when both came) plus `details.ignored`, so a value that was
not applied is never reported as if it had been. The schema
and the description are fixed when the tool
registers — no per-turn
refresh, no model listing tool, no status command and no background probe. Registration makes
exactly one read: one `require` in a `try` that asks whether the local runtime binding resolves. No
CLI and no proxy exists in this build. A `saveDir` that is not a
non-empty string is refused with **image_generate takes `saveDir` as a non-empty string: omit it to
save under Pi's generated-images directory, or name the directory to save in.**

**Two output options, dispatched only where the route can really honour them (T32, S30).**
`background` and `outputFormat` override the settings block's keys of the same names — the per-call
parameter wins, the stored value is used when the call omits it, and the default (`auto`, `png`) only
when neither names one — and ONE capability table decides what each route may do with them:
`lib/image-generation/providers/index.ts`'s `ROUTE_CAPABILITIES` / `capabilitiesFor`.

| route | `transparent` | `opaque` / `auto` | `png` | `jpeg` | `webp` |
| --- | --- | --- | --- | --- | --- |
| `codex` (ChatGPT subscription) | accepted, sent, png or webp only | accepted, sent | accepted, sent | accepted, sent | accepted, sent |
| `openai` (images wire) | accepted, sent, png or webp only | accepted, sent | accepted, sent | accepted, sent | accepted, sent |
| `google` | refused | accepted, not sent | accepted | refused | refused |
| `openrouter` | refused | accepted, not sent | accepted | refused | refused |
| `local:<id>` | refused | accepted, not sent | accepted | refused | refused |

`transparent` is refused on a route without native alpha with the one sentence that names the remedy,
**image_generate cannot make a transparent background on this provider: generate on a flat key colour
(default #FF00FF) with `background` omitted and run scripts/key_to_alpha.py from the image-generation
skill. Nothing was sent.**, and with jpeg anywhere with **image_generate cannot put a transparent
background in a jpeg: use png or webp. Nothing was sent.** An `outputFormat` a route cannot produce is
refused with **image_generate cannot produce <format> on this provider: it returns png. Nothing was
sent.** (`<format>` is the word the call asked for: `jpeg` or `webp`), because this build has no image
encoder and adds no dependency: it converts nothing and relabels nothing. A value outside either
enum is refused before anything runs with **image_generate takes `background` as transparent, opaque
or auto. Nothing was sent.** and **image_generate takes `outputFormat` as png, jpeg or webp. Nothing
was sent.** Every one of these checks runs before the deadline, the destination and the request, so a
refused option sends nothing, spends no quota, writes no settings and opens no directory; no route is
ever swapped to one that could do it. `opaque` and `auto` are accepted everywhere and are simply not
sent on a route whose wire has no such option (Google, OpenRouter and a local model are opaque
whatever is asked), while on the subscription the two travel in the Responses `image_generation` tool
declaration (`{ type, output_format, background }`) and on the openai wire as `output_format` /
`background`.

**The provider is resolved once per call, and the choice sticks (S15).**
`lib/image-generation/selection.ts` owns the rule, and it is pure over two injected inputs: the readiness of each external
provider, read LOCALLY from Pi's registry (`getProviderAuthStatus` plus the separate `isUsingOAuth`,
never `getProviderAuth`), and the installed local models plus whether the runtime binding resolves. In order: the STORED provider
while it is still ready or installed; otherwise the first READY external in roster order (`codex`,
`openai`, `google`, `openrouter`); otherwise the first INSTALLED local model; otherwise nothing. A
provider that becomes ready LATER never takes over a stored one, so the person's choice survives
another login. `codex` is ready when either of its two logins is configured as an OAuth login — the
image login `codex-images` or the account login `openai-codex` — because both serve that route; a
stored credential Pi reports as `configured: false` does not resolve and is `no login`, never ready. The resolved
provider is PERSISTED as the block's `provider` key, and only when it changed; a document that cannot
be written never blocks generation, it simply resolves the same provider again next call. Nothing is
persisted for a request that is refused for another reason, and a failure never switches provider
inside one call. `canSelect(entryId, { registry, locals })` is the same check S18's `d` key needs:
`ok`, or one fixed sentence — **<label> is not connected or installed, so it cannot be the image
provider.**, and **<model label> is not installed, so it cannot be the image provider.** for a local
entry.

**Local models are among the resolved candidates, and only the ones this build can really run.**
`lib/image-generation/local/runtime.ts` owns ONE local generation through an INJECTED binding — the
N-API bindings of stable-diffusion.cpp, aligned to the npm package **`stable-diffusion-cpp-node-api`
0.15.0**, whose name `BINDING_MODULE` holds and which is NEVER a dependency of `package.json`.
`probeBinding()` is one `require` in a `try`, so a build without it has
no local model at all: a `local:<id>` candidate exists only when that binding resolves AND
`lib/image-generation/local/store.ts` lists the model as installed, in catalog order, and a stored local provider that is
no longer installed is simply not a candidate. The
binding's real shape, read from its published types rather than guessed, is
`StableDiffusionContext.create({ modelPath, signal })` resolving a context (an asynchronous load, on a
background thread), `context.generateImage({ prompt, negativePrompt, width, height, sampleParams: {
 sampleSteps }, seed, signal })` resolving an ARRAY of `{ width, height, channel, data }` with RAW
interleaved RGB(A) pixels, `context.abort()` and `context.close()` — and `close()` is always called,
so no loaded model outlives one call. Nothing else of it is read, and no native error message ever
reaches an answer.

**Two things that binding cannot express are stated, not pretended.** It answers raw pixels and ships
no encoder, so the PNG is encoded in `lib/image-generation/local/runtime.ts` with Node's own `node:zlib` — eight-bit RGB or RGBA,
filter 0 per scanline, default deflate level, no timestamp — which is what makes the file a function
of the pixels alone. Its progress callback is PROCESS-GLOBAL (`setProgressCallback`), not a per-call
argument, so a local generation reports no progress instead of taking over the host's callback. The
seed, the size and the step count ARE per-call options of that API, so the three tool parameters reach
the sampler exactly as given, and nothing is refused for want of them.

**Determinism is the contract.** The runtime always runs with an explicit seed: an integer the
caller supplies is passed
through exactly as given — `0` included — and an omitted one is derived ONCE (`crypto.randomInt`,
never a rounded or silently defaulted value) and echoed in the answer — the result carries
`details.seed` and the line
`seed: <n> — the same prompt, size and seed reproduce this image.` The same prompt, size, seed and
catalog entry therefore produce identical bytes, and a different seed produces different ones. The
size and the step count come from the catalog entry's own `sizes` and `steps` when a call names
neither; they are never borrowed from another family, and the step count is the entry's alone.

**The entry says what the binding loads, and how it generates (S33b).** The context is created from
the entry's components BY ROLE — a base checkpoint as `modelPath`, a standalone diffusion GGUF as
`diffusionModelPath`, and `vaePath`, `clipLPath`, `clipGPath`, `t5xxlPath` and `llmPath` for the
separate files, all resolved through the store's own listing of the entry's whole closure, so a
preset also carries its base's file. Its LoRA files are not context options: they travel to the
generation call as `loras: [{ path, multiplier }]`, with the multiplier the entry states (the model
card's own recommended scale where it publishes one). The entry's trigger words or prompt prefix are
prepended to the prompt EXACTLY once — a prompt that already starts with them is left alone — and its
own `guidance` (the binding's `sampleParams.guidance.txtCfg`, documented as the "Text guidance scale
(CFG)") and `sampler` (`sampleParams.sampleMethod`) ride with the step count, so a call that names
none of them gets what that entry's documentation recommends instead of another family's figure. Each
of those values is a published model card's or an sd.cpp doc example, marked as such in the catalog;
a value no document states is `null` and the binding's own default applies. The tool's `size` and
`seed` still win over every default, with the validation above. Nothing about the rest of
the runtime changed: the context is closed after every image, the seed handling, the PNG encoding and
the cancellation path are the same.

**Validation runs before the binding is touched, and every refusal names what that model accepts.**
The runtime is asked only after the request passed, and each of these is one fixed sentence:

- a size the entry cannot render: **The <label> local model renders <sizes>; that size cannot be
  rendered, so nothing was generated.**
- steps outside the entry's range: **The <label> local model takes `steps` as an integer from <min>
  to <max>; that value was not generated.**
- a seed that is not an integer from 0 to 4294967295: **The local runtime takes `seed` as an integer
  from 0 to 4294967295; nothing was generated.**
- a blank prompt: **The local runtime needs a nonblank prompt; nothing was generated.**

Nothing is loaded and no directory is created for any of them. A model the store does not list answers `That local model is not installed,
so nothing was generated; install it with /image-generation and retry.`, and a stored `local:<id>` that is
not installed — or a build whose runtime binding does not resolve — is not even a candidate, so the
call answers the no-provider sentence instead of claiming a local image.

**One attempt, one stop path, and the subscription route's own rules.** A binding that throws, or
answers nothing usable, is ONE fixed sentence — `The local runtime did not return a usable image;
nothing was saved and nothing is retried.` — and is never called a second time. A cancel calls the
context's own `abort()` once, stops waiting, releases the context, and answers the tool's own
cancellation sentence with
nothing left on disk. The destination, the exclusive reservation, the no-overwrite rule and the
bounded PNG header check are the SAME code the subscription route runs, so `saveDir`, the session
folder and the `no-session` fallback behave identically; the runtime returns PNG bytes and the tool
still refuses anything the header check rejects. A local generation is bound by `LOCAL_DEADLINE_MS`
(900,000 ms) rather than the network routes' 180,000 ms, because the catalog's measured figure is
about 9.3 s per iteration at 512x512 — around 280 s for 30 steps on an i5-12400 — and a timeout saves
nothing and retries nothing.

**The login is Pi's, and it is resolved only on invocation.** `image_generate` reads the login Pi's
own `/login` menu holds: this package registers ONE auth-only provider, `codex-images`, displayed as
`Codex Images (ChatGPT subscription)`, whose only useful surface is its OAuth login — it declares no
chat model and its streaming entry points throw, so a chat request can never be served with these
credentials. Pi 1.8 queues a factory `registerProvider` and applies it blind, and `ExtensionAPI` has
no registry to check, so the factory writes the TOOL only and ONE `session_start` handler registers
the provider, synchronously, after `ctx.modelRegistry.getProvider("codex-images")` shows that id is
absent. A composed provider or another extension's registration is left exactly as it is, and a
lookup that cannot establish absence (throwing, no `getProvider`, no registry) registers nothing
rather than guess. Nothing is ever unregistered: `pi.unregisterProvider` removes another extension's
entry without an owner check, so this package never calls it. Registration is fail-closed and
independent of the tool: a host with no lifecycle or provider API, a refused registration, or an id
someone else already serves still gets the tool, and the resolver asks the REGISTRY for that id, so
either registrant serves it. This is one registration per session and not a transaction — nothing
here claims atomicity, and a third-party write that lands later is beyond this package's control.

The resolution is closed and runs when the tool is invoked: `codex-images` first, and
the ChatGPT/Codex account login Pi already stores (`openai-codex`) ONLY when the first holds no
credential at all. A login that is present but unusable — another source such as an API key, a blank
access token, a token with no `https://api.openai.com/auth` → `chatgpt_account_id` claim — is a
refusal **before dispatch**, not a reason to read the second one: nothing here switches accounts after
a failure, retries, re-resolves after a rejection, or uses the chat login, an API key or an `openai`
plan-sharing token. A login Pi reports but cannot resolve answers as a login to renew.

**The prompt is sent verbatim.** It is not trimmed, translated, shortened or re-worded. A blank
one is refused with `image_generate needs a prompt: pass the user's request in "prompt".`; one over
the cap is refused before anything else runs with `image_generate takes at most 32000 characters in
"prompt"; this one has 32001.` — and neither opens a directory or spends quota.

**One deadline covers everything.** The whole call — login resolution, request and body — has
180,000 ms. A call that runs out, or whose caller aborts, answers `image_generate timed out after
180000 ms, the login included; nothing was saved and nothing is retried.` or `image_generate was
cancelled before it finished; nothing was saved and nothing is retried.`, aborts the transport and
leaves no file behind.

**The default destination is Pi's own generated-images directory, scoped by session.** The original
lands in `<agent dir>/generated-images/<session id>/`, where the agent dir is `PI_CODING_AGENT_DIR`
when it is set and `~/.pi/agent` otherwise, and the session id is the host's own
(`ctx.sessionManager.getSessionId()`), reduced to one path segment so a scope can never hold a
separator or climb out of the generated-images directory. The file therefore survives the session
and is findable, and it is never a temporary OS file. Pi reporting no usable session id is the ONE
fallback: a single `no-session` folder under the same directory, and the answer says so. The
optional `saveDir` per-call directory wins over that default — an absolute path, or one resolved
against the call's cwd, with no `~` expansion — so an asset can be put inside the project; a call
that names a directory is saved there or refused, never quietly saved somewhere else. A call that
saves into the repository's OWN `art/staging` — the skill's drafts directory — or anything below it
also makes sure that repository's `.gitignore` ignores the directory (S5), before the image exists,
so the drafts stay local in the primary checkout and in a worktree of it alike. An exception the file
already carves for one draft — any `!` line naming a path inside `art/staging` — is left exactly as it
is: the entry is not appended over it, so a file the person excepted never becomes ignored. Without
such an exception the answer is git's own when git can be asked (four probes: a root-level and a
nested draft, in two formats, all of which a rule about the directory ignores and a rule about one
extension does not), and otherwise the text rule the skill's scripts fall back to: the LAST line
naming the directory decides, in any of the four spellings `art/staging/`, `art/staging`,
`art/staging/*` and `art/staging/**`, or as a glob that matches the directory, so a later
`!art/staging/` cancels the entry and protects nothing, and a rule naming one draft file is a
different rule that says nothing about the directory. A directory outside any repository and a
`.gitignore` that cannot be read or written are silence — this never fails the save and never adds a
sentence to the answer — and nothing already in the file is touched, the entry being appended after
a newline.

**The storage is reserved before the request, and every storage step is one sanitized refusal.**
The tool creates the destination directory (mode `0700`; a tree that already holds earlier
originals of this session is created and never replaced), reserves 8 MiB in it under the original's
own generated name, and only then sends the request. Creating that directory and reserving in it
are the same kind of step: a directory that cannot be created — a permission refusal, a file in the
way, a full disk — and a failed reservation both answer
`image generation could not reserve space for the image (ENOSPC). Nothing was sent, so no quota was
used.` — with the ERRNO CODE the OS reported and never its message, and with no error text, stack or
`TypeError` reaching the caller. A refused request never creates anything: the destination is
composed only after validation and the resolved provider have been settled, so a refused prompt, a
resolved provider, `saveDir`, a generation option the chosen route cannot take, or
login leaves the file system untouched. The cleanup removes only the placeholder THIS call created
and never the directory, so the session folder and a directory the caller named keep every image
they already hold, and a name that is already taken is refused instead of overwritten. A write that
fails after the image already arrived is its own truthful sentence,
`image generation could not keep the image it received (EIO). Nothing is saved and nothing is
retried.`, because a request WAS made. A failure that happens AFTER the file landed — a verification
that cannot settle, or a cleanup that cannot remove it — never denies the file: the answer says
`image generation could not verify the image it saved (EIO). The file was kept at <absolute path>:
check it before using it. Nothing is retried.` What decides the wording is what is really on disk
once cleanup has run, so no answer claims a file was discarded when it was kept. Nothing is ever
retried — one call, one request.

**Acceptance is a bounded header check, not a decode.** The bytes must be the format the call asked
for: for `png` the PNG signature, a 13-byte `IHDR` as the first chunk and dimensions of 1 to 16,384
pixels a side; for `jpeg` the start-of-image marker it opens with and the end-of-image marker it
closes with; for `webp` the RIFF container, the `WEBP` form type, a first image chunk and a declared
size the body really holds. On the two routes that can choose the format, bytes that are not that
format are refused rather than relabelled — **image_generation could not confirm an image: the bytes
are not a WebP this tool accepts: …** — and on the three that cannot (Google, OpenRouter, a local
model) the bytes decide: a jpeg that came back is saved as a `.jpg` with `image/jpeg`. The tool does not decode, re-encode or re-compress an image, and it makes no claim about pixels it never read; the
structural check — exactly one image with `IHDR`, `IDAT` and `IEND` — belongs to the transport. The
8 MiB it holds is its DISPLAY AND STORAGE cap; because the transport's own default is 32 MiB, the
tool forwards its lower bound as the request's `limits`, so nothing is downloaded only to be
refused here. Anything outside those bounds is `image generation could not confirm an image: …`,
the placeholder is removed, and the MIME is never claimed for bytes that do not carry it.

**The result is the image and its original.** The answer carries the text whose first line is
`image_generate · <model> · <mime> · <bytes>`, then the
`saved: <absolute path>` line, then the line
that says where the file really lives —
`The original is saved at that path and is never overwritten. It lives in Pi's generated-images
directory, in this session's own folder; pass "saveDir" to save it somewhere else.` — then the image
itself as `{ type: "image", mimeType, data }` in the format the bytes really are (`image/png`,
`image/jpeg` or `image/webp`), and details `{ path, mimeType, model, bytes, background, outputFormat,
alpha }` (plus `seed` on the local route). `background` is the value that was used, `outputFormat` the
format the file really is, and `alpha` the header read described below. The absolute path is always
the real one: a call that named a directory reads `It lives in
the directory this call named in "saveDir".`, and the no-session fallback reads `Pi reported no
session id, so it lives in Pi's generated-images directory under one shared folder; …`. The basename
is generated — `image-<YYYYMMDD>T<HHMMSS>-<8 hex>.png` (`.jpg` or `.webp` when the file is one) — and
the file is never overwritten: a second request takes its own name in the same folder.

**A requested transparency is answered by the saved header, never by the prompt (T32, S24).**
`lib/image-generation/alpha.ts` is pure, synchronous and dependency free, and reads only the HEADER of
the bytes the tool saved: a PNG is `present` for colour type 4 or 6 or when a `tRNS` chunk precedes
the pixel data, `absent` for colour type 0, 2 or 3 without it; a WebP is `present` when a `VP8X`
chunk's alpha flag (0x10) is set or a lossless `VP8L` says `alpha_is_used`, `absent` for `VP8X`
without it and for a plain lossy `VP8 `; a JPEG is always `absent`; anything unreadable, truncated or
of unknown shape is `unverified`, and no input makes it throw. When `background: 'transparent'` was
requested and the file comes back `absent`, the image is still SAVED and returned — it cost a request
— and the text carries **The file has no alpha channel although a transparent background was
requested; run scripts/asset_report.py before using it.** beside the path. When the header says
`present`, the text says only **The header of this file carries an alpha channel; only
scripts/asset_report.py can prove that a pixel is actually transparent.** A header proves that a
CHANNEL EXISTS, never that a pixel is transparent: fully opaque RGBA is `present` too, which is
exactly why the pixels stay the script's to measure and the tool never claims transparency.

**Failures are different sentences, and none carries a secret.** The tool reads only a fixed code
or an HTTP status off an adapter failure — never its message, name or body — and answers with its OWN
line, so every class the design requires stays distinguishable (S20), told apart by status or code
alone:

- no provider configured: **image_generate has no image provider configured: connect one with /login
  or add an API key in Pi, or install a local model with /image-generation. Nothing was sent.**
- the SELECTED provider lost its login or its key, in the roster's own words: **The selected image
  provider <id> has no key; add Pi's <id> API key and retry. Nothing was sent.**, the same sentence
  for a missing login and for an unconfigured provider;
- an expired or rejected subscription or key (401/403): **image generation was rejected. Run /login
  codex-images again and retry; no other billing is used.** for the subscription — or the same line
  naming `/login openai-codex` when the account login is the one that was sent — and **image
  generation was rejected by the <id> image provider; check that provider's credential in Pi.
  Nothing was saved and nothing is retried.** for an external one;
- an exhausted quota or rate limit (429, which is also Gemini's own `RESOURCE_EXHAUSTED`): **image
  generation hit an exhausted quota or a rate limit at the image provider. Nothing was saved and
  nothing is retried.**;
- a model the provider does not know: the roster's own **The <id> image provider does not offer that
  model; it offers …** before the send, and **The image provider does not know the model stored for
  it: choose another model with /image-generation. Nothing was saved and nothing is retried.** for a 404
  after it;
- a generation nobody can confirm (the indeterminate class): **image generation could not confirm an
  image. Nothing was saved and nothing is retried.**

No failure ever switches provider inside one call: the provider is resolved once, before anything is
sent. A login that has to be renewed and a token that identifies no subscription
account (`account_missing`) each get their own re-login line too — `image generation needs its image
login renewed. Run /login codex-images again and retry; no other billing is used.` for the image
login, `image generation needs the account login renewed. Run /login openai-codex again and retry;
no other billing is used.` for the
stored account login, and `image generation cannot use the stored token: it carries no subscription
account. …` — and the account case is refused **before dispatch**: never labelled a missing login,
never attributed to a provider, and never routed to another account. Every login sentence names ONLY
the remedy its state can reach: the image login when it is present but unusable or was rejected, and
the account login when the image login is absent and THAT one is the one that failed; with neither
login present there is no ready provider, so the answer is the no-provider sentence above. No other
billing. No token, header, URL or raw body is ever printed.

**The skill.** `skills/image-generation/SKILL.md` ships with the package through `pi.skills` and is a
ROUTER: the activation contract, the hard rules that hold for any raster image, a decision table that
sends each request to the one reference that owns it, the ten gated steps, and the output contract. The
six kind references are `game-assets.md`, `brand-assets.md`, `web-assets.md`, `icon-families.md`,
`product-and-marketing.md` and `illustration-and-story.md`, with `project-art-bible.md`,
`alpha-and-formats.md` and `reproducibility.md` beside them; a kind-specific command belongs to the
reference that owns it, and one row of the table still sends work OUT of this skill: a mark, icon or
favicon built from paths is code plus the design skill's logo workflow, never image generation. The
design file is the one in the paragraph below — `subjects[]` for a project that is not a game, the game
sections optional. Recording is kind-neutral (S40): `scripts/asset_manifest.py record` requires real
transparency only with `--require-alpha`, an opaque asset records without it, and that entry carries
`alpha_required: false` with no alpha verdict, so "not required" is never read as "passed".

**The project design file (S38).** `skills/image-generation/assets/art-bible.schema.json` pins
`art/art-bible.json`: `version`, `revisions`, `concept`, `style`, `technical` and `locks` are
required, and the asset-bearing lists are `characters[]`, `environments[]` and `subjects[]`, of
which at least one must be present — `scripts/art_bible.py validate` refuses a document that
carries none with one error. The game-only `architecture` and `animation` blocks are optional, so
a brand, web, icon or product project validates with `subjects[]` alone. A subject carries `id`,
`kind` (`brand`, `product`, `icon-family`, `web-surface` or `scene`) and `brief`, plus the optional
`palette`, `shape`, `materials`, `required_views`, `hero_ref` and `identity_recap`; ids are unique
across all three lists, a `hero_ref` no file answers is a warning and an error with `--strict`, and
`art_bible.py prompt --asset <id>` resolves a subject exactly as it resolves a character: ASSET is
`<id> (<kind>)`, SUBJECT is the `brief` plus `shape`/`materials` and `identity_recap` when they are
present, and no block is invented for a field the subject lacks. `art-bible.template.json` is the
game example and `art-bible.template-brand.json` the icon-family one; both validate.

## The video command: `/video-generation`

One command and FOUR sections, in this order, from the closed catalog of
`lib/video-generation/sections.ts` (invariant 3). It is a command and not a tool: what it changes is
the VALUE both video tools resolve, never a new operation, and it registers inside the shell API
gate and outside every module switch, beside the tools. An option's ID is the stored value, so the
row a person chooses IS what Pi's own settings document keeps.

| Section | Options, in this order | `ready` when |
| --- | --- | --- |
| `video` | `pexels`, `pixabay`, `wan21-t2v-1.3b-q4`, `wan22-ti2v-5b-q3`, `wan22-ti2v-5b-q4`, `wan22-ti2v-5b-q8` | a stock source's API key is stored in Pi's own `/login`; a local entry is ready only when the shared binding is installed at the pinned version, the graphics backend is usable and every component file is in `<agent dir>/video/models/wan/` |
| `tts` | `piper`, `azure`, `elevenlabs`, `google` | a `piper` engine answers (this package's install, `piper` on `PATH`, or the `python3 -m piper_tts` module) and at least one voice is installed, or that service's key is stored. `/video-generation` installs both on `linux-x64`, `linux-armv7l`, `linux-arm64` and `win32-x64`; elsewhere it detects what the host has and offers `uv tool install piper-tts` (or `pipx`, or `pip` on Windows), each with `https://pypi.org/simple` named in the argv so the index is the one this slice trusts and not whatever a machine's pip configuration points at |
| `music` | `freesound`, `Local synth` | `Freesound`'s token is stored; `Local synth` needs nothing |
| `engine` | `ffmpeg`, `hyperframes` | `ffmpeg` and `ffprobe` are on `PATH`; `HyperFrames` also needs Node 22 and `npx` |

**The keys, per level.** The section list is the first level and a section is the second:

| Level | Legend |
| --- | --- |
| the section list | `↑↓ move · enter open · esc close` |
| a section | `↑↓ move · enter install/configure · d global · s project · esc back` |

`esc` goes BACK one level and closes the panel only at the section list (`lib/video-generation/command.ts`,
the two `LEGENDS`).

**The saved defaults are header lines above the list (S21).** Every section gets one, naming the
stored option ID exactly as the catalog spells it and the document that holds it — `video: pexels ·
project`, `tts: piper · global`, `music: synth · global`, `engine: ffmpeg · global`, and `video: not
chosen` while nothing is stored — and inside a section the header states that section's own value.
The scope suffix comes from `settings.readVideoSettingScopes`, which reads the two documents on
their own instead of trusting the merge: the project value wins when both hold the key, and a host
that cannot read them states the value with no suffix rather than a guessed one. Because the header
carries the default, no row repeats it: a row states the option and its state — `ready`, `no key`,
`not installed` or `unconfigured` — and nothing else, except a local `video` row, which adds its
download size and one fit word (`fits`, `may not fit`, `not checked`) against the detected card. ONE
read-only GPU line sits under the section headers, drawn by `describeGpu`: the vendor (and the name
sysfs states), the memory in GiB and the backend, with `CUDA not offered` beside it for an NVIDIA
card.

**The panel is mounted before anything is probed.** The first frame is painted from the settings
already in hand, and only then does one pass ask every option and the card at once, repainting as
answers arrive, so a probe that never answers costs a row its word and never costs the panel its
frame. A host without `ctx.ui.custom` gets Pi's own `select` with the same two levels and the whole
pass before its first prompt.

**`enter` does what the row needs, and a refusal is never silent.** On a local option that is not
installed it opens ONE confirmation (the engine command, the binding, the model files, the
licence, the destination and the free space that install needs); on the `engine: hyperframes` row it
names the exact command it will run, `npx --yes hyperframes@0.7.17 doctor --json`, states that the
install needs Node 22 or newer and `ffmpeg`, says it writes into the npx cache and not into the
project, and only then runs it and re-probes that one row; on an API option with no key it prefills
Pi's own `/login <provider id>` (`/login video-pexels`, `/login video-google`, …) in the editor and
submits it, then says nothing at all — the person sees the login panel open and the row already read
`no key` (S18, L14) — and a host with no editor keeps the shipped sentence naming the command; on a
ready option it says the two ways to make it the default. Every refusal an `enter` raises is BOTH the
chat notice and one line under the list, so a refusal can never look like nothing happened. The
panel's probes are asked in `offline` mode: the `HyperFrames` doctor is asked with `--no-install`,
because a panel must not download a package while it opens.

**The panel never repeats a fact (S26).** Each fact appears once in the view: a state on a row is
not restated in a header, a footer, a notice or a sentence; no line describes an action the person
can see (opening `/login`, closing the panel, moving between levels); a notification is only for
something the view cannot say or for a fact that must outlive the panel (a failure that leaves
nothing behind, a cancellation); and a refusal names the CAUSE or the next action, never the state
the row already shows. The same law covers the footer: only keys that work at that level, with no
prose about what the level is.

**The two keys are the person's choice.** `d` writes the option as the GLOBAL default, into the
`videoGeneration` block of Pi's own `<agent dir>/settings.json`; `s` writes this PROJECT's default
into `<cwd>/.pi/settings.json`, and only while Pi trusts the project — an untrusted project is
refused and nothing is written. No default that is not `ready` is written: `d` or `s` on one answers
one fixed sentence naming the option and its state. The block holds one key per section (`video`,
`tts`, `music`, `engine`), and each write is the byte-preserving single-value splice of
`lib/video-generation/settings.ts`: neighbouring keys, indentation, escapes and line endings stay
byte-identical, and a document that cannot be spliced is refused instead of rewritten. `esc` closes
with nothing written, and a save posts a notice only where there is no panel to move the header line.

**The first run is the same rule the tools use.** When a section has no stored choice, the FIRST
ready option in catalog order becomes the global default, once, and when nothing is ready nothing is
written — that is `resolve.preflight` run once as the picker opens, and a render never writes. A
stored choice that is not ready is never replaced by another option: the section reports it with its
state and its remedy sentence instead.

## The video tools: `video_assets` and `video_compose`

Two tools and one skill. Both register inside the shell API gate like every other surface and
outside the module switches, so they are there with `Worktrees+`, `Skills+` and `Codegraph+` off.
None of their operations takes a provider, an engine or an option: a caller that passes one is
REFUSED by name, so a model can never pick a provider the person did not. The effective option of a
section is the project's stored choice, else the global one, else the first ready one
(`lib/video-generation/resolve.ts`).

**`video_assets` — thirteen operations.** `preflight`, `status`, `artifact_write`, `artifact_read`,
`stock_search`, `stock_fetch`, `narrate`, `music_search`, `music_fetch`, `music_synthesize`,
`file_import`, `video_generate` and `publish_package`. A synthesized bed keeps the request that made it: `music_synthesize` is byte-identical for the same cuts, duration, mood, tempo and seed, so its entry carries the seed, the mood and the tempo it really rendered with (defaults included, `1` and `120`), the answer prints them once, and asking again with them gives the same digest. It
writes the four documents a person edits before pixels exist (`plan`, `script`, `scene_plan`,
`timeline`), and the tool itself writes `assets`, `render` and `publish`, retrieves stock and music, imports a file of the person's own, generates a local clip,
narrates the script and records every media file it
obtained in the production's `assets.json`. `preflight` takes an optional `sections` list (default
all four) and answers `{ok, sections:[{section, option, state, remedy}]}`: `ok` is false when any
asked section has no ready option, every `remedy` is the fixed sentence naming that section and
`/video-generation`, and the report itself is never an error — it only reports, it reaches no
network and it installs nothing.

**The early refusal is the point.** Every operation that does work — everything but `preflight`,
`status`, `artifact_read` and `file_import` — first re-checks ONLY its own section (`video` for the
two stock operations and for `video_generate`, `tts` for narration, `music` for the three music
operations) and, when that section is
not ready, answers that remedy sentence VERBATIM and does nothing else: no handler, no child
process, no fetch, no file. A missing option therefore can never surface in a later phase. `file_import`
checks no section at all, so a file of the person's own works under whatever `video` option is
configured. Two pairs are exclusive — the two music sources (the search and the fetch need
`Freesound`, the synthesizer needs `Local synth`) and the pixel source (stock refuses under a local
Wan entry, and `video_generate` refuses under stock) — and a mismatch is one fixed sentence naming
the section, the configured option and `/video-generation`.

**`file_import` brings in ONE file of the person's own.** It takes `path`, resolves it to an
absolute path BEFORE any child sees it, so a name beginning with `-` can never be read as an option,
and it refuses rather than copies: a path that is not there, that is not a regular readable file (a
directory, a device, a socket, a FIFO, or a link that does not lead to one), one past the 64 MiB
bound of a single import, or one whose `ffprobe` read finds no picture and no video stream. Each
refusal is ONE fixed sentence and names no path of the person's. The file keeps the last segment of
its path as its name, with control characters removed and its length bounded, is copied into the
production's `assets/` with its SHA-256, and is recorded with `source: supplied`, its size and what
the probe measured (a still reports its picture size, a clip its duration); no licence, author or
provider is claimed, because the rights are the person's. A still enters as `image`, a clip as
`video`, and only the still is what `from_asset` accepts. The answer carries ONE `fit:` line, and `details.fit`, saying how the picture meets the frame the production's `plan` names: `fits`, `upscaled <factor> times` (and `and padded` when the shape differs too), `padded`, or `not checked` when there is no plan, no known frame or no picture size. The render fits a picture INSIDE the frame, so the factor is the SMALLER of the two ratios and a picture taller than the frame is shrunk and padded, not enlarged; the verdict is recomputed on every answer and is never stored in the asset. Every resample of a still in the render carries `flags=lanczos`, chosen by a PSNR and SSIM measurement on synthetic interface text, so a render made before this version produces different bytes from one made after it.

**`video_generate` makes ONE clip with the installed local model.** Parameters: `prompt` (required),
`seed` (0 to 4294967295; one is drawn and reported when absent), `seconds` (default 5), `size` (one
of the entry's own presets, `<width>x<height>`; the first one when absent), `from_asset` (the id of a
still this production recorded, for an entry that lists the image task) and `confirm`. It takes NO
model parameter: the `video` section's option IS the model, and the option id names the entry.

- A call without `confirm: true` answers the `confirmation_required` code and one fixed
  confirmation naming the model, the frame count, the size and that the run is slow, plus the
  determinism line. Nothing is loaded, generated or remembered, so the flag is the whole approval.
- The model takes a frame COUNT, not seconds: `seconds` is converted with the entry's own frame rate,
  snapped to the documented frame shape `4k+1`, and refused — never rounded — outside `5` frames to
  that entry's cap. Both sides of `size` are snapped to multiples of 16.
- The frames come back as raw RGB and reach `ffmpeg` through ONE temporary raw file, never stdin: the
  runner's `input` carries a string to the child, and a pixel buffer is not one. The argv is fixed
  (`-f rawvideo -pix_fmt rgb24 -s … -r …`, then H.264 `yuv420p` with the `bitexact` flags) and the
  encode is bounded at 60 s plus one second per frame. The frames and the clip live in a temporary
  directory that is removed afterwards.
- The clip is recorded with `source: generated`, its digest, the model id, the binding version, the
  backend, the seed the run really used, the prompt, the frames, the size, the frame rate, the
  duration `ffprobe` measured and the picture size — and no licence and no author, because nobody
  licensed it to the person.
- `determinism: seeded` is stated on the answer, in `details`, on the recorded asset and in the
  confirmation, with ONE sentence: the same seed, prompt, size, frame count and model files ask for
  the same clip, and the bytes are not promised identical, because a different driver, backend or
  binding version can change the pixels. The word is never `deterministic`.
- A cancellation is the caller's signal: the context's own `abort()` stops the run in flight, the
  child is killed, the temporary directory goes, and NOTHING is recorded. No failure is retried.

**What is not verified, and says so where the figure appears.** The binding's own API document states
no frame rate and no duration, so these are expectations and not measurements: the per-entry rate
(`24` a second for the three 5B entries, `16` for the 1.3B one), the size presets and the frame caps
`lib/video-generation/generate.ts` carries, the 5-second default, `flowShift: 5`, and the option name an image-to-video
call sets for its first frame. No real generation has run here — no model is installed on this
machine — so speed, quality and working memory are unmeasured and are never claimed, and a real
clip is what would correct any of those figures. The macOS and Windows install paths are unverified
too, because only linux-x64 was measured.

**`publish_package` turns the render into one hand-off folder per target.** It takes no parameter: it reads `render`, `publish` and the shape from `timeline`, and writes `<slug>/publish/<target>/` with the render copied, `metadata.json` (sorted keys, no clock, no path), `description.txt`, and `tags.txt`, `chapters.txt` and `thumbnail.json` only when the `publish` artifact carries them. It never uploads, never schedules and never deletes the render. The `publish` artifact is the last of the seven and carries `targets`, `title` and `description`, plus optional `tags`, `chapters`, `thumbnail` and `notes`.

| Target | Shapes it takes | Captions | Chapters | Title | Duration cap |
| --- | --- | --- | --- | --- | --- |
| `youtube` | all four | no | from 60 s up | 100 | the profile's |
| `youtube-shorts`, `tiktok`, `reels` | `9:16` | yes | no | 100 | 180 s |
| `linkedin` | `16:9`, `1:1` | no | no | 100 | the profile's |
| `trailer` | `16:9`, `21:9` | no | no | 100 | none declared |
| `generic` | all four | no | no | 100 | the profile's |

Three refusals are worth knowing before a call. A target that does not take the render's own shape is refused naming the shape it takes, and with more than one target the sentence says it is a second production, because nothing here crops or re-frames. A render longer than the target's cap is refused with the cap. And a `youtube` piece of a minute or more with no chapter list is refused: the 60-second threshold is this package's own, so a short clip is never blocked for chapters it does not need, and `metadata.json` records which requirements were checked (`captions_required`, `chapters_required`). A target's current upload limits are the platform's to state: the package enforces the shape, the title and the cap it knows, and claims nothing else.

**`video_compose` — two operations.** `render {slug, html?}` composes the timeline the production
already holds, and `probe {slug, file}` answers the duration and the picture size of one file in its
`assets/` or `renders/`, read through `ffprobe`. `render` asks the `engine` section's preflight
first and needs `ffmpeg` as well, because `ffmpeg` is the encoder and the muxer in both engines;
`probe` needs `ffmpeg` alone. The `ffmpeg` engine is deterministic — the same timeline and the same
input bytes produce the same output bytes — and takes no `html`. `HyperFrames` is reached through
`npx` with a fixed argv and a bounded timeout, REQUIRES `html`, never guarantees the same bytes
twice (the result declares its determinism instead of implying one), and a missing Node or package
is refused with a structured blocker naming it: there is no fallback to `ffmpeg` anywhere. Nothing
of a render survives except `renders/final.mp4` and the `render.json` that describes the file that
really landed.

**Where the files go.** The project keeps what a person edits and ships, the agent directory keeps
what is heavy and can be fetched again (`lib/video-generation/roots.ts` is the one place these are
decided):

```text
<project>/.pi/video/<slug>/plan.json        what the production is for
<project>/.pi/video/<slug>/script.json      what is said, in order
<project>/.pi/video/<slug>/scene_plan.json  what is on screen, in order
<project>/.pi/video/<slug>/assets.json      what was retrieved, with provenance and a digest
<project>/.pi/video/<slug>/timeline.json    the cut the compose phase reads
<project>/.pi/video/<slug>/render.json      the picture an engine wrote
<project>/.pi/video/<slug>/assets/          the media this production recorded
<project>/.pi/video/<slug>/renders/         the output an engine wrote
<agent dir>/video/cache                     fetched and generated media, by SHA-256
<agent dir>/video/models                    the installed local voice and its binary
<agent dir>/video/models/wan                the Wan model files, each once, with its digest
```

The `slug` is ONE path segment — lowercase letters, digits, dashes and dots — and every read and
write checks the resolved path again, so no caller-supplied string climbs out of the root. A
workspace write validates the document first, refuses an existing file unless the caller asked to
replace it, and lands through a same-directory temporary file renamed into place. `assets.json`
names each cached file by SHA-256 beside its source and its licence, and a cached file that has gone
missing is fetched again from that recorded source and verified — the cache path itself is never
part of what a caller sees.

**The six logins are Pi's, and none is a command of this package.** The extension registers six
auth-only providers from ONE `session_start` handler, with the host's `ctx.modelRegistry` handed on
so an id another extension already serves is left exactly as it is, and a lookup that cannot
establish absence registers nothing rather than guess. Each is a Pi `/login` entry:

| `/login` entry | Display name | What it unlocks |
| --- | --- | --- |
| `video-pexels` | `Pexels (stock video)` | the two stock operations for `Pexels` |
| `video-pixabay` | `Pixabay (stock video)` | the two stock operations for `Pixabay` |
| `video-freesound` | `Freesound (royalty-free music)` | `music_search` and `music_fetch` |
| `video-azure` | `Azure (text to speech)` | `narrate` through `Azure` |
| `video-elevenlabs` | `ElevenLabs (text to speech)` | `narrate` through `ElevenLabs` |
| `video-google` | `Google (text to speech)` | `narrate` through `Google` |

A key is resolved through the host's registry only when an operation runs, only from THAT service's
own provider id, and only as a stored API key: never an OAuth credential, never a key from the
environment, never another provider's. The Azure credential is one string, `<region>:<key>`. This
package stores no key, echoes none, logs none, and offers no fallback to another service: a missing
key is the section's own sentence naming `/video-generation` and nothing else happens.

**`google` is Cloud Text-to-Speech, and its voice check runs before a request is made.** One
synchronous `POST https://texttospeech.googleapis.com/v1/text:synthesize` — the host is FIXED in
`lib/video-generation/google-tts.ts`, the key travels in the `x-goog-api-key` header and never in the
URL, and a redirect is refused instead of followed — with `{input: {text}, voice: {languageCode,
name}, audioConfig: {audioEncoding: 'MP3'}}` and an answer whose `audioContent` is BASE64 audio bytes.
MP3 is the one encoding the pipeline already accepts, and the pieces of a split section are joined by
byte concatenation, so ONE section stays the ONE cache entry the narration contract states.

- A voice name is `<language>-<family>-<variant>` (`en-US-Standard-A`, `es-US-Chirp3-HD-Aoede`), and
  only a family with a free monthly allowance is accepted: `Standard` and `WaveNet` 4 million
  characters each, `Neural2`, `Studio`, `Polyglot` and `Chirp3-HD` 1 million each, one allowance per
  family and no shared pool.
- `Gemini TTS` and the instant custom voices have NO free allowance, so both are refused with ONE
  fixed sentence that names the family and lists the ones that do, and any other family is refused
  the same way. Nothing is spent on a refused family.
- Google accepts at most 5,000 BYTES of input per request, SSML tags counted, so a longer section is
  split at sentence boundaries in UTF-8 — never inside a word — and a single sentence past the limit
  is refused whole with its own sentence rather than cut.
- The provenance records the voice, its family, the characters narrated and that family's allowance
  note, and the voice and family travel through `lib/video-generation/redact.ts` first because they are the caller's own
  text.
- What the reference documents but this repository could not EXECUTE (no network and no service
  account here): the endpoint, the `x-goog-api-key` header, the `MP3`/`LINEAR16` encoding names and
  the voice-name pattern. `LINEAR16` is refused by construction. The voice list endpoint is where a
  name would be validated against the live catalog; this module validates the documented shape only.

**The local `video` options are a pool of four Wan entries over nine files.** Each entry is three
components — the diffusion model, the `umt5` text encoder and the VAE — and two entries that share a
file share its row, so the encoder and the VAE are stored once whatever else is installed
(`lib/video-generation/wan/catalog.ts` is the data, `lib/video-generation/wan/store.ts` the store):

| Option id | Tasks | Components | Download |
| --- | --- | --- | --- |
| `wan21-t2v-1.3b-q4` | text to video | 3 | 4.94 GB |
| `wan22-ti2v-5b-q3` | text and image to video | 3 | 6.56 GB |
| `wan22-ti2v-5b-q4` | text and image to video | 3 | 8.50 GB (the entry the picker starts from) |
| `wan22-ti2v-5b-q8` | text and image to video | 3 | 12.85 GB |

Every row states the exact byte count it is verified against and the publisher's own SHA-256
(`digestSource: published`; no row of this pool is a digest this project measured), and one licence:
`Apache-2.0`, DECLARED on each model card and repeated by the catalog, not audited here. An entry
also states a memory note, and that note is an ESTIMATE — a lower bound, the sum of its own three
files — never a measurement of what a generation needs; nothing here claims speed, quality or memory.
The picker compares that sum with the detected video memory and prints `fits`, `may not fit` or `not
checked`.

**It is installed in three layers, detect first and install only what is missing.**

1. **Vulkan: detect only.** `detectGpu` reads the vendor from sysfs and the loader and driver from
their usual paths; `detectVulkan` turns that into one sentence naming what is missing and telling the
person to install the Vulkan loader and the driver for that GPU from their distribution. This package
installs no system package and names no package manager, so a missing loader or driver is a REFUSAL
and not an install.
2. **The binding, when it is missing.** `stable-diffusion-cpp-node-api@0.15.0` is installed with the
argv of `lib/shared/sd-binding.ts` — `install --prefix <agent dir>/npm … --ignore-scripts`, bounded at 120 s
— after a confirmation naming the package, the version, the registry, the exact command and, on
linux-x64 only, the unpacked size measured there (about 95 MB). As with the image slice, `npm`'s exit
code is not the promise: the binding is re-detected afterwards and a missing, wrong-version or
unparsable-manifest result is a refusal, so no model is fetched on a claim.
3. **The model files.** `lib/video-generation/wan/download.ts` skips what the store already verifies, checks the free disk
BEFORE the first request (the bytes still owed plus five percent) and refuses with one sentence
naming the need and the availability in GiB, downloads one component at a time over ONE total
progress bar for the entry, verifies each against its published size and SHA-256 before renaming it
into place, and keeps what it already verified when a download is cancelled. There is NO byte-range
resume here: a cancelled component starts again from zero next time (`<file>.part` is never read as
an installed file), and only verified components are skipped.

**The binding prefix is shared, and this package is not its only owner (S24).** `<agent dir>/npm` is
the agent's own extension directory — the manifest there is the agent's `pi-extensions`, which is not
this package's file — so detection REPORTS whose manifest it found (`own`, `shared`, `absent` or
`unreadable`) and writes nothing, ever. The confirmation adds one sentence naming that directory when
the manifest is shared, so the person knows the install lands beside their other extensions. After a
successful install the binding is detected again, and each failing answer is ONE sentence naming the
directory and the command that finishes or repairs it by hand:

```text
The stable-diffusion binding is still missing from <prefix> after the install: run `npm install --prefix <prefix> stable-diffusion-cpp-node-api@0.15.0 --ignore-scripts` to finish it, then try again.
The stable-diffusion binding in <prefix> is not version 0.15.0 after the install: run `npm install --prefix <prefix> stable-diffusion-cpp-node-api@0.15.0 --ignore-scripts` to replace it, then try again.
The manifest of <prefix> no longer parses, so the binding there cannot be trusted: repair that file by hand, then run `npm install --prefix <prefix> stable-diffusion-cpp-node-api@0.15.0 --ignore-scripts` and try again.
```

The prefix is never changed, moved or cleaned by this package, and changing it is the person's
decision alone. Whether npm's own install leaves the OTHER dependencies of that directory untouched
is not verified here: only a real install on the person's machine can show it.

**One formatter builds every install confirmation (S20).** `lib/video-generation/install-confirmation.ts`
is the one shape the Piper engine, the Piper voices, the Wan layers and the `HyperFrames` dialog
speak through, so a future provider cannot reintroduce the repetition the old Piper dialog shipped
(one `Download:`, one `Licence: MIT` and one `Digest:` line per file). It builds, in this order: one
line per file still to fetch with its exact byte count, ONE total for this install, one licence line
when every file shares it (else one per licence naming its files), one line per distinct digest policy
with how many files follow it (a policy only one file follows names that file), the `Already
installed` line only when something is, the free-space line when the caller knows both the need and
the destination, and then the caller's own lines VERBATIM — the `HyperFrames` command and its
runtime, for example. Every case stays inside twelve lines, and no line's text appears twice.

**The skill.** `skills/video-generation/` ships with the package through `pi.skills` and is the one
skill that carries more than its `SKILL.md`: `NOTICE.md` states the attribution its methodology is
inspired by, `references/` holds twenty-eight files in a deferred tree: ten phase files (`plan`,
`script-voice`, `stock`, `generate`, `clip-craft`, `music-audio`, `compose`, `hyperframes`,
`qc-review`, `prompting`), one file per option of a section beside its common phase file
(`voices/{piper,azure,elevenlabs,google}.md`, `music/{freesound,synth}.md`) — so a session reads the
common file of a phase and the file of the ONE option that section is configured with, and no other
provider's — one per kind of video under
`workflows/` (`explainer`, `short-social`, `product-demo`, `silent-broll`), and the engine level
under `compose/` (`ffmpeg.md`, plus `hyperframes/{index,composition,animation,cli,design}.md`);
`own-media.md` is the one routed file: `stock.md` and `product-demo.md` point at it (the size to bring, what each `fit:` verdict asks, a screenshot goes directly into a shot and never to `from_asset`), and no phase row names it. `assets/` holds the four artifact templates. A session loads the phase it is in and the engine file
only when that engine runs, so the manual never costs the whole context. The rule the skill keeps is
the section's own: the configured `video` option decides stock against generation, never the model,
and an `ok: false` preflight still stops everything. `generate.md` is the tool contract — the
parameters, the confirmation, the `4k+1` frame shape, the provenance to report and the gate that ONE
short sample is approved before a longer clip — and `clip-craft.md` is the prompt craft: 80 to 150
words (a figure declared unconfirmed until a real clip is measured), the camera and light terms a
model confuses, the visible cause written instead of an emotion, the order of events, the identity
anchor restated in every prompt that shows the same subject, and the three-take stop.
`qc-review.md` reviews a generated clip too, and says plainly that this package has no automated
frame-quality measure. One generation reaches 81 frames at 16 a second (about 5.06 s) or 121 at 24
(about 5.04 s), and the render converts a clip's own rate to the timeline's rate. A failure of a stock or
music provider is never handed back as it arrived: every string an upstream answer contributes is
stripped of the resolved key in both its raw and percent-encoded forms, and a URL that carried it is
dropped rather than offered, because this package would refuse to fetch it anyway. Its `hooks/triggers.json` is
the [skill-trigger](#skill-triggers) manifest of this slice, data under `Skills+`: a prompt that
asks for a video, in either language, makes it name its own `SKILL.md`. It rides the prompt and no
other moment, because a model that never read the skill cannot be expected to avoid `ffmpeg` or
`artifact_write` by hand: a rule there would only repeat a command it was never told about. Its first step is `video_assets` `preflight` for the sections the production will use,
and when that answers `ok: false` it stops and reports every remedy before any plan, script, asset
or render. No `scripts/` directory: a script run through `bash` would escape the fixed-argv and
determinism rules of this slice.

## Deliberately absent

This package is the worktree / ODD / files / issues / pull requests surface plus the two
model-facing slices: five agent tools (`worktree_create`, `worktree_list`, `image_generate`,
`video_assets` and `video_compose`), six panels, two optional rail sections and two tool designs on
the shell API,
no plugin-tools
toggles, no CodeGraph command or tool (only the prompt advice above), no
companion-app integration, and no worktree↔issue association. Its
customize-side contribution is the two values of the shell API's `Cards` page — `activity` on
the `Card tool` line (or its `Card bash` line, on a shell API older than 0.6.0) and `color` on
the `Card file` line — which the skill/ODD file cards obey as well, plus a
third line of its own on that page, [`Card message`](#the-card-message-switch) (`default` |
`chat`), which gates the user prompt card and the identity line. And it owns ONE customize surface
of its own: [`/odd-settings`](#odd-settings-this-packages-own-settings-panel) draws every page this
package registers, with or without a host, so the six Off/On switches and the `Card style` switch
are the preferences here and nothing else. It
contributes no tool to any shell surface, and the file
picker's `alt+p` and the issues panel's `alt+i` are bound on the host directly
rather than contributed to any shell surface. There is
nothing else to configure, and `/warp`, `/odd`, `/files`, `/identity`, `/image-generation`, `/video-generation`, `/odd-settings`, `/issues`, `/prs` and `/tasks` are
always on: ten commands, and no diagnostics command among them — what the shell API has to say
it says as one notice, once per process (invariant 32). Paths,
branches and arguments reach `git` and `gh` as fixed argv arrays,
never as a shell string.

## Tests

```bash
npm test                                          # the whole suite (package.json `test`)
node --test tests/issues/issues-command.test.ts   # one suite while iterating
npm run test:shell-api                            # the shell API's own suite (tests/shell-api)
```

The suite uses Node builtins only — no install step, no lockfile, no network —
and adding a dependency so a test passes is not an option. Every suite lives under
`tests/<module>/`, beside the module it covers; `tests/` itself holds only module
directories, plus `fixtures/` and `_support/`. Every suite is TypeScript: 278
`*.test.ts` files and nine `*.test.mts` — the ones that load a module twice through
distinct URLs — and no `.test.js` at all. `engines` declares
`^22.19.0 || >=23.6.0`, the range that strips TypeScript types, and CI runs 22 and
24. `npm test` collects every `tests/**/*.test.ts` and `*.test.mts` except
`tests/shell-api`, which is its own gate (`npm run test:shell-api`, its `*.test.ts`
files and the `.test.mjs` ones beside them), because it is the shell API's own suite.
Keep both green at the
whole-suite level: run the focused file while iterating, then the full command.

- **Test the public surface.** Assert what a caller observes: the registered
  commands/tools, the manifest, the command handlers' results, the view's
  rendered lines, the files on disk. Do not read module-internal state.
- **Inject the runners.** Every child process sits behind a seam (`runAsync`, an
  injected `runner`, `hasBinary`, the TUI loader). Tests pass fakes; they never
  spawn real `gh`, a package manager, or anything that reaches the network.
  `tests/fixtures/load-extension.ts` copies every entry Pi would load from
  `extensions/` — one scratch `.mts` each, with the Pi package imports stubbed —
  loads them against one fake host in load order, and points them at this
  package's `lib/` through `GENTLE_WORKTREE_LIB_DIR` — which
  is how the registered commands, tools and manifest are asserted from the
  outside.
- **No network, no live tools.** GitHub responses come from
  `tests/fixtures/gh-*.json` through the injected runner.
- **Temporary state lives outside the worktree.** Every temporary repository,
  stub binary and extension copy lives under the system temp directory and is
  removed on exit: use `fs.mkdtempSync(path.join(os.tmpdir(), …))`, remove it in
  teardown/`after()`, and never point `TMPDIR` or a cache directory into the
  repository. A test that must write inside the repository removes the path
  before it ends.

### What the suite cannot prove, and how it was proved

A test may not spawn a real toolchain, so the suite proves the argv this package builds, never that the argv works. The
runner table behind `changed_tests` and `run_tests` is checked against real toolchains by a manual sweep that is not part
of `npm test`:

```bash
node docs/verification/toolchain-sweep.js            # every case whose CLI is installed
node docs/verification/toolchain-sweep.js cargo rspec # the ones you want to re-check
```

For each runner it builds a throwaway project under the system temp directory, asks `unitOf` which runner owns the test
file, asks `commandsFor` for the invocation, and executes it. A case whose toolchain is missing is reported as `missing`,
never as a pass. Verified this way, one row each: `node-test`, `jest`, `mocha`, `ava`, `vitest`, `bun`, `deno`,
`pytest`, `go-test`, `cargo`, `maven`, `gradle`, `sbt`, `dotnet`, `rspec`, `phpunit`, `mix`, `swift`, `dart`,
`busted`, `prove`, `dune`, `testthat`, `bazel`, `forge-test`.

Three facts that sweep settled, and the limits it left standing:

- `unittest` is reachable only by naming `runner: "unittest"`: no file in a tree declares it, so no manifest can identify
  it. The row works (`python -m unittest tests.test_money`) and is exercised through `commandsFor` with the runner named.
- `ctest` runs where its test set is configured. A CMake project that builds out of source keeps `CTestTestfile.cmake` in
  `build/`, and this package does not guess a build directory: from the source directory `ctest` prints `No tests were
  found!!!` and exits 0, which `run_tests` reports as SKIP, never as a passing suite. Configured in place (`cmake .`), the
  same row passes.
- `playwright` needs its browsers installed (`npx playwright install chromium`) before the row can pass; the row is the
  `npx playwright test` invocation, not a browser downloader.

## CI and releases

| Workflow | Trigger | What it runs |
| --- | --- | --- |
| `ci.yml` | push to `main`, every pull request | `npm test` on Node 22 and 24 — the range `engines` declares — plus the shell API's TypeScript suite (`npm run test:shell-api`) on the same two, both through `scripts/no-todo-reporter.mjs`, which fails the run when any test is reported as todo (a todo runs its body and hides a failure behind exit 0; a bare `node --test` does not carry it); a third job installs the devDependencies with pnpm and runs `pnpm typecheck` (both tsconfigs) on Node 24 |
| `pr-check.yml` | pull request opened, edited, reopened or synchronized | the PR title and every non-merge commit subject must follow [Conventional Commits](https://www.conventionalcommits.org/), plus one suite run on Node 22 |
| `release.yml` | tag `v*` push (a `v*-*` tag is excluded), or a manual dispatch naming an existing tag | tag/`package.json` version parity, the suite, the GitHub Release, then `npm publish`, then verification |

The npm package is `pi-odd-worktree`. A release is the tag `v` plus the exact
`package.json` version — version 3.6.2 is `v3.6.2` — and preflight stops the run
when the two disagree. Publication uses
[Trusted Publishing](https://docs.npmjs.com/trusted-publishers): `id-token:
write` is the only such grant in the repository and belongs to the `release` job,
which also holds `contents: write`; no npm credential exists in the workflow or
in the protected environment. A version npm already serves is reported and left
alone; a published version is immutable, so fix the cause and cut the next patch
tag.

The `release` environment must exist in the repository: it is where a release
waits for approval, so attach reviewers there if a release should pause. The
trusted publisher binds to this workflow file plus that environment name.
Publication therefore needs the trusted publisher bound to this repository,
`release.yml` and the `release` environment, and the provenance attestation binds
to the public `repository` `package.json` names, case-sensitively.
`npm pack --dry-run` is the check that `files[]` still lists every shipped
surface.

The tarball ships the build's output, never the TypeScript sources: `files[]`
lists `dist`, `assets`, `docs`, `skills` and `README.md`, and `prepack` runs
`scripts/build-package.mjs`, which compiles `lib/` and `extensions/` into
`dist/` — a source file with top-level `import`/`export` syntax becomes `.mjs`,
every other file becomes `.js`, and every relative `.ts` specifier is rewritten
to the file its target emitted. The repository stays TypeScript. Node never
strips types for a file under a `node_modules` directory, and Pi installs this
package under one (`~/.pi/agent/npm/node_modules/pi-odd-worktree/`), so an entry
shipped as `.ts` could not load at all; the build exits non-zero, naming the
file, when an emitted file would still carry a `.ts` specifier. `pi.extensions`
names the emitted entries as two globs — `./dist/extensions/*.mjs` and
`./dist/extensions/*.js` — and never the directory, because Pi's own directory
walk accepts `.ts` and `.js` files only and would find not one `.mjs` entry.

Release notes are generated when the GitHub Release is created and curated
afterwards by editing the published release
(`gh release edit v1.0.0 --title … --notes-file …`); no notes file is committed.

### Commits and pull requests

`pr-check.yml` enforces Conventional Commits on the PR title (which becomes the
squash subject) and on every non-merge commit subject:

```text
<type>(<optional-scope>): <subject>
feat(warp): keep the current checkout out of the selector
fix(issues)!: refuse a mutation after the remote moves
```

Types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `perf`, `build`,
`ci`, `style`, `revert`. Scopes are optional and lowercase. The subject is one
line and has no trailing period. Merge commits are exempt. A failing check means
rewrite the commits locally and force-push the branch. Name the invariant you are
honouring or changing when a commit or a PR explains itself by one; the numbers
in [`codebase/invariants.md`](codebase/invariants.md) are how this repository
refers to them.

### Cut a release

1. Bump `version` in `package.json`, commit, and tag the exact commit:
   `git tag -a v1.0.0 -m v1.0.0 && git push origin v1.0.0`.
2. Preflight requires the tag to be `v` plus the `package.json` version and
   stops the run otherwise; then the suite runs.
3. The `release` job creates the GitHub Release, then publishes to npm with
   provenance over OIDC Trusted Publishing, and `verify` reads the registry from
   outside and confirms the release is published for the tag.

The repository invariants are in [`codebase/invariants.md`](codebase/invariants.md),
and the boundaries they defend are in
[`codebase/mental-model.md`](codebase/mental-model.md).
