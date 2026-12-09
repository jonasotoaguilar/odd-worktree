# Invariants — do not break these

The question this page answers: which rules must every change preserve, and what does each one refuse?

Where a rule below says "the API", it means the shell API this package owns (`lib/shell-api/`,
invariant 32). The one name it keeps from before is its store directory, spelled as it was so saved choices still load.

1. **Every file in `extensions/` is an entry point.** `package.json` `pi.extensions` is
   exactly `["./extensions"]`, so the host loads each `extensions/*.ts` as an extension
   and `extensions/` holds nothing else — a helper belongs in `lib/`, which the host
   never scans. A new entry is one more file there and changes no manifest, while
   anything else in that directory changes what the host loads. `lib/shell-api/` has no
   manifest of its own: it is ordinary package code, reached through the entries' own
   imports and never loaded as a second package (invariant 32).
2. **No customize surface of its own beyond one command and its own pages, no
   plugin-tools toggles and no Herdr panel, and CodeGraph only as
   invariants 18 and 19 allow.** No plugin-tools toggles, no
   Herdr plugin management, no `worktree-mode` file, no perf tracing, and no
   `herdr-gentle:` command name. This package owns exactly SIX preferences, each an
   Off/On row registered through the shell API and stored in its own store:
   `Codegraph+`, `Worktrees+`, `Skills+` and `Comments+` (`Tools` page), `Deepseek
   peak` and `Claude peak` (`Alert` page). All six read Off until the human turns them
   on.
   Everything else it contributes to `/gentle:customize` is a DESIGN: the two
   (`activity` and `color`) on
   the shell API's own `Cards` page — a `Card tool` line, or its `Card bash`
   line on a published object older than 0.6.0, and a `Card file` line on 0.9.0 and later
   (invariant 3). The skill/ODD file cards obey the `activity` design's line
   (invariant 23) and contribute no row of their own, and never the `color` one; neither design is a
   preference here, because the shell API owns those choices and its store. Its two menu pages
   (`Tools`, `Alert`) are row providers on the shell API's menu, and the one customize COMMAND it
   registers is its OWN: `/odd-settings` draws every page it contributes, plus its `Card style`
   switch, with or without a host (invariant 3). It keeps no settings store of its own, and it
   writes no preference document of its own: the one preference file it writes is the host's own
   strict `<home>/card-style.json`, and only while no live host owns that choice — the
   `float`/`neon` switch mirrors the host read-only while it runs, and with no host it writes that
   same document, atomically, leaving `float` the default (invariant 3). Its only keys of its own
   beyond those pages are the THREE host shortcuts, the file
   picker's `alt+p`, the issues panel's `alt+i` and the tasks board's `alt+t` (invariant 3). CodeGraph
   adds no command and no model-facing tool: no `/codegraph-*` command, no tool
   named `codegraph`, no override of another extension's tool.
   `tests/skills/package-surface.test.ts` asserts the loaded surface, the entry set
   the host discovers under `extensions/`, the closed list of
   `lib/codegraph/codegraph-*` modules and what each may do.
3. **The shipped surface is exactly ten commands, five tools, TWO sidebar
   sections and two tool designs.** `/warp`, `/odd`,
   `/files`, `/identity`, `/image-generation`, `/video-generation`, `/issues`, `/prs`, `/tasks` and
   `/odd-settings` — ten, with no diagnostics command among
   them: what the API reports to a user are the notices of invariant 32 and the ones
   its own surfaces raise, and nothing else; `worktree_create` and `worktree_list`, the
   worktree half `Worktrees+` Off takes away, and `image_generate`, the ONE image tool, which is
   NOT a worktree surface: `lib/image-generation/tool.ts` registers it inside the shell API
   gate like every other surface (nothing registers without a compatible published object) and
   outside every module switch, so `Worktrees+` Off keeps it. It registers no provider and runs
   no login command of its own, so a host with no `registerProvider` gets it too: the credential
   it uses is the Codex OAuth login Pi already holds, resolved through the host's registry only
   on invocation. It has NO provider and NO model parameter (S16): it dispatches through the ONE
   provider `/image-generation` selected, resolved once per call by `lib/image-generation/selection.ts`
   — the PROJECT document's provider while it is still ready or installed (a trusted project only),
   else the GLOBAL document's, else the first ready external in roster order (`codex`, `openai`,
   `google`, `openrouter`), else the first installed local model when the runtime binding
   resolves, else nothing — with a replacement persisted as the block's `provider` key in the
   document that held the dead value (global when nothing was stored), so a choice stays put and
   a provider that becomes ready later never takes it over, and the model stored for that provider (or its own default) is what the call sends. The
   schema and its description are fixed at
   registration — no per-turn refresh, model listing tool, status command or background probe;
   the picker that chooses a provider and a model is `/image-generation`, its own command, which writes
   the provider and one model per provider into Pi's own settings document and nothing else — no
   thinking level is stored (S10), so a `<provider>Effort` a document holds is neither read nor
   written nor removed — and
   `codex` is dispatched through the subscription transport asking for the routing model stored
   for it — and it accepts only an `OAuth`
   credential from `codex-images` or `openai-codex` and never falls back
   to the chat login, an API key, an `openai` plan-sharing token or another provider, refuses a
   token with no `chatgpt_account_id` claim before dispatch, sends the prompt verbatim, and
   returns the accepted image — `png` by default, or the `jpeg`/`webp` the two output options asked
   for on a route whose wire can produce it, with the saved extension and MIME the format really is
   and `details.alpha` read from that file's header (T32, S30)
   inline beside the path of the original it saved once in `<agent dir>/generated-images/<session id>/`
   or in the directory the call's own `saveDir` names — project storage included, and a destination at
   or below the repository's own `art/staging` also makes that repository ignore it: four probes
   (a root and a nested draft, in two formats) must all be ignored by git, and an exception the file
   already carves for one draft is never overridden — never overwritten, never
   retried, naming its failure in one
   fixed sentence: no provider configured, the selected provider's missing login or key, a
   rejected credential, an exhausted quota or rate limit, a model the provider does not know, or
   an image nobody can confirm — never by switching provider inside one call; `/image-generation` is the
   image generation picker (T12) and not a tool: one command whose picker lists, in this order, the
   external providers Pi knows plus the `codex` routing ids with their readiness (`ready`,
   `no key`, `no login`, `unconfigured`) and the local catalog marked `installed` / `not
   installed` — every entry stating the file's exact byte count and its SHA-256, both taken from
   the publisher's own file metadata rather than measured here, so a shipped install is decided by
   the digest — whose chosen provider and model are written one key at a time into Pi's own
   settings document through the byte-preserving splice of `lib/image-generation/settings.ts`
   and never by reserializing it, whose one key besides the selected provider is that provider's model
   — no thinking level is written, read or removed (S10: a `<provider>Effort` is an unknown key) —
   and whose local install states size, estimated memory, format,
   family and licence (and `NON-COMMERCIAL` when the licence is) before anything is downloaded,
   downloads in ONE `https:` attempt through `lib/image-generation/local/download.ts` — resuming
   from the `.partial` file it appends to and deleting nothing, bounded by the catalog's size plus
   the store's own 2% window, refusing a non-`https` scheme, a host that is not the catalog entry's
   own `source`, every redirect except the one bounded publisher hop a digest-pinned Hugging Face
   entry needs (at most two explicit redirects, each to an exact hostname pinned from the
   publisher's own `meta.json`, decided before the next request, never retried and never followed
   by `fetch` itself), a declared length past the cap before any file exists, a resumed file
   already past it and a `200` answering its `Range` request (`resume_refused`), and leaving the
   digest to the store, so a `hash_mismatch` keeps the `.partial` for a resume — reporting bytes
   always and a percentage only when a total is known (`image-generation: downloading
   <label> <n> downloaded` when it has none), and cancelling at `Escape` while installing
   nothing; the one fourth kind of
   surface, a sidebar section — and there are TWO of them, each neither a command nor a
   tool and each registering no name the host or the agent can call: the issues rail
   (`lib/issues/issues-section.ts`, id `odd-worktree.issues`, headed `GITHUB`, `rowLabel`
   `github`, mounted only where the `gh` probe found the CLI) and the ODD rail
   (`lib/odd/odd-rail-section.ts` over the row model `lib/odd/odd-rail-model.ts`, id
   `odd-worktree.odd-rail`, headed `ODD`, `rowLabel` `odd`, `placement: { after:
   "agents" }`, scoped to the ODDs the SESSION is associated with inside its
   registered worktrees and therefore independent
   of `Worktrees+`); the two designs
   (`lib/bash/bash-design.ts`, `lib/shared/diff-design.ts`) on the two lines the shell API owns, one
   `Card tool` line over `bash`, `read`, `write`, `edit`, the three
   read-only shell tools `grep`, `find`, `ls`, the four background-job tools and the six native CodeGraph tools
   this package registers (`explore_code`, `symbol_search`, `callers_of`, `impact_of`, 
   `changed_tests` and the one that runs what the map reaches, `run_tests`) and the one image tool
   `image_generate`, which the image card asks about; the single
   `tool: "bash"` design on a shell API older
   than 0.6.0) and one `Card file` line over `write` and `edit`, the first claiming `write` and
   `edit` through a scope limited to skill and ODD paths so the file card's question is
   answered per call and the second claiming every other call of those two, which is
   neither a command nor a tool either and adds no name to either registry; and
   ONE more line of its own, `Card message` (`default` | `chat`; `lib/cards/card-message.ts`,
   below) — a tool-design line over one coverage-only tool nobody calls, so the design
   count above is three lines (the file cards add no row at all — see
   below).
   Neither moving the session nor
   removing a checkout is exposed to the agent: `/warp` is the person's front for
   both (its `ctrl+d`, the selector, a typed name, a queued handoff for moving; its
   `ctrl+d` for removing). That is a rule about this package's surface, not about
   what an agent may run itself — invariant 5 says how a merged checkout is
   removed. Each command and tool keeps its declared name and label.

   **The video slice is three more names, and none of them is a worktree surface
   either.** The two video tools — `video_assets` (`lib/video-generation/assets-tool.ts`)
   and `video_compose` (`lib/video-generation/compose-tool.ts`) — register inside the same
   shell API gate and outside every module switch, so `Worktrees+`, `Skills+` and
   `Codegraph+` Off keep them, and the command `/video-generation` registers beside them
   like `/image-generation`. No video operation takes a provider, an engine or an option: the
   effective option of a section is the project's stored choice, else the global one, else
   the first ready one, decided by `lib/video-generation/resolve.ts` over the CLOSED
   catalog of `lib/video-generation/sections.ts` (`video`, `tts`, `music`, `engine`), and
   `/video-generation` is where a person sets it — `d` for the global default, `s` for this
   project's. The video workspace is seven artifacts (`plan`, `script`, `scene_plan`, `assets`, `timeline`, `render`, `publish`), and `publish` is last: a document written before its phase is not progress. `video_assets` ships exactly thirteen operations, and every one of them that does
   work but `file_import` re-checks only its own section first and answers that section's fixed
   remedy sentence VERBATIM, so a missing option never surfaces in a later phase; `file_import`
   checks no section, because a file of the person's own has none. One section holds ONE kind of
   source: `stock_search` and `stock_fetch` refuse under a local Wan entry, and `video_generate`
   refuses under a stock one. A generated clip declares `determinism: seeded` on its answer, its
   `details`, its recorded asset and its confirmation, with the one sentence that the same seed and
   files ASK for the same clip while the bytes are not promised to be identical — the word is never
   `deterministic`. The six API keys are Pi's own
   auth-only providers — `video-pexels`, `video-pixabay`, `video-freesound`,
   `video-azure`, `video-elevenlabs` and `video-google` — written by ONE `session_start` handler with
   `ctx.modelRegistry` handed on, and resolved only on invocation: this package stores no
   key, prints none and runs no login command of its own. `/video-generation` hands an API option
   with no key off to Pi's own `/login`: it prefills `/login <provider id>` in the editor and
   submits it, prints nothing, and reads, writes and stores no key itself — a host with no editor
   keeps the one sentence naming the command. The panel never repeats a fact (S26): a state on a
   row is not restated in a header, a footer, a notice or a sentence; no line describes an action
   the person can see; a notification is only for what the view cannot say or for a fact that must
   outlive it; a refusal names the cause or the next action; and the footer lists only the keys that
   work at that level. The one skill that carries more
   than its `SKILL.md` is `skills/video-generation/` (invariant 8).

   **The `ODD` rail draws only what the session is ASSOCIATED with, and never
   "everything on disk".** Association is by ODD NAME (`odd/tasks/<name>.md`), and
   attribution is the FILTER, not an ordering key: the row model draws a name only
   while the association or the live touch record holds it, so a new session draws
   the ONE dim `no ODD associated` line (the `EMPTY_ROW` mirror of
   `lib/issues/issues-section.ts`) instead of the documents the checkout happens to have.
   The association is rebuilt from the ACTIVE branch (`getBranch()`, never the
   append-only `getEntries()`) and is unioned with the live touch record, which is
   what covers OLD sessions written before the `odd-worktree.odd-touch` entry
   existed and RESUMED ones. What it reads is `lib/odd/odd-session.ts`'s
   `associatedFromHistory`: a successful `write`/`edit` toolCall (its matching
   `toolResult` by `toolCallId`, `isError: false` — a failed or unanswered call
   never counts), the persisted touch entries, the `files_changed:` paths of a
   `gentle-agents.result` `custom_message`, and the `Spec: odd/tasks/<name>.md` line
   of a successful `subagent_run`/`subagent_continue` task — so a subagent's write
   counts for the parent. A path with `..` or one that is not exactly
   `odd/tasks/<name>.md` associates nothing. Within that scope the order and the
   four-row body are unchanged, a touched name no longer on disk stays hidden, and
   the copies it chooses among are the ones the grouped model ELECTED — one copy per
   ODD name across main and every grouped worktree, so a name is drawn once and the
   `/odd` panel reads that same election. Main's group is therefore the copies main
   WINS, not main whole, and a worktree group is the copies that worktree wins, not
   only its delta against main. `filesSessionWorktreeRoots` reads the same active
   branch, so a worktree registered only on an abandoned branch is out of scope.

   **Four switches are optional, and nothing else is.** All four read Off until the
   human turns them on, and `Codegraph+` turns On only while the `codegraph` CLI is on `PATH`. The `Tools` page of
   `/gentle:customize` (`lib/shared/modules.ts`, a plain `registerRows` provider) holds the
   `Codegraph+`, `Worktrees+`, `Skills+` and `Comments+` Off/On lines. They are read once, when the surface
   registers, from the package's own store; `Worktrees+` Off leaves out `/warp`, its
   card, the two worktree tools, the worktree guards (the active-session guard a removal runs included)
   and prompt text, `Skills+` Off leaves out the two read rules, `Codegraph+` Off leaves
   out the CodeGraph wiring and prompt text, and `Comments+` Off leaves out the
   `## Code comments` block and nothing else. The CodeGraph CARD is not one of
   these: it is a design of the `Card tool` line and follows that switch. A change lands on
   the next load, so each one says so. None adds a command or a tool name. All four are
   OFF unless the stored value is exactly `true`, so an unset, malformed or unreadable
   document leaves every half out.

   **`preview` is required on every plugin row, tool design and message design (`lib/shell-api/types.ts`).** The
   customize preview is how the human sees what a value does, so a value that cannot show it is never
   offered: a design registered without `preview` is REFUSED with a message naming it and nothing is
   stored, a row without it is dropped from the menu while its siblings stay (both recorded in the
   rejection record `getRowNameRejections()` answers), and every row the shell API builds for itself —
   `Card style`, `Card content`, each line's `default` — carries one. No placeholder is ever drawn.

   **`Card message` is this package's own line, applied live.** The
   `Cards` page gains one tool-design line — `lib/cards/card-message.ts`, the line `message` (row
   `Card message`), `default` and `chat`, the one design naming a coverage-only tool —
   whose choice the shell API stores and repaints, and which is read on every paint
   through `api.resolveToolDesignSelection`. It gates the human's prompt card and the
   `## User identity` block, so a change applies at once with no `/reload`; the assistant's
   answer is never a card. Nothing selects itself: a first run reads `default` (S8), and the
   retired `card-message` Off/On document is neither read nor written.
   `Card tool` keeps the other cards (invariant 23).

   **The peak rows have one switch per provider, applied live.** `lib/shared/alert-rows.ts`
   contributes the `Alert` page of `/gentle:customize` with one line per entry of
   `lib/shared/peak-providers.ts` — `Deepseek peak`, `Claude peak` — every one of them Off on a
   first run, placed `categoryPlacement: { after: "Notifications" }` so the page opens
   between `Notifications` and `Layout`. A switch gates ONLY its provider's row above the
   editor: the `opencode-go` usage source, its panel, its status-bar segment and the other
   providers are unaffected, and nothing here depends on the session's model or on a usage
   key being present. Unlike the two module switches these land in the session in progress:
   the extension reads them on every sync, and a row's own action re-syncs. The values are
   booleans in the shell API's store (`odd-worktree` → `alerts` → `{ peaks: { … } }`), and an
   absent, malformed or unreadable document reads Off; nothing is written at load.

   **The shell API is native, and the sections reach the host only through it.** Both
   the issues rail and the ODD rail are published through the shell API's
   sidebar-section API alone: the object read from its
   `Symbol.for("odd-worktree/shell-api/v1")` slot after its schema and version
   gate, or the one `odd-worktree:shell-ready` announcement when an API
   publishes later. That API SHIPS IN THIS PACKAGE — this package's own code at
   `lib/shell-api/`, imported by the core entry as `../lib/shell-api/extension.ts` and
   by the group entries as `../lib/shell-api/api.ts` (invariant 32) — so no host installs
   anything for this package's surface to exist, the slot is published at module load, and
   the package is reached by RELATIVE import, never by the package name and never through a
   runtime dependency. An INCOMPATIBLE object on the slot — another plugin published
   first — leaves this package's whole surface unregistered: no command, no
   tool, no section, no design, no row, no second attempt. The package says so ONCE
   in its own words, naming the slot, the schema and version it actually holds, and
   the surfaces it turned off. What the host still supplies is
   `gentle-pi`, the package registering `/gentle:customize`: rows and the rail arm only
   when the context has a UI AND that host is present, and without it nothing
   arms and the package says so once, naming `gentle-pi` and the surfaces that are
   off — its own text, never an install line.
   A host
   that has the API but draws no rail registers the section and never paints it,
   which is the API's business and not an error here. Its `/gentle:customize` → `Sections` visibility toggle is
   contributed by the shell API, not by this package (invariant 2 keeps every customize
   surface out of it except the two tool-design rows this package puts on the shell API's
   own `Card tool` and `Card file` lines), and the section declares NO
   preview: every `Sections` row draws the host's one shared list of active sections
   and the API adds this section's `rowLabel` to it itself, shown or left out
   with the row's own hypothetical (`registerSection` has no `preview` field — do
   not add one).
   `tests/issues/issues-section.test.ts` pins the slot gate from the outside — an
   incompatible object registers nothing and says so once, an announcement alone
   registers nothing until it fires —
   and `tests/skills/package-surface.test.ts` pins that the shell API is imported from
   `lib/shell-api/` only and never by the package name.

   **`/files` is a panel and nothing else.** It mounts its OWN overlay through
   `ctx.ui.custom` (the scope step's small card, then the picker), and a host with
   no such seam gets one honest line — `files: the file picker needs an interactive
   session with overlay support` — and no second surface in its place: no
   transcript dump, no sub-command, nothing written. Being a command, it needs no
   other package to DRAW: its overlay comes from the host's own `ctx.ui.custom`,
   not from the shell API — although, like every surface here, it is registered only
   once the API is published (invariant 3). This package binds exactly TWO host
   shortcuts, and each one keeps every property below: the picker's `alt+p` and
   the issues panel's `alt+i` (invariant 28). The picker's key is bound DIRECTLY
   on the host, at extension load, through `pi.registerShortcut`: `alt+p` by default
   (Pi claims `alt+p` on Windows and WSL) and `GENTLE_PI_FILES_KEY` whenever that
   environment variable holds a non-empty string. It is bound once,
   and the handler is the command's own, invoked with no argument and the session
   context the host hands a shortcut. A host with no `registerShortcut`, a host
   that throws from it and a missing command handler are the same silence: no key,
   no message, nothing else touched. It registers NO keymap action and NO palette
   row — through this package's shell API or otherwise — because no installed host lists
   a row a plugin contributes, so such a row could never appear and claiming it
   would be false. The command itself registers no store and writes nothing: it
   reads Git through the ordinary fixed argv (invariant 9) and paints.

   **The cards are a design on the shell API, not a preference here.**
   `lib/bash/bash-design.ts` registers ONE design (id `odd-worktree.bash-activity`, label
   `activity`) through the shell API's published `registerToolDesign`, at most once per
   process, with an idempotent disposer, and does nothing at all when the API is absent or
   older — no throw, no command, no warning beyond the section's own discoverability one.
   The shape follows the shell API's own `VERSION` and is decided BEFORE anything is
   registered: one line over `bash`, `grep`, `find`, `ls`, `read` and `write` on `0.6.0` and
   later (one `Card tool` row), gaining `edit`, and the scope on `write` and `edit` limited to skill
   and ODD paths, from `0.9.0` on — six tools there, seven here — and the single `tool: "bash"` design on anything older (one
   `Card bash` row) or on a release it cannot read — never a grouped registration an older
   shell API would refuse. A second design (`lib/shared/diff-design.ts`, id `odd-worktree.file`, label
   `color`) registers on its own `Card file` line over `write` and `edit`, on `0.9.0` and later
   only, and draws nothing for a skill or an ODD path because those rows are the file card's. The shell API owns Pi's one tool-renderer resolver, builds the host's
   own card, reads the line it is painting (`default` | `activity`, or `default` | `color` on
   `file`, stored as `native` | the design id) on
   every render pass and persists each choice in its own store. Nothing is selected for the user: every
   value this package adds to `/gentle:customize` starts on the host's own answer (`default`, or a hidden
   section), so a first run writes nothing at all. This package writes exactly two
   things to that store. The first is the one-time line-key carry-over, which moves a
   value stored at `selections.$lines.tools` — the line's row was `Card tools` before the rename —
   to `selections.$lines.tags`, ONLY when `tags` is absent, and BEFORE the registration, so the
   API's own migration finds the key taken and copies nothing over it; a store that is absent,
   unreadable, of another shape or that throws carries nothing over and throws nothing. The second
   is the `file` line's own carry-over: `seedDiffDesignSelection` (the name it has always had) moves
   a value stored under the line's previous key `diff` over to `file` — the id `odd-worktree.diff`
   mapped to `odd-worktree.file`, any other stored value (`native` included) copied as it stands —
   and leaves the old key exactly as it found it, never deleted, so a user's choice survives the
   rename; it runs AFTER the registration the API accepted, so a refused registration never leaves a
   value naming a design nobody registered; and with nothing stored anywhere it writes nothing, so a
   first run now shares the `native` default of every other line (S8). A stored
   choice is never overwritten, a reserved line
   key is never written, a failure writes nothing. It reads no other file, has no
   `/card:bash` command and depends on no extension load order.
   The design is pure: `apply(lines, ctx)` swaps the host's `$` on the heading
   row of a `call` part for the family `lib/bash/bash-activity.ts` names (or `$ bash`
   when nothing names it), swaps a read-only shell tool's `<glyph> <tool>` for the constant
   `⌕ exploring`, taking the added columns from the row's own fill, and
   through `lib/bash/bash-frame.ts` repaints the frame cells in one theme role and
   writes a finished call's duration into the closing rule. It changes colour and
   those cells only: no row's width changes, no text of the command, the arguments or the output
   is rewritten, and without a theme, a render context or room every row is
   returned byte for byte (invariant 20). Its only state is two bounded memos (512
   entries each: the classification of one command, and the answer for one
   tool/rows/theme/call key); a cache hit is byte-identical to a fresh drawing and a
   caller always gets a new array.

   **One rail open at a time, and the click's own identity.** A click on a rail row
   opens one panel at a time: while it is in flight every further click has no
   effect, and the effect returns when the panel mounts, on every exit of the
   command that never mounted one (a refusal, an unproven identity, a throw), and
   after the bounded safety interval of about ten seconds that covers a command the
   host never ran. The numbered open pins the identity the CLICKED ROW was read from
   with no probe at all; without that one-shot hint it pins the checkout's cached
   scope, while a typed plain `/issues` keeps the fresh proof. The hint is used once,
   only for its own number, only while the generation that READ the row is still the
   current one — a row the host retained across a session boundary still dispatches
   its number but leaves no hint — and only when the identity normalizes to
   `<host>/<owner>/<repo>` with the same function every pinned read uses. Both pins
   are reads: every action still re-proves the checkout fresh and refuses on drift, so
   no mutation rides a pin. Accepted limit: `pi.sendUserMessage` is `void` and the
   command it dispatches has no out-of-band channel from it, so a typed `/issues <n>`
   of the same number run between the click's hint and its dispatched command can
   consume that hint; the open then pins the repository the user just clicked, and
   every write still re-proves the checkout fresh.
   `tests/issues/issues-open-guard.test.ts` pins the guard, its release points, both pins,
   the generation and the normalization. `/prs` opens through the SAME one-at-a-time
   guard (`dispatchPrsPanel`, its own token, the same ~10 s backstop) and pins its
   own repository with the same function, taking a numbered open's cached scope
   first and the fresh proof for a typed plain `/prs`; a rail click on an issue
   that carries a linked pull request leaves the bucket hint
   (`review` | `mine` | `all`) for that one number, in that generation.
   `tests/issues/prs-command.test.ts` pins it.

   **`/prs` is a panel and nothing else, exactly like `/files`.** It mounts its own
   full-screen overlay through `ctx.ui.custom`, and a host that rejects the overlay
   gets its own one honest line (`prs: the viewer could not open in this session`)
   and no second surface in its place. It registers no key of its own, and its
   capabilities are invariant 7's.

   **The file cards add no surface and own no switch.** They obey the shell API's own
   `Card tool` line: the card is painted while that line answers with this
   package's activity design (`odd-worktree.bash-activity`), so the file cards
   contribute no `Cards` row, no preference and no document of their own, and they
   are read through the same published object the design registers through. The
   gate itself — its reader, the id it accepts and its fail-open rule — is
   invariant 23.
4. **Deletion refuses on a live session.** The only surface that removes a checkout
   is `/warp`'s `ctrl+d`, and it goes through `lib/worktree/worktree-session-guard.ts`
   before the pending-change question and again immediately before removal. This
   session's own checkout is refused with "warp first"; another session's is
   refused naming its real session id, or the presence hash plus an explicit
   "could not be resolved". Nothing is auto-warped. The check is best effort:
   stale, unattributable and truncated evidence is disclosed — the panel notifies
   each caveat the guard could not resolve, one notice per caveat — never
   silently dropped and never left blocking forever. The check belongs to the worktree
   half: it runs while `Worktrees+` is on, and with that module off the removal surface it
   guards is not registered either.
5. **Deletion is git only.** Removal is `git worktree remove <absolute path>`
   (with `--force` only when the caller asked) and the branch is kept. No other
   application is closed, opened or removed on any path — including the panel's
   create and `worktree_create`, which use git and the canonical directory alone.
   The post-merge cleanup of an ODD uses that same argv: an agent first updates the
   default branch, then removes its
   checkout with `git worktree remove <absolute path>` once the branch tip is an
   ancestor of `origin/<default>` and the tree is clean, and the branch survives.
   It is reported and skipped — never forced — when the checkout is dirty or when a
   live session stands in it; those are the only two reasons to leave it in place.
6. **`/issues` keeps repository identity pinning.** The identity
   (`<host>/<owner>/<repo>`) is pinned when the list loads and bound to every
   read, every mutation and the `o` browser opener. A checkout whose remote moved
   while the reader is open must refuse the mutation with the scope-drift message
   and keep the displayed repository for reads. Failing closed beats guessing a
   repository. `lib/issues/gh-prs.ts` carries the SAME rule for `/prs` — one pin for every
   page, detail, label and assignee read, the same scope-drift refusal before a
   write — and `tests/issues/gh-prs.test.ts` and `tests/issues/prs-command.test.ts` pin both the
   pin and the refusal. A linked reference is identified by repository AND number
   on every surface that routes it: the rail's read and both issue reads ask for
   the reference's `repository { nameWithOwner }`, and one that names another
   repository gets no rail mark, no `/prs` dispatch and no pane click range
   (it is painted as `owner/repo#N`), so a same-numbered lookalike in this
   checkout is never opened, commented on or closed.
7. **`/issues` capabilities fail closed.** Close, labels and assignees need
   `TRIAGE`; creating a label needs `WRITE`; commenting is ungated. Anything but
   a literal `true` capability means no hint, no editor, no mutation. `/prs`
   reads its own map the same way (`pullRequestPermissions` in `lib/issues/gh-prs.ts`, into
   the view's `permissions`): labels and assignees need one of
   `TRIAGE|WRITE|MAINTAIN|ADMIN`, closing, merging and editing the linked issues
   need `WRITE|MAINTAIN|ADMIN` (so does creating a label, `canCreateLabels`, re-checked at the save), commenting stays ungated in every pull request state, every write re-reads the role — with the pull request's own state in that same round trip, so a non-open one keeps only its comment key — and writes under the ONE scope that read resolved, and `canMerge` is only
   true for a pull request that is not a draft in a repository that allows at least
   one merge method, with the merge form's chosen method re-checked against the freshly read `mergeMethods` before the seam. A refused key paints no hint and reaches no seam;
   `tests/issues/prs-view.test.ts` pins every refusal sentence and that no seam is called.
8. **The package ships `dist`, `assets`, `docs`, `skills` and `README.md`.** `files[]` is exactly
   `["dist", "assets", "docs", "skills", "README.md"]`. Adding a shipped path means changing `files[]`
   and the package-surface test together. `dist/` is the BUILD's output, never a hand-edited tree:
   `prepack` runs `scripts/build-package.mjs`, which compiles `lib/` and `extensions/` into it — an
   ESM source as `.mjs`, every other file as `.js` — because Node never strips types for a file under
   a `node_modules` directory and Pi installs this package under one. The repository stays
   TypeScript, and `lib/`, `extensions/` and the suites under `tests/` ship nowhere. `pi.extensions`
   therefore reaches the emitted entries as two globs,
   `["./dist/extensions/*.mjs", "./dist/extensions/*.js"]`, and never as the directory: Pi's own
   directory walk accepts `.ts` and `.js` files only, so a directory of `.mjs` entries is discovered
   as nothing at all, silently.
   `docs/` ships inside the package too, so a plugin author reads `docs/shell-api/`
   from an installation as well as from the repository (the README links those paths), while
   the suites stay in the repository beside the code they test, under `tests/`. `skills/` ships TWO skills, declared
   once through `pi.skills` (`./skills`), because two model-facing contracts are reused across
   sessions. `skills/image-generation/` is the image workflow, and it is not a single file: `SKILL.md`
   (the router and the ten gated steps), nine `references/` (the six kind references — game assets,
   brand, web, icon families, product and marketing, illustration and story — plus the design stage,
   transparency and formats, and reproducibility), three `assets/` JSON files (the art-bible schema and
   template, the manifest schema) and the Python `scripts/` its steps run. `skills/video-generation/`
   is the video slice's: `SKILL.md` (preflight first, then the phase table), the attribution
   `NOTICE.md`, twenty-eight `references/` in a deferred tree (ten phase files — `plan`, `script-voice`,
   `stock`, `generate`, `clip-craft`, `music-audio`, `compose`, `hyperframes`, `qc-review`,
   `prompting` — one file per option of a section beside its common phase file
   (`voices/{piper,azure,elevenlabs,google}.md`, `music/{freesound,synth}.md`), four per-kind files
   under `workflows/`, and the engine level under `compose/`:
   `ffmpeg.md` plus `hyperframes/{index,composition,animation,cli,design}.md`), four `assets/`
   artifact templates and
   `hooks/triggers.json` — DATA the `Skills+` switch parses and never executes. A phase loads its own
   file and the engine file only when that engine runs, and no `scripts/` ships beside either skill:
   the style guide has none, and a script run through `bash` would escape invariant 9's fixed argv.
   `tests/skills/package-surface.test.ts` pins the exact file list of both, so nothing else can ride along, and
   the image scripts are skill content, never plugin code: the plugin is TypeScript and JavaScript only.
9. **Fixed argv, never a shell string.** Every child (`git`, `gh`, package
   managers) gets a binary plus an argument array with a bounded timeout. Both
   `gh` seams — `lib/issues/gh-issues.ts` and `lib/issues/gh-prs.ts` — spawn through the same
   `execFile`-shaped runner with its argv array and its bound.
   Interactive paths await the async runner; nothing blocks the host event loop
   with `spawnSync`. The API host is part of that fixed argv: `gh api`/GraphQL
   never read it from `GH_REPO`, so every `/prs` `api` child carries
   `--hostname <host>` and its scope's `GH_HOST`, github.com included, and an
   ambient repository's host is read from `gh repo view --json nameWithOwner,url`
   rather than assumed.

   **Every npm install this package runs carries `--ignore-scripts`.** The package spec, the
   prefix and the flags are spelled ONCE, in `lib/shared/sd-binding.ts`: `npm` (or `npm.cmd` on
   Windows) with `install --prefix <agent dir>/npm
   stable-diffusion-cpp-node-api@0.15.0 --no-audit --no-fund --loglevel error
   --ignore-scripts`, plus a manual command that drops only the automation flags. The binding
   needs no lifecycle script — its prebuilt binary ships in the platform package — and the
   flag is what lets the install through a policy that refuses a third party's scripts. The
   image slice's model install and the local `video` entries' binding install are that ONE
   argv, so one install of that binding serves both slices.

   **That prefix is shared, and this package is not its owner (S24).** `<agent dir>/npm` is the
   agent's own extension directory — its manifest is the agent's `pi-extensions` — so
   detection (`lib/video-generation/wan/engine.ts`'s `detectBinding`) answers `manifest: own |
   shared | absent | unreadable` and writes NOTHING: a manifest other extensions own is
   reported, never repaired, and a manifest that stops parsing is a fact to state, not a file
   to fix. The confirmation names that directory when the manifest is shared; after an install
   the binding is re-detected, and a missing, wrong-version or unparsable-manifest answer is
   ONE refusal naming the directory and the exact command, never a claimed success. The prefix
   is never changed, moved or cleaned without the person's decision, and whether npm's own
   install leaves the other dependencies of that directory untouched is not verified here —
   only a real install shows it.

   **The video frames cross the runner seam as a temporary file, never as stdin.**
   `lib/video-generation/runner.ts` accepts only a STRING `input`, so `generate.ts` writes the
   raw RGB frames to ONE temporary file inside the caller's directory and names it as
   ffmpeg's input; the argv stays fixed, the encode is bounded and the directory is removed
   afterwards.

   **One formatter builds every install confirmation (S20).**
   `lib/video-generation/install-confirmation.ts` is the one shape the Piper engine, the Piper
   voices, the Wan binding and model layers and the `HyperFrames` dialog speak through: one
   line per file with its exact byte count, one total, one licence line or one per licence, one
   line per digest policy with how many files follow it, the already-installed line, the
   free-space line when the caller knows the need and the destination, and then the caller's
   own lines — at most twelve lines, and no line's text twice.
10. **There is no worktree document.** A create always lands at
    `<repo-parent>/<repo-name>-worktrees/<odd>`, so the path is the whole record:
    which checkouts this package created and which ODD each one serves. No
    `<git-common-dir>/pi-worktrees.json`, no `records`, no lock file, and no second
    file in their place. `lib/worktree/worktree-registry.ts` answers the one question the
    path answers — is this checkout ours — and nothing reads or writes stored state.
    Two consequences are limits, not open work: a worktree moved somewhere else by
    hand stops being ours (nothing is rewritten to match), and there is nothing to
    migrate or reconcile, so no version boundary can lose a row.
11. **The listing is read-only and has no state.** `worktree_list` reads Git's own
    worktree set and writes nothing, prunes nothing and reads no document: the main
    checkout prints first and unnumbered, then the checkouts under
    `<repo-name>-worktrees` in name order, and `all: true` adds the worktrees Git knows
    outside that directory. A row is the checkout's absolute path — whose last segment
    IS the ODD — and its branch; there is no `odd:` field, no date, no setup or hooks line and no
    state vocabulary. A directory that exists is a worktree and one that does not is
    simply not listed; nothing is reported as `gone` or `missing`, because nothing
    was stored to go stale. The footer counts the outside worktrees it hides.
12. **One identity per worktree: the directory is the ODD.** A create lands at
    `<repo-parent>/<repo-name>-worktrees/<odd>`; `odd` is a required parameter and
    a required plan input (one path segment, refused with `invalid odd name: …`),
    and there is no second identity to override — no `name` parameter, no
    branch-derived naming. `branch` only decides the git branch, created when it
    is absent and adopted when it exists, so two creates for one ODD are refused
    by `worktree path already exists` naming the ODD path. Existing checkouts are
    never renamed and no record is rewritten to match.
13. **A create never waits for its setup.** `worktree_create` and the panel's
    create both plan the chain in `lib/worktree/worktree-setup.ts` and start it through
    `lib/worktree/worktree-setup-runner.ts` as one tracked task per checkout: the task
    spawns the planned command with its own log under the system temp directory
    and persists the state through `recordWorktreeSetup` when the child ends.
    The preparation hooks (`lib/worktree/worktree-hooks.ts`) run before the answer and the
    setup continues behind it; never await the setup in the create path, because
    that is the hang the split removed. Nothing is skipped, and a child that
    never finishes is terminated at its bound. A record a crash left `running`
    stays the honest state. The completion notice belongs to the caller that
    supplied a `notify` (the panel); the tool front supplies none, so a create
    never fires a `ui.notify` its call did not ask for, and a setup problem is
    never reported as a failed create.
14. **The prompt block is append-only.** The `## ODD worktrees` section reaches
    the model only through `systemPromptOptions.appendSystemPrompt`; no handler
    returns a replacement `systemPrompt` (the API drops it) and no existing
    text is removed. The primary session gets one text
    (`assets/prompts/worktree/odd-worktrees.md`); a child and a named agent get none. It is
    idempotent by content and `ODD_WORKTREE_PROMPT=0` suppresses it. The `## Code comments`
    block obeys the same append-only rule and the same idempotency, from
    `assets/prompts/comments/code-comments.md` through `lib/shared/comments-prompt.ts`: it reaches the
    primary session and a `gentle-ai-worker` child, no other child, and the `Comments+` switch
    is its only control, so `ODD_WORKTREE_PROMPT=0` never suppresses it.
15. **A warp waits for this session's own tools, agent tasks AND background
    jobs, and it is queued, never thrown away.** While
    `lib/worktree/worktree-warp-busy.ts` reports a tool still executing, a running or
    queued agent task, or an active job, `/warp` keeps the validated handoff
    PENDING instead of switching, and re-dispatches the same `/warp @<token>`
    from a bounded, unref'd poller once all three workloads are idle, and an
    `agent_settled` handler ticks the pending record once, so a queued warp (also
    one asked while `ctx.isIdle()` is false) starts when the session settles, not
    on the next poll, while the record's `dispatching` guard keeps that boundary
    and the poller from dispatching it twice. The request
    is recorded as pending at QUEUE time, so a second warp in the same turn is
    refused and the pending one is never replaced. Expiry
    (`ODD_WORKTREE_WARP_PENDING_MS`, 30 min default) notifies that nothing moved,
    and every terminal outcome (moved, refused, cancelled, expired, shutdown)
    clears the record. While the record waits it also shows ONE persistent line
    in the zone above the editor (`ctx.ui.setWidget`'s `aboveEditor` placement,
    dim and truncated like Pi's `Steering:` row); that line is cleared on the
    dispatch and on every terminal outcome, so it never outlives the queue and
    never claims a move. When the host cannot paint that zone
    (`ctx.ui.setWidget` absent or throwing), the same one line falls back to ONE
    fixed transcript entry through `pi.appendEntry` and the entry renderer
    registered for it — appended once per record, never once per poll.

    **One surface per request.** The record keeps the answer its painter gave it,
    so the queued answer reports that line and prints NOTHING of its own when a
    surface took it: the row above the editor (or its one fallback entry) is the
    whole message, and the chat never holds a second copy of the same sentence.
    Only a host with no surface at all — no row AND no `appendEntry` seam — gets
    the one `ui.notify` with that same line, because otherwise the request would
    be invisible.

    **A refused carry-copy never blocks the move.** A queued handoff's copy
    (`lib/worktree/worktree-changes.ts`) refuses whole: its own error says
    `(nothing was copied)` and the destination is untouched. That refusal is
    disclosed, never fatal — the warp proceeds WITHOUT the copy, overwrites
    nothing, and appends ONE line naming the copies it could not carry (`details`:
    `copyRefused`, `copiedFiles: []`). A copy that landed anything — even
    partially — stays a hard failure through `failAfterCopy`, because that is
    real state.

    **The dispatch boundary.** A dispatch is only ever attempted into an IDLE
    host: the pending record holds the bound `ctx.isIdle` seam (absent or
    unknown blocks nothing), so a tick that finds the run still live releases
    its slot and re-arms. The host does not reject a slash command sent while it
    streams: the handler would run at once and park in `ctx.waitForIdle()` until
    the whole run settles, so claiming that dispatch would leave the record
    `dispatching` behind a parked handler.

    **The turn boundary.** A queued warp takes effect at the SAME boundary Pi uses
    for a queued input message — after the current assistant turn's tool calls,
    before the next model call. On the host's `turn_end` event, when the run
    itself is the only thing still blocking a pending record (no tool executing,
    no running or queued agent task, no active job) AND the turn that just ended
    executed tools (`event.toolResults.length > 0`), the extension aborts the run
    through `ctx.abort()`, ONCE, and the settle tick then moves the session.
    NOTHING is ever sent to the agent — no steering message, no custom message, no
    instruction text: an instruction can be ignored (the model answers with a
    text turn, and that turn produces no later tool-using boundary for a net to
    fire on) while the abort is deterministic. A turn that ends with no tool
    results is the agent's final answer, so that boundary aborts nothing and the
    run settles by itself. A record with real workload pending, and an idle host,
    abort nothing either. The abort is per record and bounded — one per record,
    never twice — and the `turn_end` handler returns no boundary proposal. It also
    lands BETWEEN provider requests: the boundary decides synchronously, before
    any awaited read, from the activity the record already sampled and the event's
    own tool evidence (an absent or stale sample is the only case that falls back
    to an awaited re-read, and there the abort follows the read only when it
    proves nothing is running), so ending the run never cuts an assistant message
    whose tool cards the host would repaint as failed `Operation aborted` results.
    The queued line is one brief
    sentence and the same text everywhere it appears (`Queued: warp <name> —
    waiting for <the work>`); the unknown-job clause belongs to the expiry notice
    alone. An executing tool comes from the host's
    `tool_execution_start` / `tool_execution_end` pair — an execution with no end
    yet is executing, only top-level calls are counted (so this package's own
    `job_list` probe and any nested call never count), and `session_shutdown`
    clears the counter. Agent tasks come from the presence counters; jobs come
    from the host's `job_list` tool through the same `ctx.tools` +
    `ctx.executeTool` seam `worktree_create` uses. Only a status field of a job
    that says `running` or `queued` is active — `exited 0`, `failed 1` and
    `stopped` are finished — and a missing tool, a failed call or an unknown
    answer is UNKNOWN, which blocks nothing and is never reported as "no jobs".
16. **The card substrate's role tables are the reference's, not a local
    invention.** `TITLE_ROLE`, `FRAME_ROLE` and `BODY_ROLE` in
    `lib/cards/shell-card.ts` mirror `gentle-shell/lib/shell-card.ts`: the label carries
    its tone's role (the accent for INFO, whose plain border cannot carry it), the
    frame carries the same role in both styles (the plain `border` for INFO), and
    a card body is the theme's plain `text`. A change to those tables must be
    diffed against that file before it lands here, and this repo's tests state the
    REFERENCE's roles (`tests/cards/shell-card.test.ts` for all four tones,
    `tests/worktree/worktree-card.test.ts` and `tests/worktree/worktree-cards.test.ts` for the card
    each draws), never a role this package would prefer.
17. **This repo paints last; the only painted inputs it measures are the host's
    key hint and Pi's own Markdown rows.** Rows are wrapped, clipped to the inner
    width with the `…` mark and
    padded as PLAIN text and painted in their role afterwards (`cardBodyRows`,
    `cardLine`), so no painted string this repo composes is ever measured or
    clipped — which is why the `/warp` card's ANSI-unaware fallback clip draws the
    same text as the host's ANSI-aware helpers and copies the host's truncation
    rule (a width of zero or less is nothing; an ellipsis too wide for the budget
    is clipped and emitted itself). One painted input it measures is the host's
    `keyHint`, which the host paints before handing it over (`keyHint` returns
    `fg("dim", …) + fg("muted", …)`): `lib/worktree/worktree-cards.ts:185` forwards it, it
    is measured only by `metrics.visibleWidth` at `lib/cards/shell-card.ts:218`, `:378`
    and `:424`, and the `/warp` path strips that paint at
    `lib/worktree/worktree-card.ts:158`. The other is the file card's document body, which
    Pi's Markdown renderer painted: the card PLACES those rows with the ANSI-aware
    helpers (`cardPaintedRows`, `lib/cards/shell-card.ts:461`) and never paints them
    again (invariant 23). `tests/worktree/warp-fallback-regression.test.ts` states
    both halves: the two seams draw the same text at the same width, and no body
    row ever hands a helper a string THIS REPO painted. The host's key hint is one
    of the two named exceptions above: it arrives already painted, it is measured
    here with the host's ANSI-aware width functions, and this repo then wraps it
    ONCE MORE in
    `dim` when it draws the tail (`lib/cards/shell-card.ts:225`) — a redundant outer
    layer over the host's own paint, harmless, but it means the hint is both
    measured AND repainted here. Write no assertion that no helper ever receives a
    painted string, and none that a painted string is never painted twice: both
    would be false.

    **A heading that must keep its tail fits itself, and the seam is additive.**
    The one-row clip runs head-first, so a parenthetical appended to a detail would
    be the first thing lost. A card whose tail must ALWAYS be read (the CodeGraph
    heading's knobs, invariant 19's card) therefore supplies OPTIONAL
    `subtitleFit(room)` on the card object: it answers the
    `[{ text, role }]` segments to draw in the room the rule leaves, the substrate
    still clips that answer to `room` with no ellipsis, and every segment is
    painted afterwards in the role it names. It is consulted before the ordinary
    segment clip, an answer that throws or is not a list of segments falls back to
    that same clip, and a card that supplies none — every other card in this
    package — is drawn byte for byte as before. No card hands the seam a painted
    string: the answer is composed from plain text, like every other heading.

18. **The `## Code exploration` section is advice, selected by the session's own facts.**
    It rides `systemPromptOptions.appendSystemPrompt` like invariant 14: appended,
    idempotent by heading, never a returned `systemPrompt`, suppressed by
    `ODD_WORKTREE_PROMPT=0`. It is added only when the session already holds the
    `explore_code`, the gate every role text names (in a child, the requested-tools list counts). The text is chosen by role: a primary session gets
    `orchestrator.md`; a child's agent name, read from its own argv
    (`gentle-pi-subagent-<agent>-<random>/`), picks `explore`, `verify`, `worker`,
    `fix` or `judge` (both judges share one); a `review-*` agent gets nothing, and
    neither does any other child, whose agent name is unknown or cannot be read —
    there is no generic role. There is no fallback text either: a role whose file is
    missing or does not open with the heading is no section, never another role's
    text. Every text states when to use which tool, not a tool glossary: each tool's own declaration already says
    what it does, so a text says only *when* (`explore` first, `search` for a name
    fragment, `callers` confirmed by `explore` when the call may be injected, `impact` before sizing,
    handing off or editing shared code, `read` for Markdown docs and the file text the graph omitted (a skill or an ODD
    too, in the orchestrator's text); `grep` for literal text
    and `find` for file names or patterns, and `ls` for a directory's entries,
    are steps of that workflow — `ls` for a directory's entries only in the orchestrator's text, the role
    handed no paths, while the other children receive the files they must read — and no text
    bans any shell command) — the two exploration menus (orchestrator, explore) match each need to
    its step, while verify, worker, fix and the judges keep an order — names only the tools that fit the role, in the role's own
    terms (handoff, allowed edit surfaces, confirmed finding, `initial_review_tree`), and leaves batching
    independent calls to the agent's own base rule. A text names no tool its session does not hold: a numbered step
    naming an absent native tool is dropped and the survivors renumbered from 1,
    `explore_code` being the gate so its step always stays, and a step or a standalone line whose action is the
    native `ls` goes the same way when the session does not hold `ls` (it is named explicitly; no wildcard
    stands in for it). `ls` follows the session's own
    selection: a non-empty `selectedTools` decides it, an empty one lets the requested list add it. The
    section is omitted, for a child role, when the
    session's directory is neither inside an indexed project (`.codegraph/codegraph.db`, the index file
    upstream's `indexExists` reads — an empty `.codegraph/` is not an index) nor a git checkout (`.git`),
    looking upward; an unknown directory keeps it, and the orchestrator's text is never scoped, since it may
    point `projectPath` at another checkout. No text explains how CodeGraph works: indexing, sync and init belong to the
    package (invariant 19) and never to the agent. The tool is support, not authority: it never
    widens a scope, an edit surface or an authorized batch, and scoped re-judgment leaves it aside.
    Only the orchestrator points `projectPath` at another checkout.

19. **CodeGraph runs only with its CLI, in the background, and owns one config
    file.** `lib/codegraph/codegraph-session.ts` is the single wiring point (the extension
    calls `registerCodegraph(pi)` once, with the module Off too) and registers nothing
    but the `tools.json` check when the `codegraph` CLI is not installed or `Codegraph+`
    is Off; the probe runs once per process, so installing it needs a restart. With the CLI: (a) a primary session takes this package's own entry out of
    `mcpServers.codegraph` of `<agent dir>/mcp.json`, once per process, because the native tools replace it —
    the entry with `command: "codegraph"`, `args: ["serve", "--mcp"]`, `exposure: "direct"` and
    `env.CODEGRAPH_MCP_TOOLS`, the four tools the roles name, and no other field but Pi's own
    `enabled: true` default. Any other entry is the user's (a `hidden` server, a value of their own, a per-tool
    `toolExposure`, a field of their own, `enabled: false`) and stays, reported. Every other server and
    field is kept, the file is rewritten only when the entry went, atomically and with its
    permission bits, and an invalid file is left untouched. It is the only toucher of
    the user's MCP configuration; the only writer of the agents' `tools.json` is
    `lib/codegraph/codegraph-agent-tools.ts`, which adds the native names each role text uses — all four in `gentle-ai-explore`
    and `gentle-ai-worker`, `explore_code`, `callers_of` and `impact_of` in `gentle-ai-verify`, `jd-fix-agent` and the two
    judges — and takes back the `mcp__codegraph` server name an earlier version wrote in all six CodeGraph
    agents (never a `review-*` one) and the native `ls`, matched exactly, from any of the six that still carries it
    (this package had added it to `gentle-ai-explore` alone), all through the same atomic writer. A `remove` naming one of them keeps
    the user's decision for that name alone, and
    Off also takes out a `ls` the user had put there themselves, since the file carries no owner marker. `tests/` never touches a real agent
    directory or config home: the shared fixture points both at scratch directories.
    (b) Session start (not `/reload`) creates, rebuilds, syncs or joins the session's
    index and warms its daemon; a
    linked worktree without an index is seeded from the main checkout's and never
    shares it. The decision is by path alone: any git checkout with no `.codegraph`
    is initialised, and no manifest is consulted. An existing `.codegraph` is read
    first through `codegraph status -j`, because `sync` only re-extracts files whose
    content changed and can never backfill what a newer extraction adds: a stamp
    older than the running engine (`reindexRecommended`) or a build that died
    mid-way (`state: failed` | `partial`) is rebuilt with `codegraph index -q` under
    the same init lock, and only a current extraction is synced. A verdict that
    cannot be read is not a verdict — the incremental sync stays the answer — and no
    rebuild starts while another process owns the write (`rebuildInProgress`,
    `state: indexing`, a held lock): that one is reported, never raced. A rebuild
    that fails leaves the previous index in place and is never called ready. The one
    notice names the action taken (`CodeGraph ready: init` | `: index` | `: sync` |
    `: seed`), never a generic `ready`; a warm-up that worked adds no second line.
    A delegated child runs this same decision on the checkout it was given and
    never a wider one: a linked worktree of its own is seeded from the main
    checkout's index, any other git checkout with no `.codegraph` is initialised,
    and a path that already has an index is left alone — which is every child that
    shares a project someone already prepared. The daemon is warmed per route, so a
    delegated child warms the checkout it was
    given when that checkout already has an index, and several sessions on one route
    share the one daemon. (c) A compaction requests one sync, never an init. (d) After a
    successful `edit` or `write` a debounced sync of
    that file's checkout is requested, unless a live daemon watches it. Every write
    goes through the one init lock and the per-project sync lease, so a queued,
    coalesced or failed run is never reported as synced. Verify and the judges (a
    command tool and no file-writing tool) never start an index write. (e) A create
    prepares the checkout it produced or claimed, in the background, through
    `lib/codegraph/codegraph-worktree.ts`: the step starts
    once the checkout's hooks and setup chain were started, goes through this same
    init/seed/index/sync decision and never takes a second one, and adds no line and
    no field to the create's answer, because at call time the create knows nothing
    about it. The CLI is the gate — absent, with `ODD_WORKTREE_CODEGRAPH_INDEX=0` or in
    a read-only role, nothing starts — and the `CodeGraph ready: …` notice belongs to
    the caller that supplied a UI, never to the agent tool.
    Nothing awaits an index, a daemon or the configuration on the host's path, and
    every child is a fixed argv with a bounded timeout (invariant 9).

20. **The design only draws, and it draws what the classifier names.**
    `lib/bash/bash-design.ts` changes nothing but a heading row: it executes, spawns,
    guards, intercepts and shadows nothing, and the destructive evidence of
    `lib/bash/bash-destructive.ts` is presentation: no permission, guard or execution
    decision may read it. A shell API that hands over the call's arguments makes them
    the evidence; without them the heading is the only evidence and a call is named
    only when the heading provably shows the WHOLE text — no `…` abbreviation, no
    `… +N lines` fold, no continuation row, nothing after it but the host's fill and
    hint — and the classifier (`lib/bash/bash-activity.ts`) names exactly one family for
    it. The classifier decides by text and by one order: a deletion outranks everything,
    even a segment nothing can name (the heading claims only what the call provably did);
    below it a segment nothing can name keeps the call generic (a call that runs CodeGraph
    stays `codegraph`), and among the named
    families `codegraph`, `publishing`, `versioning`, `checking`, `formatting`,
    `implementing` and `exploring` rank in that order. What it reads is text it can follow:
    a quoted heredoc body is data (never a flag, a redirect or a substitution), a redirect
    into a file from a read or from plain text is `implementing`, and an inline script is
    named only by what its own text proves (`lib/bash/bash-inline-script.ts`). The three read-only shell tools the same design paints (`grep`, `find`, `ls`)
    are headed `exploring` whatever they read, and a read-only heading that cannot be
    proved is returned unchanged: those three have no generic word of their own. The
    line also declares `read` and `write` (`lib/bash/bash-design.ts`) even though the design draws
    nothing for either: `exploring` names what a SHELL COMMAND does, and a read runs no
    command. The declaration is what lets the file card ask the API about a read or a
    write, and the rows of both come back byte for byte. Any
    other case, a row with no fill to pay for the word included, keeps the host's `$`
    or its own `<glyph> <tool>` exactly as drawn, and a tool the design does not cover
    is returned untouched. The design never throws and never mutates its input. The
    CodeGraph card (invariant 19) keeps its own resolver for `codegraph …` rows and follows
    this same line, never a module switch;
    this package registers no other tool-renderer resolver for `bash`.

21. **CodeGraph adds no reminder.** `assets/prompts/codegraph/` is the whole of what asks a
    model for the tool: no module appends a text part to a finished tool result, registers a
    lifecycle hook to nudge a session after the fact, or adds a message, a block or a
    notification the model can read. The reminder about a call that landed in another
    checkout was removed — every role text already names
    `explore_code` and its `projectPath`, so it repeated a rule the model
    had — and nothing replaced it. What the index does speaks to the USER through
    `ctx.ui.notify`; the model learns CodeGraph from the `## Code exploration` section alone
    (invariant 18), and no test may assert a reminder.

22. **The tool guards read text and paths, fail open and add no surface.** The
    `tool_call` handlers decide three things — two of the worktree entry's, in
    `lib/worktree/worktree-guard.ts`, and one of the skills entry's, in
    `lib/skills/skill-read-guard.ts` — as pure functions, and a call they cannot
    judge passes.

    **`bash`** (`decideBashGuard`): a call whose command contains `git … worktree
    add` in any cwd is refused, and, only when the command
    runs in the principal checkout (its root is the parent of the git common dir) AND
    that checkout is on the repository's default branch, so is a switch that leaves
    that branch. **And so is a command that would write a commit onto that branch**
    (`commit`, `merge`, `rebase`, `cherry-pick`, `revert`, `am`, and `pull` unless
    `--ff-only`, because a fast-forward writes none; a verb's own no-commit form —
    `commit --dry-run`, `merge --ff-only`, `rebase --abort`/`--quit`, `pull --ff-only`
    — passes, while `commit -n` does not: git spells `-n` `--no-verify`, and it writes
    the commit), refused only in the SESSION's own
    primary checkout while it is on the repository's default branch: a linked worktree
    is never a primary checkout, a commit in another repository is not the session's
    own, a cwd outside version control places no primary checkout, and a primary
    checkout on any other branch commits freely — a feature branch checked out there is
    legitimate work, not a violation. Its one sentence names the checkout root and the
    branch it read, and nothing it did not. Detection is text only: no script, alias or
    file is read. Seams:
    `repoIdentity`, `defaultBranch`, `currentBranch`, `pathExists`.

    **`edit` and `write`** (`decideWriteGuard`): a call whose `path` lies inside the
    principal checkout of the SAME repository as the session's cwd, while that
    checkout's current branch (read fresh, never cached) is the repository's default
    branch, is refused with one sentence: `<path> is in the primary checkout on
    \`<default>\`. Work in a worktree (\`worktree_list\` / \`worktree_create\`).` The
    path is judged by its existing parent directory, realpath-resolved (the only disk
    read: no file content), and by the checkout that owns that directory, so a linked
    worktree or nested repository inside the principal directory passes. Everything
    it cannot place passes: a path outside every repository, **a path under the OS
    temp directories (`os.tmpdir()`, `TMPDIR`, `/tmp`, `/var/tmp`) even when a
    scratch repository lives there**, a path in another repository, a path in a linked
    worktree, a session cwd outside version control, an unreadable identity, a detached
    HEAD, another branch, an unresolvable default branch and a bare or separate git
    dir. A temp path is settled before any git read, and so is an ODD artifact: **a path
    below an `odd/` folder is never refused**, on any branch, because that is where an
    ODD is written down — the folders decide, by the file card's own identity
    (invariant 23), so a nested `odd/` is one and a file named `odd` is not.

    **A skill read** (`decideSkillReadGuard`, registered after the worktree guard's so that
    one decides first): a `bash` call whose reader (`cat`, `head`, `tail`, `less`, `more`,
    `bat`, `batcat`, `nl`, `awk`, `sed` without in-place, also behind `timeout`, `sudo`,
    `env`, `command` or `bash -c`) takes a skill file — a path below a `skills` folder, by
    the file card's own identity (invariant 23) — is refused whole, naming the first such
    path and the `read` tool. It reads no file and spawns no child; a quoted mention, a
    heredoc body, `grep`, `rg`, a write and a `$VAR` path pass. **And the same rule's other half**
    (`lib/shared/artifact-read-full.ts`): a `read` of a `.md` below a `skills/` or an `odd/` folder has its
    `offset` and `limit` DELETED from the host's `event.input` before the tool runs, so a skill or an
    ODD is delivered whole and never half a procedure. It blocks nothing and answers nothing. Both
    observations follow the `Skills+` module switch — OFF by default — and touch no worktree surface.

    **Both worktree guards (the `bash` one and the `edit`/`write` one) judge the primary session only**:
    creating a worktree and leaving the default branch are the orchestrator's actions, so a subagent
    child (`GENTLE_PI_AGENTS_CHILD=1`, read per call) passes both. The skill-read guard and the
    whole-read rule still apply to every session that has `Skills+` on.

    No guard ever throws (a throwing `tool_call` handler blocks the tool), an
    unreadable repository leaves only the `bash` worktree refusal active, and the
    default branch is resolved lazily and memoized per checkout.
    `ODD_WORKTREE_GUARD=0` takes the two worktree guards and the skill-read refusal away, like
    `ODD_WORKTREE_PROMPT=0` for the prompt blocks, and the switches decide first:
    `Worktrees+` off leaves the two worktree guards out at registration and `Skills+` off —
    its default — leaves the two read rules out, each at registration, so neither the
    module nor the environment variable can be worked around from a call; no
    other value, option or config file does, and they register no command or tool name (invariant 3). Each refusal
    names the tool that replaces the blocked action, and the prompt block (invariant
    14) is what keeps the agent from reaching them, so a change to one is read
    against the other.

23. **The file card only draws, and it claims exactly three tools.** `read`, `edit`
    and `write`, and no fourth: `lib/files/file-card-resolver.ts` registers one resolver
    through the host's `registerToolRenderer` hook, hands every row of every other
    tool back exactly as the chain resolved it, registers nothing when that hook is
    absent, and leaves a host without a usable measurement seam its own rows. What a
    call heads as comes from its `path` alone, through the pure functions of
    `lib/cards/skill-odd-card.ts`: a skill is anything below a `skills` folder, an ODD
    artifact is anything below an `odd` folder, both read as path components with
    both separators, and a path that names both is decided by the marker closest to
    the file. The file's own name decides no identity — a skill's references are part
    of the skill — and the three tools are one shared claim (`FILE_CARD_TOOLS`), so a
    `grep` or an `ls` that names such a path is still the activity design's row. The card states that identity's mark and label, the tool,
    the path and — for a read only — the line range the call asked for. A path
    naming neither identity is the chain's own row, and so is a row of one of these
    three tools while the API's line answers with anything but this design.

    **The host's shell is fixed per tool name, so the card reproduces its box.**
    `registerToolRenderer` decides per TOOL NAME and never sees a call's arguments,
    so a resolver's `renderShell` is fixed for every call of a tool. Declaring
    `self` — which this card does for the rows it draws — takes the host's own box
    off all of them, so a forwarded row is drawn as the host would have drawn it:
    inside the host's box — `Box(outputPad, 1, bgFn)`, one painted blank row above
    the call and one below the result, in `toolPendingBg` while the call streams,
    `toolErrorBg` once its result failed and `toolSuccessBg` otherwise — for a row of
    a default-shell renderer (`read`, `write`), and untouched, with no box, no
    padding and no background, for one that frames itself (Pi's `edit`).

    **The jobs, image and CodeGraph cards claim their tools on every answer,
    because Pi never asks twice.** The host resolves a tool's renderers ONCE, when it mounts
    the card (`interactive-mode.js` hands the definition it resolved to
    `ToolExecutionComponent`), so a `Card tool` gate read at resolver time could
    only ever reach the next card. The gates are therefore read INSIDE the
    component's `render(width)`, which the host does run on every frame, and both
    cards draw the host's own rows for every answer but `activity`:
    `bash_background`, `monitor`, `job_stop` and `job_list` have no renderer of their
    own, so `lib/files/file-card.ts` reproduces the host's fallback itself —
    `formatToolCallWithArgs` for the call, `createResultFallback` for the result
    (read with the host's own `sanitizeBinaryOutput(stripAnsi(...))`), inside the
    same reproduced box, whose ONE closing blank is the call's only while no result
    follows and the result's afterwards; the image card is that same case exactly —
    `image_generate` has no renderer of its own, so it reproduces that fallback for
    both halves, and hands BOTH back when the answer's summary line
    (`image_generate · <model> · <mime> · <bytes>`) and its `saved:`
    line are not the ones it can read; the CodeGraph card hands the row to the
    chain's own renderers, captured by reference when the card was built, and
    reproduces that same fallback for a tool whose definition resolved none (Pi's
    own `codegraph`, which declares `renderShell: "self"`: its rows are drawn bare,
    with no box) or whose renderer throws, exactly as the host catches it. `bash` is
    the exception: its call is decided per COMMAND, which a resolver never sees, so a
    bash row is wrapped only while the line already claims it and a bash call that
    runs no CodeGraph keeps the host's very component — rows, mouse handling and all
    — on every answer. One row of difference is expected and is the host's own: a
    self-framed tool gets the host's separator blank row above it, exactly as the
    file card's forwarded rows already do.

    **The CodeGraph card owns the `codegraph` tool and the six native tools, and heads
    them all with one combined heading.** `lib/codegraph/codegraph-card.ts` claims `codegraph`
    and the six tools this package registers — `explore_code`, `symbol_search`,
    `callers_of`, `impact_of`, `changed_tests` and `run_tests` — by their registered names alone, read from
    `CODEGRAPH_NATIVE_TOOL_NAMES` and the one short-name table of
    `lib/codegraph/codegraph-card-preview.ts`. No other name is claimed: an MCP spelling of them,
    another server's tool,
    `codegraph_node` (dropped from the entry), the upstream `codegraph_status` and every
    ordinary tool keep their own rows. `lib/codegraph/codegraph-mcp-config.ts` keeps its
    four-tool allowlist as the fingerprint of the entry it takes back out, while
    `lib/bash/bash-design.ts` builds the `Card tool` line's
    `CODEGRAPH_TOOLS` from that same list — so the line can never cover fewer tools than
    the card draws, and a name added to the card reaches the line in the same edit. Every one of them, and a `bash` call whose command word is
    `codegraph`, wears the one heading: `<mark> <short> · <field> (knobs)` for a native
    tool — the short name its card paints (`explore`, `search`, `callers`, `impact`,
    `affected`, never the registered one) and the argument its own definition names (`query` for
    `explore`/`search`, `symbol` for `callers`/`impact`, `files` for `affected`: that list's
    entries joined with `, ` in the order the call sent them, and no field when it sent none) —
    and `codegraph · <operation> ·
    <query> (knobs)` for the `codegraph` tool, a `bash` card naming the command itself
    instead (S1); then, for a native tool, the explored checkout's last segment when `projectPath`
    names another one (S4 of the earlier feature, still a trailing ` · <segment>`; a
    `file` argument is a knob, never a segment), and the knobs the call ITSELF set —
    `explore`: `maxFiles`; `search`: `kind`, `limit`; `callers`: `file`, `limit`,
    `offset`; `impact`: `file`, `depth`; the `codegraph` tool, `affected` and `bash`: none — in that
    declared order, in one parenthetical, in the subtitle's `muted` role. A knob
    nobody passed is never invented, and the parenthetical is kept whole while the
    FIELD is what the one-row clip truncates (the `subtitleFit` seam of invariant 17),
    in both styles the shell offers and at both content levels the substrate reads.

    **The API's design selection is the one switch, and this card owns none of
    it.** The card is painted while — and only while — the API's published
    reader answers that this package's activity design draws the tool being
    painted. That reader is `api.resolveToolDesignSelection(tool)`, reached from
    the `Symbol.for("odd-worktree/shell-api/v1")` slot after its schema and version
    gate (`lib/files/file-card-resolver.ts:51`, `:160`) and never imported, and the
    answer that paints is `{ kind: "design", design }` with
    `design.id === "odd-worktree.bash-activity"` (the id at
    `lib/files/file-card-resolver.ts:54`, the decision at `:78`). `native`, `missing`,
    `not-covered` and any other design hand the row back to the host, its box and
    its key hint included. The question is asked per painted tool, on every frame,
    never cached, which is what repaints a card already on screen after a
    mid-session switch. It fails OPEN: the reader is an
    OPTIONAL member of the published object, so a shell API older than 0.7.0 — or none
    at all — cannot answer and an answer this build cannot read is unreadable, and
    in both cases the card paints exactly as it did before it joined that line: an
    unavailable gate never hides a row, and nothing here throws. The answer, the
    card style slot (`lib/cards/card-style.ts`) and the content level
    (`lib/cards/card-content.ts`) are read at paint time, inside the component's
    `render(width)`. The card only draws: it adds no command, no tool and no
    customize row of its own.

    **The document body is Pi's own renderer.** An expanded — or previewed —
    Markdown document is drawn by `Markdown` from `@earendil-works/pi-tui`
    (`markdownRows`, `lib/files/file-card-markdown.ts:116`) with a theme table
    (`fileCardMarkdownTheme`, `:82`) that gives every Markdown element a theme ROLE
    (the table is `MARKDOWN_ROLES`, `lib/files/file-card-markdown.ts:26`:
    `heading`→`mdHeading`, `listBullet`→`mdListBullet`,
    `code`→`mdCode`, `codeBlock`→`mdCodeBlock`, `codeBlockBorder`→`mdCodeBlockBorder`,
    `quote`→`mdQuote`, `quoteBorder`→`mdQuoteBorder`, `link`→`mdLink`,
    `linkUrl`→`mdLinkUrl`, `hr`→`mdHr`, and the text attributes from the theme's own
    handlers). Those rows arrive ALREADY PAINTED, so invariant 17's exception is the
    host's own: the substrate PLACES them with the injected ANSI-aware width
    (`cardPaintedRows`, `lib/cards/shell-card.ts:461`) and never re-paints them with a
    body role, while the frame, the background and the padding stay ours. A host
    with no TUI package, a renderer that throws and a document that draws no row
    all fall back to the wrapped plain source, unstyled.

    **What document a call draws is its own answer.** A `read` draws the text it
    returned, a `write` the content its call carried, and an `edit` the fragment it
    leaves behind (`editedFragment`, `lib/cards/skill-odd-card.ts`): its `edits[].newText`
    in the call's own array order, joined with one newline, or the legacy top-level
    `newText` when the call states no array, with no non-string entry stringified.
    `oldText` is never read, because the removed text is exactly what that document
    must not show — no hunk header, no gutter, no `+`/`-` marker. That fragment is
    also the edit's plain fallback, so a host without the renderer is answered by the
    same text rather than by the diff. An edit that leaves no non-whitespace text (a
    pure deletion) draws no document at all: it keeps the rows it has, the diff the
    host carries (`details.diff`) — its own text when it carries none — with no
    invented placeholder, and a failed edit keeps its error rows.

24. **No session path waits on `gh`, and every `gh` reach is deferred.**
    `session_start` DISPATCHES the `gh` gate as tracked startup work under the
    generation the dispatch captured and never awaits it, so opening a session or
    switching to another one spends no child process and no network call there —
    and a host without the CLI dispatches no gate at all, because the three GitHub
    surfaces were never registered. What the gate does off that path is one local
    `git rev-parse` for repository-ness and the `gh` health read only when that
    answers yes; a late answer from a session that has ended sets no state and
    notifies no UI. `/issues` and `/prs` take that same verdict when they open
    instead of
    starting a second probe, and each asks its own question about its OWN cwd when the
    session's answer was only a non-repository state. In the rail, `lines()` and
    `meta()` keep their synchronous contract: they read ONE in-memory snapshot and
    only schedule the refresh — and the second read (the rail's pull requests,
    `lib/issues/gh-prs.ts` `listRailPullRequests`) is only ever SCHEDULED by a frame:
    the work itself runs through the extension's async loader, and the persisted
    entry is touched there alone.
    `tests/issues/issues-command.test.ts` pins it with "the
    awaited session_start resolves while the injected gh runner is still pending"
    and "a session outside a repository makes no gh call at startup, and stays
    silent"; `tests/issues/issues-section.test.ts` with "a frame never waits" and "without
    the gh CLI the GITHUB section is never added to the rail";
    `tests/issues/prs-command.test.ts` with "a section the host was drawing asks for a
    read, dispatched and never awaited" and "a hidden section starts no read at
    session start".

25. **A persisted cache entry never defeats the count invariant or the full-read
    TTL.** The disk half (`lib/issues/issues-cache-store.ts`) stores what the plan needs
    and moves `fullAt` only on a full apply, exactly like the in-memory clock. The
    loader hydrates an entry only for the identity it just proved, only while the
    in-memory cache is cold for it, only when its stored `fullAt` is inside the
    ten-minute bound, and never when it is `inconsistent`: an entry that fails any
    of those is not hydrated at all, so `plan` still answers a FULL read and
    persistence cannot turn a stale or untrustworthy entry into a fresh one. The
    document is keyed exactly as the memory cache keys its own entry
    (`<host>/<owner>/<repo>`), so no entry is served under another repository's
    name. The write is fire-and-forget — one in flight, one latest-wins pending
    slot, offered only by a read that is still the newest one STARTED — so a slow
    disk postpones no read and an older answer never overwrites a newer one.
    `tests/issues/issues-cache-store.test.ts` pins the document (round trip, a delta keeps
    `fullAt`, the identity bound, and silence on a malformed, hostile or
    uncommittable document); `tests/issues/issues-section.test.ts` pins "a warm identity
    survives a process restart, so its first read is a delta", "a stored entry past
    its full TTL, or inconsistent, is still read whole", "a held save defers no
    read, and the newest entry waits behind it instead of interleaving" and "the
    cache survives a session_shutdown/start pair, so the next read is a delta".

    **The rail's pull-request entry cannot fake a number either.**
    `lib/issues/prs-rail-store.ts` persists the two bucket ROWS, each bucket's TOTAL and
    when they were read, never the count: the header's `M` is the distinct numbers
    in mine ∪ review plus the remainder of each total, DERIVED on load from what the
    document holds (the count itself is never written), so a stored entry can never
    contradict what is painted. A total below the rows it came with, or one that is
    not a count, is ignored and the rows stay the floor — exactly the rule the live
    read obeys — so 50 rows with a total of 52 is `52 pr` before a restart and after
    it. The document is versioned (the totals moved it to version 2, and a document
    of an older version is SILENCE, a cold cache, never an error). The extension
    hydrates the stored entry from the section's async loader so a cold start paints
    it at once, under its own `syncedAt` (it never passes for a fresh read and never
    defeats the TTL) and never for a settled state; the live read then replaces it,
    it is also the fallback for a read that failed, and the extension writes an
    entry only from a successful read in the generation that asked, and drops the
    entry's identity (so it is never hydrated back) after a mutation made in
    `/prs`. Both settlements of that read — the stored one and the live one — ask
    the section's own notifier (`onRefreshed`) for the frame the new count is
    painted by, exactly like the issues read, so the header never keeps an old
    number until some unrelated event produces a frame; a frame itself never asks.
    Keyed exactly as the rail keys its own reads (`<host>/<owner>/<repo>`),
    bounded to the eight most recent identities, written as a temp file plus a
    rename, and read only from the async loader. `tests/issues/prs-rail-store.test.ts`
    pins the document, the totals it derives from and its silence;
    `tests/issues/prs-command.test.ts` pins the fallback paint, the totals that survive a
    restart, the invalidation after a mutation, the repaint the settled read asks
    for and that no temp file is left behind.

26. **The rail's timed refresh exists only while the section is drawn.** With a
    floor named, `lib/issues/issues-section.ts` keeps ONE self-scheduled, unref'd timer at
    that floor: a DRAW arms it (`lines()` or `meta()` — a collapsed section is a
    painted frame too), its own fire re-arms the next floor, a read already in
    flight owns that instant, and it stops by itself the moment the section leaves
    the drawn window, so a section the host stops painting keeps it no longer than
    that window. `invalidate()` and `dispose()` clear it, which is what a session
    boundary performs. That one timer serves BOTH reads: the pull-request read is
    asked behind its own TTL and its own one-read-in-flight guard, inside the same
    drawn window, so a fresh issues snapshot never keeps an aged `pr` count on
    screen and a hidden section asks for neither. A section nobody draws keeps no
    timer, spawns nothing and
    reads nothing. `tests/issues/issues-section.test.ts` pins "a drawn section reads on its
    own timer at the floor, one read per floor", "the timer never overlaps a read,
    and it stops once the section is not drawn", "invalidate and dispose clear the
    timer, and a queued callback is inert", "a drawn section reads on the
    extension's own 20 s timer, and activity adds nothing" and "a hidden section
    makes no gh call, and the drawn window gates the activity hooks".

27. **A forced refresh happens only after a mutating `bash`, behind its cap.**
    Two conditions are required together: the finished tool is a `bash` call whose
    command text the pure classifier (`lib/issues/issues-bash-mutation.ts`) proves writes
    an issue or a pull request, and the section is drawn — inside its window, for
    the session this rail belongs to. It bypasses the frame TTL and the activity
    floor, never the caller's anti-storm cap, and never a read already in flight,
    so one result starts at most one read per cap. Both reads go with it: the
    forced read also asks the pull requests (`ensureFreshPullRequests(0)`), behind
    their own one-in-flight guard, which the issues cap does not govern. The
    classifier is text only: no
    child, no file, no clock, no cache, and it never throws; a mutation merely
    MENTIONED in an argument, and a read such as `gh issue list`, names no write.
    `tests/issues/issues-bash-mutation.test.ts` pins the classifier;
    `tests/issues/issues-section.test.ts` pins "a mutating bash result forces one read,
    capped to one per 5 s", "a mutating bash named under `tool`/`args` forces the
    same read" and "a hidden section forces no read, and a mutating result after
    shutdown does nothing".

28. **A missing `gh` CLI removes the three GitHub surfaces; a non-repository cwd is a
    settled state.** The CLI question is answered ONCE, at registration, by a local
    `PATH` walk (`lib/shared/which-command.ts`) with no child process: absent, `/issues`
    and `/prs` are never registered and the `GITHUB` section is never added to the
    rail, so there
    is no line, notice or refusal to draw for it — nothing appears, because nothing
    was registered — and every other surface keeps working. The panel's own host
    shortcut is bound only when that command actually registered, so the gate
    leaves no dead key behind: `alt+i` by default, `GENTLE_PI_ISSUES_KEY`
    overriding it when that variable holds a non-empty string, bound once at load
    through `pi.registerShortcut`, its handler the command's own invoked with no
    argument and the session context — the picker's silence applies unchanged to a
    host with no `registerShortcut` and to one that throws from it. `/prs` has no
    host shortcut at all, so the gate has no key to leave behind for it. The path
    guards that
    remain (the gate, either command's own probe, the rail's read) are defence in depth
    for a `gh` that disappears after load: they still fail closed with no child, and
    the rail's `gh CLI not installed` `dim` line is that case alone. A cwd outside a
    repository is one short `dim` line — `not a git repository` — and a checkout that
    IS a repository but has no remote is its neighbour: one short `dim` line, `not a
    GitHub repository`, drawn from gh's own `no git remotes` refusal (there is
    nothing to resolve FROM) instead of its long failure sentence.
    A `dim`/`muted` error snapshot is a STATE, not a failure to retry: no later frame,
    no activity read, no timer and no forced read starts there, and only a session
    boundary supersedes it; a non-repository cwd costs the one local `rev-parse`
    every surface makes and no `gh` call, and the no-remote one costs that plus the
    `gh repo view` probe the session gate already runs and never a read. `tests/shared/which-command.test.ts`
    pins the lookup;
    `tests/issues/issues-section.test.ts` pins "a non-repository line is a state, so no
    frame and no activity read", "a settled (dim) state owns no floor timer" and
    "without the gh CLI the GITHUB section is never added to the rail";
    `tests/issues/issues-command.test.ts` pins "without the CLI neither the command nor the
    rail section exists" and "the decision costs no child process, at load or at
    session start".
29. **One message card, a DRAWING shim gated by this package's own `Card message` line, and it
    never touches the host's text.** `lib/cards/user-prompt-card.ts` wraps
    `UserMessageComponent.prototype.render` — the host class this package patches, because Pi
    publishes no extension seam for a `role: "user"` entry — through
    `lib/shared/host-render-shim.ts` and a `Symbol.for` cell of its own, so `/reload` replaces only the
    live logic and a second session never double-wraps. It draws the human's own PROMPT as a
    `✿ Jona · HH:MM` card (a stored name, `You` while none is stored; tone `info`, the frame and
    the title in `accent`, the separator and the clock in `muted`; the component's own `timestamp`
    when Pi restored the prompt, else the clock captured once at its first paint, else no subtitle),
    on the card substrate, in the shell's live style (`float`/`neon`). **The assistant's answer is
    deliberately NOT a card**: a frame around output puts its gutter and its rails in the way of
    copying a command, so `AssistantMessageComponent` is never patched. Its ONE stated exception to
    "never touching the host's text" is the ` ❯ ` mark an extension transformer prepends to a user
    message: the card's Markdown clone wraps the host's composed `transform` and consumes exactly
    ONE leading ` ❯ `, so the body re-wraps at the frame's full inner width, a person who typed `❯`
    keeps their own character and a prompt no transformer decorated is drawn byte for byte as
    before. Every refusal — `Card message` on `default`, an absent or throwing shell API, a width
    below six columns, a Markdown shape that is not Pi's — hands the host's own rows back BYTE FOR
    BYTE, fail CLOSED. The gate is `cardMessageOn()`, asked INSIDE the patched `render` on every
    paint and never cached, so a flip repaints a prompt already on screen; a successful install asks
    the API for ONE `requestRepaint`, and the wrapper is re-installed on `session_start` and
    restored to the original `render` by reference on `session_shutdown`. Pi's OSC 133 prompt-zone
    markers are re-emitted once on the card's first and last row and never on the native path. It
    adds no row, command or design of its own: the one `Cards` row it follows is the `Card message`
    line's, which the surface invariant 3 lists once. `tests/cards/user-prompt-card.test.ts` pins the gate
    and its live flip on one instance, the byte-for-byte native answers, the accent cells in both
    styles, the zone markers and the wrap-once/uninstall-by-reference claims.
30. **ODD activity seeds the session name only where there is none.** A `write` or
    an `edit` that lands on an `odd/tasks/<name>.md` document names an UNNAMED session
    after that ODD (`file-card-heading` -> `File card heading`,
    `lib/odd/odd-auto-identity.ts`), and it never does more than that: the name it sets is the
    latch every later call reads, so a declared subject and a human rename are left alone
    exactly like its own first answer — session identity still owns the name, and this
    package only answers when nobody has. A `read`, a failed write, a non-ODD path and a
    host without the accessors name nothing. `tests/odd/odd-auto-identity.test.ts` pins the
    rule and `tests/odd/odd-auto-identity-wiring.test.ts` the wiring.

31. **The ODD panel is ONE flat listing, with a checkout cell on every row and a
    count of the rows.** `lib/odd/odd-view.ts` hands the caller's elected groups to
    `lib/odd/odd-listing.ts` and draws the entries it answers, in that module's ONE
    comparator — most recently created or modified first, then the name, then the
    checkout, all code units — so a row's label and its place are decided once for the
    panel and the degraded `/odd` menu. Nothing divides the list: no checkout header
    row, no fold state, no chevron, and `enter` folds nothing. Each row reserves the
    pane's RIGHT-hand cell for the checkout that holds its copy — `main` or the
    worktree's own name, in the muted role the `ODD` rail uses for its own metadata —
    and a pane too narrow for both shortens the NAME, wrapped while it has room and
    then cut with the pane's own ellipsis, never dropping the checkout. The
    title counts the listing (`43 documents`), and a live query narrows the rows on
    screen, never that count. `a` decides WHICH checkouts are candidates — the
    session's registered worktrees or every worktree Git lists — by having the caller
    reload the model in the scope it names; it folds, adds and removes nothing inside
    the list. The rail's heading answers its own count through `meta()` — `N odd`,
    `N odd · stale` — and starts no read. `tests/odd/odd-view.test.ts` and
    `tests/odd/odd-panel-wiring.test.ts` pin the rows, the checkout cell and the order;
    `tests/odd/odd-rail-section.test.ts` (S7) pins the rail's own shapes.

32. **The shell API is native.** `lib/shell-api/` is this package's own code — no
    nested package, no manifest of its own, no second copy anywhere, and no
    copy-into-this-package rule: it is edited like any other module (its public entry
    is `lib/shell-api/index.ts`, its Pi-side factory `lib/shell-api/extension.ts`).
    What never changes is the COMPATIBILITY SURFACE, because third-party plugins and
    users' saved choices depend on it: the slot
    `Symbol.for("odd-worktree/shell-api/v1")` publishing a frozen object at module
    load (schema `odd-worktree/shell-api`, version 1, `VERSION` 0.17.0, twelve
    members), every `Symbol.for("odd-worktree…")` key, the
    `odd-worktree:shell-ready` event, `shellApi()`/`onShellApi`, and the
    `<config home>/gentle-shell-bridge` store directory — all exactly as they were, so
    a plugin that reads the slot keeps working through this package alone and a user
    keeps every saved choice. Every entry loads it at module load, before it registers
    anything — the core entry `extensions/odd-worktree-tools.ts` imports
    `../lib/shell-api/extension.ts` and calls that factory before any surface of its own,
    and each group entry imports `../lib/shell-api/api.ts`, which publishes the slot — so
    the slot is published before anything here looks for its object. There is NO external
    dependency and NO import by package name anywhere: the root manifest names no
    `dependencies` at all. An INCOMPATIBLE object already on the slot (another plugin
    published first) leaves
    this package's whole surface UNREGISTERED — no command, no tool, no section, no
    design, no row of its own, no second attempt (the API's own plumbing rows, such
    as the `Sections` visibility line, still arm for a host that has `gentle-pi`, as
    they always did) — and the package says so ONCE in its own
    words, naming the slot, the schema and version it actually holds, and the
    surfaces that are off. Its surfaces still arm only for a host that has
    `gentle-pi`, the package registering `/gentle:customize`: without it nothing arms
    and the package says so once per continuous absence (a host that appears and
    disappears again earns a new notice), naming `gentle-pi` and what is off. Neither
    notice is silent. The missing-host case leaves the commands and tools working; the
    foreign-object case does not (it takes the whole surface down, as stated above),
    and describing that object can never throw, because it is another plugin's. Its tests are
    `tests/shell-api/*.test.ts` and `tests/shell-api/*.test.mjs`, run by
    `npm run test:shell-api` on the `engines` range, `^22.19.0 || >=23.6.0` (the suite is
    TypeScript), in CI on 22.x
    and 24.x, while the shell API's core never runs in the package's main suite at all (the fixture
    stubs the one import). A second copy of this API loaded in the same process
    shares the global state ("first wins"), so this package's own surfaces are unaffected;
    the only visible difference is which copy's words a shared notice such as the
    missing-`gentle-pi` warning uses (whoever runs it first). That
    harmlessness is a property of the shared state, so the SHAPE of every
    `Symbol.for` slot is frozen too, not only its key — including the values cached in
    it. An older copy re-validates a slot by a field and overwrites it when the field
    is missing, so a field nothing here reads any more (`adoptedMessages` in the
    message-design adoption state, `owner` in the tool-design index and its
    `TOOL_DESIGN_INDEX_SHAPE` stamp) stays, and the plugin-line attribution kind
    stays `shell-api`, because an older copy writes and reads it.
    `tests/shell-api/message-design-adoption.test.ts` and
    `tests/shell-api/compatibility-regression.test.mjs` pin the adoption slot, the
    attribution kind and a foreign object that throws when described.

33. **The tasks board is ONE append-only journal: its MANUAL moves are any session's and ask first, while its automatic paths stay the owner's.**
    `/tasks` (`alt+t`, moved by `GENTLE_PI_TASKS_KEY`) is transversal like `/files`: git is its only
    requirement, it takes no module switch, and `gh` serves only the PR view, the issue view, `o open pr` and `i open
    issue`, as fixed argv with a bounded timeout — an absent CLI is an answer (the number is typed instead, and each
    view says it has no list), never a throw. The board is `<git-common-dir>/pi-tasks-board.jsonl`, one per clone, so
    every worktree and session shares it; this is not
    a worktree record, which invariant 10 keeps document-free. It is an APPEND-ONLY journal: one JSON record per
    line, one `appendFileSync` per change, and the file is never rewritten, so no session can overwrite another's
    work and no lock exists at all — a lease lock was tried first and could lose an acknowledged write when a
    holder paused before its rename. The board is folded from the records (`create` adds one,
    `update` changes named fields, `delete` removes one), and the FOLD, not the writer, decides: it allocates
    the ids in file order and applies a record only while that record's own `when` still matches, so a stale
    move or release is a no-op instead of an undo; a `when` that names a field a task does not have is damage —
    refused on read and never written — because an absent field compares equal to null. `rev` is the record count and `nextId` the highest id plus one. An append is not yet a
    change: the store reads BACK what the file holds and replays the transition against the fresh board until
    its own values are the folded state, which is what makes two simultaneous creates take two different ids and
    stops a paused write from undoing an acknowledged one, and it and a journal with any line that
    does not fold is REFUSED and left byte for byte as it was — never folded into a smaller board, because the
    person would take the missing tasks for their own deletions. Blank lines carry nothing and are skipped
    wherever they sit; a last line with no newline is refused rather than appended onto. Every transition is a pure function of
    `lib/tasks/tasks-board.ts`: only a backlog task is edited or sent, and a send takes the FRESH document's word, so
    a task another session already took is never sent twice.
    **The panel's views (S1, S3, S4, S7, S8, S9).** Creating, editing, the PR selection and the issue selection are VIEWS
    of the one panel: the body is replaced — every row between the frame's title rule and the frame's own footer row, at
    the panel's inner width — while the frame `Tasks · <project>`, its footer row and its bottom rule stay, and no view is
    a second box, a centered placement or a gap row. The create/edit view holds TWO fields, a single-line `Title` and a
    multi-line `Description`, under a focus marker and a caret, and a NEW task's description comes PREFILLED with the
    shape of a proposal — `# Problem Statement`, `# Proposed Solution`, `# Alternatives Considered`, `# Additional Context`,
    one bare heading per line plus a last empty line — as real text that is typed over, deleted and saved like any other
    text, so a save nobody edited keeps the four headings (tasks-form-corrections S1); its footer is
    `tab field`,
    `enter newline` while the description is focused (on the Title `enter` does nothing and is not offered, S5),
    `ctrl+s save`, `alt+c clear` both fields while there is something to clear, `alt+i issue`, `alt+u unassign` where an
    issue or the mark can be cleared (the create flow included), `esc cancel`, plus `↑/↓ scroll` only
    while the description scrolls; what a save writes is the one text format, the title, a blank line and the
    description. tasks-issue-flag S1: only TEXT reaches a field — a named key, a chord, a function key or anything
    carrying a control character is never written, in the `Title` and in the `Description` alike, and `↓` on the
    `Title` hands the focus to the `Description`; S2: a confirmed save whose title is empty writes NOTHING, keeps
    the view and paints the board's exported `TITLE_REQUIRED` line under the `Title` until a title is typed; S3/S5: the
    form's issue view offers `alt+c`, which TOGGLES the mark of a task that must create its own issue — the create
    flow and the edit view of a backlog card both offer it, because both write it — the same key takes the mark away
    and its entry reads `create` or `unmark` for what that key would do now, nothing of it answers to `ctrl+c` which
    closes the panel, and the heading reads `New task (creates the issue)` or `Edit task #<id> (creates the
    issue)`. `ctrl+s` is the ONE save key from either field and it ASKS first (S6): the footer then prints
    `enter create` or `enter save #<id>` beside `esc cancel`, the confirmed save hands
    over that same one-format text, and any other key — `esc` included — cancels it, writes nothing and keeps the typed
    fields in the view. Every confirmation the panel asks — the delete, each manual move, the reopen and that save — is
    confirmed by `enter` (and silently by `y`) and prints the `enter` entry alone, beside `esc cancel` (S3).
    The issue view is a STEP of that form: it opens on MY open issues — the ones this person authored plus the ones
    assigned to them, merged and deduplicated by number — `g` (the `/issues` panel's own all-toggle key) widens it to
    every open issue, and the heading names the list on screen; `enter` assigns the highlighted issue and leaves both
    fields untouched, `c` (create flow only) assigns it and copies the issue's own title and body verbatim into them
    before returning to the form, an issue another task of this board holds is never listed (S11), and in the edit view
    the issue the task holds leads the list marked `current`, where `enter` on that row — or `alt+u` — unassigns it and
    choosing any other row replaces it (S12); each selector lists only its own keys in the panel's footer and hands
    `esc back`, never a cancel. A card's two marks never share a row: the live-status circle (gray while its session is
    not live, warm while it is) ends the FIRST row and this session's pin ends the SECOND, and `Backlog` and `Done` carry
    neither. A card's age cell measures the stamp its OWN column means — `createdAt` in Backlog, `startedAt` in
    progress, `doneAt` in Done — and a card without that stamp paints no age cell, while the detail prints exact dates
    only, with no relative age and no elapsed duration (S5).
    **The related issue (S10, S11).** A task may name one GitHub issue as `issue`, a positive issue number, `null`
    once it is cleared and ABSENT on every task written before the field existed, so an older journal still reads; it
    is a field the model holds (`TASK_FIELDS`), so a record may set it and a `when` may name it. It is NOT carried by
    the one title-and-description text the create/edit view round-trips (`parseTaskText`/`taskText` are unchanged): it travels
    beside it, through `createTask`/`editTask`, and the create view, the edit view, the journal and the card all keep
    the one format. Only a BACKLOG task takes, keeps, replaces or clears one — the edit transition is already backlog-only —
    an edit naming another number REPLACES the held issue and `issue: null` clears it (S12), and the selector never offers
    an issue another task of the board already holds, whatever column that task sits in (S11). The issue LIST is the
    panel's read, once per picker open and once per list switch, and the issue's own body is read only when a picked issue BECOMES a
    task (its title and its body copied verbatim into the two fields, then back to the form for a confirm or a discard), so
    no `gh` at all leaves every other surface exactly as it was.
    tasks-issue-flag S3 adds the other half of that choice: `createIssue`, held as `true` and ABSENT otherwise, is the
    mark of a task that must create the issue it proposes. It rides on BOTH saves — a creation stores it and an edit
    sets or clears the card's own, because the edit form opens carrying the mark its card holds — and `alt+u`, `enter`
    and `c copy` clear it, because a task relates an existing issue or creates its own, never both: the pair is ONE
    decision that a creation, an edit, the brief and the issue capture read (invariant 36).
    **Ownership (S14, S15, D12-D14, D22).** Sending a backlog task moves it to In progress under that session, and
    from then on the card belongs to it; the text `agentPrompt` dispatches is the task's TITLE, a blank line and its
    description, or the title alone when there is no description (S6), behind the claim tag and inside the deep brief
    `lib/tasks/tasks-brief.ts` wraps around it (tasks-brief S3-S6): the seed stays exactly `agentPrompt`'s own bytes — its
    trim included, which is pre-existing and untouched — the exploration is delegated to the read-only explorer as the
    FIRST action, with Felix Rieseberg's "Depth" four questions, then the questions settle with the person and the ODD
    of the proposal is written and started; the instruction is short and says only what the receiving orchestrator
    does not already know (no subagent name, tool, path, ODD format or reason), and the card's issue never travels at
    all: the dispatch is the claim tag, the card's own text and the brief, with no heading and no issue marker to read
    (invariant 36) — a card marked as one that must create its issue adds one clause to the closing sentence, that
    language's `create the related issue` clause, and every other card dispatches that paragraph byte-identical
    (tasks-issue-flag S4) — while the board's own reason for the mark (an issue is assignable only in a backlog card)
    never reaches the prompt. The whole instruction is prose on disk, ONE file per language with exactly one
    `{{issue}}` placeholder and a short fallback in that language, read at load like the worktree and identity rules
    (S5, invariant 37). A session with no id yet
    (Pi opened on an empty chat, before any session exists) can neither send a card nor move one to In progress: the
    panel offers neither `x` nor `s`, and the move is refused before any journal write with the same one line the send
    path uses, `tasks: this session has no id yet, so the task cannot be assigned to it` (S2); a move to Backlog or
    Done needs no session.
    S15/L2 is a deliberate product rule from the human, not a fix: the three
    MANUAL moves — in progress to Backlog, in progress to Done and Backlog to In progress — are ANY session's
    (`moveTask` with `manual: true`) and every one of them is confirmed first in the view (the footer's `enter` entry,
    the same inline confirmation the delete uses, whose silent `y` synonym is never printed; S3), so no key writes
    silently and a cancelled confirmation writes nothing.
    What the two readings still decide is everything automatic: the exact owner (`ownsExactly`) and the `/warp`
    lineage (`ownsInLineage`, matched by the lineage the fork's session header carries) authorize the PR capture
    (`linkPr`, `completeBySession`, `completeClaim`), the claim and its rollback, and the footer's pin, ordering and
    PR key. There is NO claim key and no claim transition, and no adoption either: opening the board never re-points
    a card to a fork, so a fork acts on the card's actions and the card keeps the session that sent it.
    **The BUSY path is DISABLED (D22).** `x` while the agent is not idle writes NOTHING and says one line,
    `tasks: the agent is busy; press x again when it finishes` — no claim, no journal record, no queued follow-up,
    no editor access — and the card stays in Backlog with no owner. Every mechanism that tried to hold a message for a
    busy agent is gone with its rule: the pasted draft, the queued follow-up, the queue marker, the ten-second
    staleness grace, the restored drafts and the block-split text. The busy case is intentionally unsupported.
    Nothing is ever written to the person's input, so no tab, no paste count, no surrounding text and no capture can
    make the board act on text it did not produce.
    Because any session may return a card by hand — after the confirmation — a paused sender's card can be returned
    and sent again behind its back; what protects the task is the CLAIM, which is decided when the text is consumed
    and by then names a card that is no longer that session's; the orphan release after five minutes without the
    owner remains the one path the board itself takes.
    **The claim is verified at CONSUMPTION, on a text that STARTS with it.** Every prompt the idle board dispatches
    begins with ONE ASCII tag line (`[tasks #<id> - claim <startedAt>-<first 8 characters of the owner session>]`),
    a blank line, then the deep brief the card's own words lead (`lib/tasks/tasks-claim-tag.ts`, `lib/tasks/tasks-brief.ts`). The host's `input` event fires before a turn starts
    and is awaited, so a handler's `{ action: "handled" }` stops the turn; there the journal is read again and the
    text is allowed only while the card exists, is in progress, is owned by this EXACT session and its `startedAt` is
    the tag's. The hook is MINIMAL: it acts ONLY on a text whose first characters are a claim tag (the tag at
    position 0, nothing before it) and decides that text WHOLE — let through once, or swallowed with ONE notice
    naming the card (`no longer in progress under this session`, or `already sent to the agent`). It NEVER rewrites a
    message, NEVER splits it into blocks, NEVER drops a line and NEVER returns `transform`, so a tag quoted in prose,
    inside a Markdown code fence, after an instruction or in the middle of a line leaves the text byte for byte as
    the person wrote it. An unreadable journal fails CLOSED for a tag-prefixed text with its cause, while every other
    text always passes, and the hook APPENDS nothing. One claim reaches a session's agent at most once (a `Set` of
    PARSED claims — numeric id, numeric `startedAt`, owner prefix — held in a PROCESS GLOBAL, so it is not module-local:
    it survives the extension's `/reload` and is lost only when the whole process ends, and another spelling of one claim
    is not a second delivery. It is dropped only when that card leaves in progress or is deleted; a STALE tag never
    erases the current claim's record, so `[current, stale, current]` is allow, swallow, swallow). The footer offers a key
    only where it works: the three manual moves to EVERY session (S15), the PR key of an in-progress card to its
    owner or lineage, and `i open issue` on a card that carries one, from the card and from its detail (S10). A
    confirmation names the action it performs (`enter delete #3`, `enter reopen #3`) beside `esc cancel` (S3).
    Done has ONE move, and it is the human's own word for it: `reopen` (S16/L3). Every other move out of it is
    refused, and there is no "remove the linked PR" — a detail or a fix is a new task. `reopen` puts the card back in
    Backlog with `sessionId`, `startedAt` and `prNumber` cleared, so a reopened card belongs to nobody and links
    nothing; it KEEPS the original date record (`createdAt` and `doneAt` are never erased) and adds ONE field,
    `reopenedAt` (nullable like the other optional instants: accepted by the task shape, storable by the journal, and
    absent on every card written before it existed), replaced by the newest reopen, and the record it appends states
    its own `when` — the done card, its session, its PR and the `reopenedAt` it read — so an overtaken reopen is
    refused, never an overwrite. A done card takes NO pull request (S9): `p` is offered to no session and opens nothing,
    and no PR list is read for it; a PR it already carries still opens with `o open pr`. `d` deletes a task
    from ANY of the three columns, for any session (S15), and every manual move and the reopen ask for the same
    inline confirmation first, whose only printed key is `enter` (S3). The footer offers a key only where it works: the
    three manual moves to every session, the PR key of an in-progress card to its owner or lineage, and `r` on a done
    card; the detail prints exact dates only — no relative age and no elapsed duration on `Created`, `Started`, `Done` or
    `Reopened` (S5) — and a card with no close date prints no `Done` row at all.
    A task moves to Done by exactly one machine path: a SUCCESSFUL `bash` result whose command runs `gh pr create`
    in command position and prints a pull request URL closes the ONE in-progress task owned by that session or its
    `/warp` lineage; none or several move nothing (several says how to link by hand). Which card that is, is decided
    from a SNAPSHOT taken the instant the result ARRIVED (L23): the hook reads the git common dir with pure synchronous
    `fs` reads (`commonDirFromFs`, never `spawnSync('git')` on the host's event loop) and the journal synchronously,
    before its repository lookup awaits, and keeps the lineage's in-progress cards as `{ id, startedAt }` pairs plus
    `observedAt`. The snapshot only decides WHAT the target is; the repository itself must be CONFIRMED by git before
    anything is written (L24): a lookup that fails or throws, a directory git rejects (a real checkout whose
    `.git/HEAD` was moved aside still looks like a repository to the `fs` walk) and a confirmed identity whose common
    dir resolves, after realpath normalisation, to a different directory all close nothing, write nothing and say the
    one guidance line — there is no fallback to the snapshot's path — while a confirmed identity that agrees proceeds
    with the arrival decision unchanged. None of them is silent; exactly one names a CLAIM, which `completeClaim(current, { id, startedAt },
    prNumber, now)` applies only while the card is still in progress, still owned in the lineage and carries that same
    `startedAt` — a card returned and re-sent during the lookup is refused with the guidance, and the completion clears
    `startedAt` so the journal record's own `when` states the exact claim it closed; two or more are AMBIGUOUS and close
    nothing, whatever the board looks like when the lookup answers; a board that cannot be resolved or read is never
    guessed (the capture is skipped with `PR #N opened, but this session could not read the tasks board: open /tasks and
    press p on the right one`). Only a lineage with no in-progress card at all stays silent.
    **A deleted session (S17, D14).** An in-progress task whose session is absent from a successful, NON-EMPTY session
    listing returns to Backlog, with its session and start cleared, so it is never left orphaned; a session that has
    not sent a message has no session file yet, so this waits five minutes from `startedAt` (`ORPHAN_GRACE_MS`)
    and until then the card's session cell reads `ses: ⚠ no session` — which is also why a sender frozen longer than that grace, still
    without a session file, can be released as an orphan; since D19 the released card's text is swallowed when it is
    consumed, so such a sender no longer adds a second prompt. Only the EXACT
    `{ id, sessionId, status }` snapshot taken before the listing is released, and the journal's own `when` refuses
    a stale actor on top of that, so a slow answer
    never clears or returns an owner or a column another session changed meanwhile; a failed or empty listing
    releases nothing. A done task still only drops a deleted session and keeps its PR (S6). A task owned by an
    ANCESTOR is never re-pointed to a fork: the fork acts on the card's actions, and returning it to Backlog (which
    any session may do by hand since S15) never makes the fork the owner (L13).
    The board never sets or
    renames a session (invariant 30), and the label under a card is the session's name when it has one, else
    the first 8 characters of its id — never its first message. `tests/tasks/tasks-*.test.ts` pin each rule. Six limits are deliberate: the capture
    answers nothing for a `gh pr create` it cannot prove ran last (a piped create, one behind
    `||`, one in the background, one with `--help`, one followed by another command, and one in a
    command the shell reads as more than one uncommented line: an unquoted shell comment hides the
    rest of the line, a heredoc or a newline outside quotes leaves a second command), because a
    false completion is worse than one the person fixes with `p`; automatic capture decides from the board as read
    when the command's result arrives, so a card swap the owner makes DURING the `gh pr create` run itself, before that
    result, cannot be detected and `p` is what corrects a card BEFORE it is closed, with `reopen` the way back once it is; the journal only grows,
    since nothing compacts it, which a task board pays for and a log of this size tolerates; the
    IDLE path keeps the gap INSIDE the host, from the `input` hook's journal snapshot to the turn
    start, one turn-start away, where another session's record can still land and an already-allowed
    prompt would start; two processes under the SAME session id are one session to the board, so
    every rule and the consumption check is stated per session id and both act as the same owner;
    and the orphan release can return the card of an IDLE sender frozen longer than the five minute
    grace (D14) before that sender resumes, whose stale text is then swallowed by the hook, so no
    second agent receives the task but the frozen sender's turn does not happen either. None of them
    can be closed without forbidding what the person asked for, recalling a delivered prompt, hooking
    the host's own turn start, or watching the command's start as well as its result.

34. **A skill's triggers are DATA, and one reminder per skill per session is the whole effect.**
    `lib/skills/skill-triggers.ts` parses and validates `<skill baseDir>/hooks/triggers.json` and nothing under
    a skill directory is ever executed: a skill may arrive from an npm or git package, another
    repository or a project, so running discovered code at session start would run third-party code
    with the session's privileges on every start. The manifest is keyed by TOOL and there are five keys,
    no more: `bash` matches the whole command text, `read`/`write`/`edit` match the PATTERN of the path
    the call names, and `prompt` matches a PHRASE of the user's prompt. A `bash` fragment is a literal
    substring of the command and a `prompt` fragment is a literal phrase whose two edges must fall on a word
    boundary, so `pr` is never read inside `chained-pr` and `chained pr` is. Both sides are compared case- and
    accent-insensitively, with every run of whitespace collapsed to one space: `armá la cadena` finds
    `arma    la cadena` and the reverse. Neither is a
    regular expression, because an author-supplied pattern runs synchronously
    inside an awaited handler where one catastrophic backtrack stalls the run and no length cap bounds the
    time. A path entry is a GLOB compiled here from a grammar this package owns (`**` any depth, `*` and
    `?` inside one segment, everything else literal), matched against the absolute path and EVERY SUFFIX of
    it that starts at a path-segment boundary, so `login.*` means that name with any extension, anywhere,
    and `docs/*.md` means that folder in this checkout or in any other — a worktree, a sibling repository —
    whatever the session's own cwd is, once a relative input has been resolved against it. The match falls
    on a segment boundary and never inside a segment: `docs/*.md` does not match `mydocs/a.md`. The
    pattern's own slashes set the depth, so `docs/*.md` is one level and `docs/**/*.md` is one or more
    levels below it, and `**` alone may consume nothing. A pattern is therefore not confined to a
    checkout's root either: `src/*.ts` also fits a vendored copy's `src/a.ts`, and an author who means
    that root alone anchors the pattern with a leading `/`. The session relative form is tried as well,
    so a pattern naming a LITERAL `..` segment still fits. Every tool
    entry declares its moment: `after` (the default, and what a bare string means) rides the result,
    `before` rides the preflight and refuses the call once. An unknown key — at the top level or inside
    an entry — or a value that is not a list of entries rejects the WHOLE file,
    and a missing, unreadable, malformed or invalid manifest is SILENT: the skill simply has no
    triggers. Only a REGULAR file of at most 16 KiB is read — a directory, a FIFO or an oversized
    document named `triggers.json` contributes nothing — because the read is synchronous inside an
    awaited handler and must never block it. The check and the read are ONE open descriptor (a
    non-blocking open, `fstat` on it, a read bounded at the cap): a pathname check followed by a
    pathname read lets the file be replaced or grown in between. A rejected file contributes no trigger at
    all, and the reminder is advisory — it never obstructs a tool call, blocks one, or throws.

    **The reminder is user-facing text, not a tool** (S4): it says one thing — read the skill and follow
    it — and it is English: ``Read and follow the skill `<name>`: `<path>` `` for one skill, ``Read and
    follow the skills `<name>`, `<name>`: `<path>`, `<path>` `` for several. It always names the exact
    `SKILL.md` path and carries no condition to weigh, because it only fires for a skill this session never
    read, and every skill the SAME moment matched rides ONE reminder naming all of them, never one message
    each. It reaches the model by the seam its moment needs, and in the transcript it is a `✦ Skill
    trigger` card in whichever style the shell has chosen. An `after` match sends one `pi.sendMessage({
    customType, display: true, content }, { deliverAs: "steer" })`. A `before` match rides as a
    `tool_call` refusal — `{ block: true, reason }` with the reminder as the reason — because 'read it
    before you create the PR' cannot be true of a message delivered after the call; one skill per attempt,
    so two skills naming the same moment refuse in turn, and at most once per session, so an ignored
    refusal never loops. A `prompt` match is judged in `before_agent_start` — the only place the FIRST
    prompt of a session can count, since `input` fires before a turn exists — and rides out as that
    handler's own `message`. Because settling is per skill, a skill declaring both moments still speaks
    once: the first moment that matches is the one that reminds.

    **Exactly one of three states per skill per session, and only `pending` is matched** (S5/S6): the
    reminder fires AT MOST ONCE, and a skill the session already read is silenced — its `SKILL.md`
    through the `read` tool, which invariant 22 makes exact by refusing a `bash` reader of a skill
    file, or an input starting with `/skill:<name>`. A matched skill is pruned from the index, so the
    matchers never visit it again, and a session with nothing pending returns before matching
    anything. The skill list is the host's own `event.systemPromptOptions.skills` on
    `before_agent_start` — what Pi actually loaded — never `.atl`; a `disable-model-invocation: true`
    skill contributes no reminder (S9).

    **The whole half is the PRIMARY session's alone** (S13): a delegated child — `GENTLE_PI_AGENTS_CHILD=1`
    — reads no manifest, refuses no call and receives no reminder, because the orchestrator that
    launched it is what tells it to read a skill, by naming the document, the task and the specs. It is
    the same split the two worktree guards make, and every one of the five observations returns at that
    gate before it touches a manifest.

    **All of it follows `Skills+`** (S7, OFF by default): with the module off — or a store that cannot
    be read — no manifest is read, no handler is registered and no message is ever sent, and no
    worktree surface moves either way. `tests/skills/skill-triggers.test.ts` pins each rule through the
    exported functions and the registered handlers.

35. **The `/files` query matches like fzf, and the characters it matched are the ones painted.**
    A query is split on whitespace into terms, and every term must appear in the WHOLE path as a
    SUBSEQUENCE — its characters in order, gaps allowed — each matched on its own and all ANDed, so
    one matching term is not enough. A term carrying an uppercase character is matched
    case-sensitively and every other term case-insensitively (smart case), so `readme` finds
    `README.md` and `ReAdMe` finds nothing. There is no typo tolerance and no substring: `acb` never
    matches `abc`, a transposition is not a match, and no distance budget forgives a wrong order.
    The fzf-like score RANKS and never filters — a character at the start of the path or of a word
    (`/`, `.`, `-`, `_`, space), one on a camelCase hump and a run of adjacent characters are worth
    more, every skipped character costs — so the `files` order puts the best score first (the listing
    order decides a tie) only while a query asks, and `tree` and `ext` keep their own order. A row
    carries `matchIndices`: the sorted union of the terms' matches, each an offset into the ORIGINAL
    path — every original character is folded and compared on its own, so a character whose lowercase
    is several code points long never shifts a later index — empty for a blank query, and that list is
    exactly what the view paints in the `accent` role over whatever role the half it falls in wears,
    the FOCUSED row included: the cursor's band is painted over the same dim directory, text name and
    accent match, so a query that narrows the list to one file still reads its label the same way.
    `files` and `ext` read `directory/file` — the directory
    and its `/` in `dim`, the name in the row's own text role — and `tree` keeps the name alone, and
    every width is measured on the plain text (invariant 17), so painting a match never moves a cell.
    The note the panel stores is never elided before its whole content: a comment holds 600
    characters (the draft refuses the character past that, and a stored comment is clipped to the
    same cap) and its box paints at most ten wrapped rows with `…` for what did not fit, so a full
    note reads whole instead of losing most of itself to that ellipsis. `tests/files/files-orders.test.ts` pins the
    matcher (subsequence and gaps, no typo tolerance, ANDed terms, the painted indices as positions in
    the original path, score order and ties), `tests/files/files-picker-view.test.ts` pins the `directory/file`
    label, the painted indices, the same roles inside the cursor's focus band and the 600-character
    draft, and `tests/files/files-preview.test.ts` pins the ten-row cap.

36. **A task relates an issue or creates its own, never both, and a dispatch states the task once.**
    `lib/tasks/tasks-board.ts` owns the ONE pair rule (`issuePair`), and a creation, an edit and the issue
    capture all read it: the issue wins when both are named, a card that carries the create-issue
    mark relates none, and a journal entry an older build left holding both is normalized by the next
    edit — so no caller can store the two. The mark is the field `createIssue`, `true` and ABSENT
    otherwise, and BOTH saves write it: a creation stores it, and an edit sets or clears the card's own
    — the edit form opens carrying that mark — so a mark is taken away where it is shown, an edit that
    clears the issue and sets the mark persists as that, and the issue still wins when both are named.
    `alt+c` in the form's issue view TOGGLES it (the same key takes the mark away, and its footer entry
    reads `create` or `unmark` for what that key would do now) and `alt+u` clears either the issue or the
    mark from any form that holds one. Both are ALT CHORDS because the fields take every letter, and
    nothing of the mark answers to `ctrl+c`, which closes the panel. The heading states it — `New task
    (creates the issue)` and `Edit task #<id> (creates the issue)` — and the detail's `Issue` row states
    the number the card relates or `creates the issue`, never painted empty (S5).

    The dispatch states the task ONCE: the claim tag, a blank line, `board.agentPrompt`'s bytes, one
    `---` rule and the brief, with NO `# Proposal` heading, no card number and no issue marker — the
    tag above already names the card, and a heading that named it again would state the task twice.
    The issue itself never travels: it lives in the panel, and only the create mark — read through the
    same pair, so a card that relates a positive issue carries no clause — changes a byte of the brief. `/tasks <text>` is the second shape and carries the person's text, the same rule and
    the same brief with NOTHING of the board: no task, no claim tag, no number, no issue mark and no
    journal record, so a text the person asked for is dispatched without a card existing at all
    (S9, L4).

    **The issue a session creates is linked the way the pull request it creates closes its card
    (S8).** A finished `bash` call that ran `gh issue create` as the one command it ENDED with and
    printed the new issue's URL links that issue to the ONE card this session or its `/warp` lineage
    has in progress, on the PR capture's own terms: creation only (a view, a comment, a close, an edit
    and a create the shell never ran last all link nothing), creation in THIS checkout's repository,
    HOST included — a create naming another one (`-R`/`--repo`) and a created URL whose `owner/repo`
    is not the origin's link nothing and announce nothing; `github.example/owner/local` is not
    `github.com/owner/local`, a bare `owner/repo` compares on owner and name alone because gh resolves
    it against its default host, and a flag inside a quoted word (`--title '--repo=owner/other'`) is
    text, never an override, so a legitimate local create is still recorded; the origin is read
    beside the identity, while a checkout with no readable origin compares nothing and keeps the
    number — the arrival snapshot read synchronously
    before anything awaits, the repository CONFIRMED by git before a write, several cards in progress
    ambiguous and linking nothing, and a claim that changed since arrival refused with one line. A
    card that already holds an issue is left exactly as it was, so a created issue never replaces an
    assigned one, the mark it may carry is dropped by the pair rule, and the card is never completed —
    it keeps working and keeps its owner. Bookkeeping never touches the result it rides on.
    `tests/tasks/tasks-board.test.ts` pins the pair rule, the mark an edit sets or clears, and its
    normalization;
    `tests/tasks/tasks-view.test.ts` pins the detail's row, the toggle, the two chords and the edit a mark is
    taken away with;
    `tests/tasks/tasks-brief.test.ts` pins the dispatch shape and that an assigned issue adds no clause and
    no marker; `tests/tasks/tasks-command.test.ts` pins `/tasks <text>`; `tests/tasks/tasks-issue-capture.test.ts`
    pins the capture, every association it refuses, the other host it never links and the quoted
    `--repo=` that still links.

37. **The brief has ONE language at a time, and it is a persisted document read at the dispatch.**
    `lib/tasks/tasks-language.ts` owns it: the shell API's store, plugin id `odd-worktree` → `language` →
    `{ schema: 1, language: 'es' | 'en' }`, beside the `identity` and `modules` documents, read
    synchronously through the published shell API so a paint and a dispatch can ask it at any
    instant. A missing, malformed, wrong-version or unreadable document — and a session with no
    published shell API at all — answers `es`, the default the person asked for: never a guess and
    never a throw, and with no store nothing is written, so the header never claims a language the
    next dispatch would not carry. A write sets that one key and keeps every other document and every
    other key as they are, a language that is not one writes nothing and answers `false`, and a
    toggle that could not persist answers the language still in effect instead of a value the next
    paint would lose. The prose exists ONCE PER LANGUAGE on disk (`assets/prompts/tasks/tasks-brief.es.md`
    as the default and `tasks-brief.md` as English), each read once at load and each stating exactly
    one `{{issue}}`; a file that lost the placeholder is not usable, so that language's own fallback
    speaks instead — a dispatch never crashes and never mixes the two. Which one a send carries is
    decided AT the dispatch, not at load and not at the panel's open: a language the caller names
    wins, and otherwise the document's answer at that instant, so the panel's send and a later
    `/tasks <text>` agree with the title rule that states it as the third muted segment
    (`Tasks · <project> · es`). `alt+l` is offered on the board alone, never while a task's text is
    being edited in a field, and only while the choice can actually be persisted — `canWriteTaskLanguage`
    asks for a store with a read and a write, on every paint, so a store published later is offered at
    once — because a session whose shell publishes none reads `es`, writes nothing, and must not
    advertise a key that would leave the language where it was. A store can answer that shape and still
    refuse the write (`EISDIR` on a path that is a directory, a volume gone read-only), which no gate can
    predict: the refusal is REMEMBERED against the api that produced it, and the next paint stops offering
    the key while later presses do nothing, so the one case the gate cannot foresee is the case that
    unoffers it. `tests/tasks/tasks-brief.test.ts` pins the two
    languages, the dispatch-time read and the fallbacks; `tests/tasks/tasks-view.test.ts` pins the third
    segment, `alt+l`, the gate that offers it, the refusal that takes it away and that no other view
    offers it.
