# Codebase Mental Model

Read this before tracing code. It states what this package owns, where execution
starts, which rule each change must preserve, and where to begin.

## What This Codebase Owns

One Pi extension package, `pi-odd-worktree`: five agent tools (`worktree_create`,
`worktree_list`, `image_generate`, `video_assets` and `video_compose`), six panels (`/warp`, `/odd`, `/files`, `/issues`, `/prs`, `/tasks`), the
`/identity` command, `/image-generation` and `/video-generation` (the two pickers beside the two
model-facing slices), `/odd-settings` (its own panel over every page it registers, `Card style`
switch included: mirrored from the host while one runs, editable and written as
`<home>/card-style.json` when none does), two
optional sidebar sections — the `GITHUB` issues rail and the `ODD` rail — and two tool designs on the shell API — the `activity`
value of its `Card tool` line (`bash`, the read-only shell tools `grep`, `find`,
`ls`, `read`, `write` and `edit`, the last two through a scope limited to
skill and ODD paths, which is what lets the file cards ask about them, the four
background-job tools, and the six native CodeGraph tools this package registers) and the
`color` value of its `Card file` line (`write` and `edit`, drawn as an IDE pane
in the active theme's own syntax roles) — and two stored values of its own behind two
`Cards` rows: the user's name, kept by `/identity` in the shell API's store, which heads
the prompt card instead of `You`, and the `Card message` line (`default` | `chat`, `chat` by default)
and applied live, which draws YOUR prompt (never the assistant's answer) as
cards and adds the identity line to the orchestrator's prompt only while a name is stored.
The skill/ODD file cards obey that same `Card tool` value; the prompt card does not. On a shell API that can put
several tools on one line the `Card tool` row was `Card tools` until this
release (the older single row was `Card bash`), and a choice stored under the old
key is carried over to `tags` before the design registers — only when the API
reads it as a choice at all — so nobody loses the choice they made. It owns
creating and listing the checkouts an ODD works in, reading a checkout's
`odd/tasks/*.md`, browsing and previewing a
checkout's files, reading and — role permitting — editing that checkout's GitHub
issues and pull requests, and the drawing of its own cards. `git` is the only external requirement, and the shell API is not one: it is this
package's OWN code under `lib/shell-api/`
(invariant 32), imported by the entry as `../lib/shell-api/extension.ts`, so the slot
`Symbol.for("odd-worktree/shell-api/v1")`
is published at module load with nothing installed beside this package. Other plugins keep
using that slot, so they extend gentle-shell through odd-worktree too. That API carries
three control surfaces: the two
rail sections and the design (which the file cards read). The three host shortcuts are
neither: the file picker's `alt+p`, the issues panel's `alt+i` and the tasks board's `alt+t` are
bound directly on the host, and `GENTLE_PI_FILES_KEY`, `GENTLE_PI_ISSUES_KEY` and
`GENTLE_PI_TASKS_KEY` override them. `gh` is optional and belongs to the three GitHub surfaces
alone — `/issues`, `/prs` and the `GITHUB` rail section: it is a local `PATH` walk
(`lib/shared/which-command.ts`), never a child process,
and when it finds nothing, neither command is ever registered and the `GITHUB` rail section is
never added — every other surface keeps working.

## What It Does Not Own

- The host's session, prompt or tool set: this package appends prompt text and
  registers names, and never replaces host text (invariants 14, 18).
- Moving the session or removing a checkout as an agent surface: `/warp` is the
  person's front for both, and no tool exposes either (invariant 3). That is a
  rule about this package's surface; it does not make removal a person-only
  operation, and invariant 5 says what an agent may do with a merged checkout.
- A stored worktree record: no document, no lock file, no registry write — the
  path is the whole record (invariant 10).
- Any deletion except the checkout: removal is `git worktree remove <absolute
  path>` and the branch is kept (invariant 5).
- CodeGraph itself: no `/codegraph-*` command and no tool named `codegraph`; it
  wires the index and the prompt text (invariants 19, 21).
- Tool execution, permissions and blocks: the two tool designs and the file cards only
  draw, the guards read command text and paths (invariants 20, 21,
  22, 23).
- Every other customize surface, plugin-tools toggle and companion-app
  integration: the bash activity is a design on the shell API, the `color` design is the
  second one, the file cards read the `activity` design's line and never the
  `color` one, and every preference this package owns is a row of its own settings
  panel (`/odd-settings`): six Off/On switches, and the `float`/`neon` card style that
  mirrors a running host read-only (invariants 2, 3, 23).
- Any child process through a shell string: fixed argv, always (invariant 9).

## Main Flow

1. `extensions/` — sixteen flat entries: the core `odd-worktree-tools.ts` and fifteen group entries
   beside it — `cards.ts`, `codegraph.ts`, `comments.ts`, `files.ts`, `identity.ts`, `image.ts`,
   `issues.ts`, `odd.ts`, `settings.ts`, `skills.ts`, `tasks.ts`, `usage.ts`, `video.ts`, `warp.ts`
   and `worktree.ts`. Pi discovers every file there as its own extension, in `readdirSync` order,
   each in its own module instance (jiti, `moduleCache: false`), so no entry may rely on another
   having loaded first and none can read another's module variables: shared state crosses entries
   through the slots in `lib/extension-support/`, and every shared event position stays in the core.
   The core's factory calls the shell API's factory first (`lib/shell-api/`, imported as
   `../lib/shell-api/extension.ts`, which published the API slot at module load), then — with a
   compatible object on the slot — registers what it still owns: the file card, the jobs card, the
   image card and the message cards, plus the measurement every card renders with. It
   registers no command, panel, rail section or tool of its own, and it KEEPS THE POSITION of every
   shared host event: the `session_start`, `session_shutdown`, `turn_end`, `tool_call`,
   `tool_result`, `before_agent_start` and `input` handlers stay here and ask the group channels for
   their pieces in priority order, the first answer ending the chain where an answer decides.
   Every group registers its own surfaces, each on its own: `/warp` with its card and its queue
   (`warp.ts`), `/odd` with the `ODD` rail and the attribution (`odd.ts`), `/files` and its `alt+p`
   (`files.ts`), `/identity` (`identity.ts`), the `## Code comments` block (`comments.ts`),
   `/odd-settings` (`settings.ts`), the skill read rules and the skill-trigger reminders under
   `Skills+` (`skills.ts`), the usage sources and the peak rows (`usage.ts`), `/tasks` with its key,
   its captures and its claim guard (`tasks.ts`), `/issues`, `/prs` and the `GITHUB` rail — all
   three only when the local `gh` probe finds the CLI (`issues.ts`), `/image-generation` with
   `image_generate` and its login (`image.ts`), `/video-generation` with both video tools and their
   six logins (`video.ts`), the two worktree tools with their guards (`worktree.ts`), the CodeGraph
   wiring and its card (`codegraph.ts`), and the two tool designs, the `Card message` design, the
   `/gentle:customize` pages and the prompt card's lifecycle (`cards.ts`). `image_generate` and the
   two video tools are surfaces too — they register inside that slot check, like every other one —
   but they sit OUTSIDE the module switches,
   because image generation is not a worktree surface: `lib/image-generation/`'s one tool loads
   whatever the switches say, on every host — it registers no provider of its own and resolves
   the Codex OAuth login Pi already holds when it runs. Its provider is the one `/image-generation`
   selected, resolved once per call by `lib/image-generation/selection.ts` from Pi's own local
   readiness: the project value (`s`) while it is ready, else the global one (`d`), else the
   resolver's own choice, and it takes no provider or model parameter at all. Since T32 it also takes
   `background` and `outputFormat`, dispatched only where the route's wire really carries them —
   `transparent` only on the subscription and the openai wire, and only with png or webp — and its
   answer reports what the SAVED file's header proves about alpha (`present`, `absent`,
   `unverified`) instead of promising transparency. It adds no hook, probe or per-turn
   model refresh. The VIDEO slice is wired in the same two moments and for the same reasons
   (`extensions/video.ts`):
   `/video-generation`, `video_assets` and `video_compose` register there (each on its own, so
   one refusal leaves the rest), and the six auth-only providers `video-pexels`,
   `video-pixabay`, `video-freesound`, `video-azure`, `video-elevenlabs` and `video-google` are
   written from ONE
   `session_start` handler that hands `ctx.modelRegistry` on, because that registry is how
   absence is established before any id is written. An ABSENT or INCOMPATIBLE object on the slot leaves this
   package's own surface unregistered, and the package says so once in its own words
   (invariant 32). Nothing else is deferred.

   The `video` section's option is the PIXEL SOURCE and, for a local entry, the MODEL, so its ids
   are the whole choice: `pexels`, `pixabay`, and the four Wan pool entries `wan21-t2v-1.3b-q4`,
   `wan22-ti2v-5b-q3`, `wan22-ti2v-5b-q4` (the entry the picker starts from) and
   `wan22-ti2v-5b-q8`; `tts` holds `piper`, `azure`, `elevenlabs` and `google`; `music` holds
   `freesound` and `synth`; `engine` holds `ffmpeg` and `hyperframes`. A local entry installs in
   three layers, detect first and install only what is missing: Vulkan is DETECTED and never
   installed (a missing loader or driver is a refusal naming the distro package), the binding is
   the ONE npm install a person may already have for image generation, and the model files are
   three components per entry verified against the publisher's own sha256, behind one total
   progress bar, with verified files skipped and the free disk checked before the first request.
   `<agent dir>/npm` is the agent's own extension directory, so the binding install names it,
   never rewrites it and refuses a manifest that stopped parsing instead of claiming success
   (invariant 9). `video_generate` makes one clip with the installed entry and declares
   `determinism: seeded`; stock and generation stay exclusive per production, while
   `file_import` works under either. The install confirmation is the ONE formatter of invariant
   9, and the panel states each fact once (invariant 3's S26): a notice carries only what the
   view cannot say or what must outlive it.
   Its `gh` gate is dispatched startup work under the generation the
   dispatch captured, never an awaited step of `session_start`, so a session start
   or switch pays no child process and no network call for it.
2. `lib/worktree/worktree-*.ts` — a create validates and plans in
   `lib/worktree/worktree-create.ts`, prepares through `lib/worktree/worktree-hooks.ts`, then
   `lib/worktree/worktree-setup-runner.ts` starts the install as a tracked background
   task; a listing renders in `lib/worktree/worktree-list.ts`; `/warp` composes
   `lib/worktree/warp-*.ts`; `/odd` reads through `lib/odd/odd-docs.ts`.
3. `lib/worktree/worktree-git.ts` — the one git seam, where a child argv leaves for git,
   with `lib/worktree/worktree-remove.ts` the one removal. `lib/issues/gh-issues.ts` and
   `lib/issues/gh-prs.ts` are the `gh` seams of the three GitHub surfaces, reached only by a
   read that is already off the
   session path; `lib/issues/issues-cache-store.ts` and `lib/issues/prs-rail-store.ts` write the
   two cache documents
   under the user's cache home; the file cards own no switch and ask the shell API's
   published reader on every paint (invariant 23);
   `lib/codegraph/codegraph-mcp-config.ts` is the only
   toucher of the user's own MCP configuration (invariant 19).

## Major Areas

Every module and what it owns is one row in [`code-map.md`](code-map.md).

| Area | Responsibility | Start here |
| --- | --- | --- |
| Extension entry point | The core: the shell API gate and factory, the four module switches, the card registrations no group owns, the card measurement seam, one handler per shared host event and the export the suites read | `extensions/odd-worktree-tools.ts` |
| Extension entries | One entry per group — the warp panel, the ODD reader and rail, the file picker, the identity line, the comment rules, the package's own settings panel, the skill rules, the usage sources, the tasks board, the GitHub surfaces and rail, the two generation slices, the worktree tools, the CodeGraph wiring, and the cards and designs | `extensions/cards.ts`, `extensions/codegraph.ts`, `extensions/comments.ts`, `extensions/files.ts`, `extensions/identity.ts`, `extensions/image.ts`, `extensions/issues.ts`, `extensions/odd.ts`, `extensions/settings.ts`, `extensions/skills.ts`, `extensions/tasks.ts`, `extensions/usage.ts`, `extensions/video.ts`, `extensions/warp.ts`, `extensions/worktree.ts` |
| Extension support | The slots the entries share and the seams they must not re-implement: the lib seam, the shell API's one reader and ready subscription, the piece registry, the `/files` seams, the card measurement, the diff-design and warp-handoff slots, the per-session slots (ODD, session context, startup tasks, skills machine, prompt repaint, usage alert), the worktree git memos, and the stateless checkout, terminal and context questions | `lib/extension-support/` |
| Shell API | This package's own extension point for gentle-shell — the slot and every compat key, rows, the rail, card styles and transforms, tool and message designs, the store — plus its own suite and docs | `lib/shell-api/index.ts`, `lib/shell-api/extension.ts`, `docs/shell-api/` |
| Tasks board | The per-clone kanban: model, append-only journal store, view, controller, panel, the issue field the board keeps to ONE rule with its create mark (`issuePair`: a card relates an issue or creates its own, never both, and an edit sets or clears the mark it shows), the PR capture and the issue capture (each only in this checkout's own repository), the claim tag the `input` hook verifies on a consumed text (only when it STARTS with the tag, and then whole), and the deep brief a send dispatches (`tasks-brief.ts`: the claim tag, the card's own words and the brief, with no heading and no issue marker; the exploration is delegated to the read-only explorer first, with the four Depth questions, and a closing half that settles the questions and turns the work into an ODD document to implement — with one clause for a card marked as one that must create its issue, the prose being one file per language with Spanish as the default, and `lib/tasks/tasks-language.ts` deciding which one a dispatch carries). A busy agent is intentionally unsupported: `x` only says to retry, so there is no queue, no marker and no grace | `lib/tasks/tasks-board.ts` |
| Worktrees | Create, list, ownership, removal, the `bash` guards — the create and close fronts (`worktree-create-front.ts`, `worktree-close-front.ts`) are the one lifecycle the tools and `/warp` both run | `lib/worktree/worktree-create-front.ts` |
| `/warp` panel | Selector, extended list, create wizard, delete confirmation, queued warp | `lib/worktree/warp-selector-view.ts` |
| ODD reader | `odd/tasks/*.md` discovery, ordering and markdown rendering; the grouped model and the `ODD` rail | `lib/odd/odd-view.ts` |
| `/issues` | The `gh` client, the view, the repository pin, the linked-PR click and the rail section with its two cache halves | `lib/issues/gh-issues.ts` |
| `/prs` | The pull-request `gh` client, the panel, its preview, the linked-issue click and the rail's pull-request count | `lib/issues/gh-prs.ts` |
| Cards | The card substrate, the tool cards, the file cards and the two tool designs | `lib/cards/shell-card.ts` |
| Prompt blocks | The `## ODD worktrees` text and the `## Code exploration` role texts | `lib/codegraph/codegraph-rules.ts` |
| CodeGraph wiring | Index, lock, daemon, the six native tools, the agents' `tools.json`, the MCP entry it takes out, compaction, edit sync | `lib/codegraph/codegraph-session.ts` |
| Tests | The TypeScript suites and their fixtures (`tests/<module>/*.test.ts`, and the `*.test.mts` that load a module twice through distinct URLs), plus the shell API's own suite (`tests/shell-api/*.test.ts`, `.test.mjs`) | `tests/<module>/*.test.ts` |

## Core Invariants

Read these before your first edit: a change that breaks one is wrong even when
its tests pass. The numbers are cited across this repository; the full sentence
for each is in [`invariants.md`](invariants.md).

| # | Rule a change must preserve |
| --- | --- |
| [1](invariants.md) | Several independent extension entries: `pi.extensions` is exactly `["./extensions"]`, and each file there is its own extension with its own module instances, so none may rely on another having loaded first. |
| [2](invariants.md) | No customize surface of its own beyond one command and its own pages, no plugin-tools toggle and no Herdr panel; the six switches and the `Card style` switch are its whole preference surface; CodeGraph only as 18 and 19 allow. |
| [3](invariants.md) | The shipped surface is exactly ten commands (`/warp`, `/odd`, `/files`, `/identity`, `/image-generation`, `/video-generation`, `/issues`, `/prs`, `/tasks` and `/odd-settings`), five tools (`worktree_create`, `worktree_list`, the transversal `image_generate` and the transversal `video_assets` and `video_compose`), two sidebar sections and two tool designs. |
| [4](invariants.md) | Deletion refuses on a live session and discloses every caveat it could not resolve. |
| [5](invariants.md) | Deletion is git only: `git worktree remove <absolute path>`, branch kept. |
| [6](invariants.md) | `/issues` keeps repository identity pinning, and refuses a mutation after the remote moves. |
| [7](invariants.md) | `/issues` capabilities fail closed: anything but a literal `true` means no mutation. |
| [8](invariants.md) | The package ships `dist`, `assets`, `docs`, `skills` and `README.md` only — `dist/` being the build's compiled output of `lib/` and `extensions/`, reached by the two entries of `pi.extensions` (`./dist/extensions/*.mjs`, `./dist/extensions/*.js`) because a directory of `.mjs` entries is invisible to Pi's walk: two skills, `image-generation` (which may carry its own `references/`, `assets/`, `hooks/` and Pillow-only `scripts/`) and `video-generation` (which carries its `NOTICE.md`, `references/`, `assets/` and `hooks/`, and no `scripts/`). |
| [9](invariants.md) | Fixed argv, never a shell string, with a bounded timeout; every npm install carries `--ignore-scripts`, the shared `<agent dir>/npm` prefix is detected and never rewritten, and the video frames reach ffmpeg through a temporary file. |
| [10](invariants.md) | There is no worktree document: the path is the whole record. |
| [11](invariants.md) | The listing is read-only and has no state. |
| [12](invariants.md) | One identity per worktree: the directory is the ODD. |
| [13](invariants.md) | A create never waits for its setup. |
| [14](invariants.md) | The prompt block is append-only. |
| [15](invariants.md) | A warp waits for this session's tools, agent tasks and background jobs, and it is queued, never thrown away. |
| [16](invariants.md) | The card substrate's role tables are the reference's, not a local invention. |
| [17](invariants.md) | This repo paints last; the only painted inputs it measures are the host's key hint and Pi's own Markdown rows. |
| [18](invariants.md) | The `## Code exploration` section is advice, selected by the session's own facts. |
| [19](invariants.md) | CodeGraph runs only with its CLI, in the background, and owns one config file. |
| [20](invariants.md) | The tool designs only draw, and the `activity` one draws what the classifier names (the three read-only shell tools `grep`, `find`, `ls` are always `exploring`; `read`, `write` and `edit` are declared for the file card's question — `write` and `edit` through a scope limited to skill and ODD paths — and it draws nothing for any of the three). |
| [21](invariants.md) | CodeGraph adds no reminder: its prompt text is the only thing that asks for the tool. |
| [22](invariants.md) | The tool guards (`bash`, `edit`/`write`) read text and paths, fail open and add no surface. |
| [23](invariants.md) | The file card only draws, and it claims exactly three tools. |
| [24](invariants.md) | No session path waits on `gh`, and every `gh` reach is deferred. |
| [25](invariants.md) | A persisted cache entry never defeats the count invariant or the full-read TTL. |
| [26](invariants.md) | The rail's timed refresh exists only while the section is drawn. |
| [27](invariants.md) | A forced refresh happens only after a mutating `bash`, behind its cap. |
| [28](invariants.md) | The `gh`-absent and non-repository states are settled, so nothing retries them. |
| [29](invariants.md) | One message card draws a host class, gated by the `Card message` line: your prompt, never the assistant's answer, and it never touches the host's text. |
| [30](invariants.md) | ODD activity seeds the session name once, only where there is none. |
| [31](invariants.md) | The ODD panel is one flat listing, a checkout cell on every row and a count of the rows. |
| [32](invariants.md) | The shell API is native: `lib/shell-api/` is this package's own code at the same slot and store, loaded first by the entry's own import of `api.ts`, with no external dependency, no import by package name and no copy rule. |
| [33](invariants.md) | The tasks board is one append-only journal read back after every write; an in-progress task goes back to backlog only with its EXACT owner, forward to done with the owner or its `/warp` lineage, done is terminal, anyone deletes, and a deleted session returns an in-progress task to backlog, while a session with no id yet sends nothing and reaches no `In progress`; a busy agent is intentionally unsupported (`x` only says to retry, and no queue, marker or grace exists), and every idle prompt carries a claim tag the host's `input` event verifies before the turn starts — only on a text that STARTS with the tag, decided whole, so a restored or resumed text is swallowed instead of arriving twice and nothing the person wrote is ever rewritten. |
| [34](invariants.md) | A skill's triggers are DATA, one reminder per skill per session is the whole effect, and only a regular file of at most 16 KiB is read. |
| [35](invariants.md) | The `/files` query matches like fzf — every term a subsequence of the whole path, smart case, ranked by score — and the characters it matched are the ones painted, in the original path's own offsets and inside the cursor's band too; a note holds 600 characters over at most ten rows. |
| [36](invariants.md) | A task relates an issue or creates its own, never both (`issuePair`, written by a creation and by an edit), and a dispatch states the task once — tag, card text, brief — with no heading and no issue marker; both captures take only this checkout's repository. |
| [37](invariants.md) | The brief has one language at a time, kept in its own persisted document, read at the dispatch, stated as the third segment of the panel's title, and switched only where that choice can persist. |

## Common Change Paths

Work on a branch, never on `main`: an ODD gets its own checkout at
`<repo-parent>/<repo-name>-worktrees/<odd>`, created with `worktree_create`
(invariant 12). Verify with `npm test` — every `tests/**/*.test.ts` and `*.test.mts` except
`tests/shell-api` — or with `node --test tests/issues/issues-command.test.ts` for one suite while iterating; the
shell API has its own gate under `node --test tests/shell-api/*.test.ts
tests/shell-api/*.test.mjs` (`npm run test:shell-api`), which needs the `engines` range because
it is TypeScript.

| Change | Start here |
| --- | --- |
| Add or change a command, a tool or a hook | The entry that owns it (`extensions/<group>.ts`: the core owns only the shared event positions and the cards), then the `lib/<module>/` module behind it |
| The image tool, its login, its format acceptance or its temp directory | `lib/image-generation/tool.ts`, `lib/image-generation/auth.ts`, `lib/image-generation/subscription.ts`, `skills/image-generation/SKILL.md` |
| The video slice: the picker, the two tools, the six logins or the skill | `lib/video-generation/command.ts`, `lib/video-generation/assets-tool.ts`, `lib/video-generation/compose-tool.ts`, `lib/video-generation/auth.ts`, `skills/video-generation/SKILL.md` |
| The local Wan pool, its install layers or the generated clip | `lib/video-generation/wan/catalog.ts` (the nine files and the four entries), `wan/store.ts`, `wan/download.ts`, `wan/engine.ts` (`detectBinding`, `detectVulkan`, `fitOf`), `wan/install.ts` (the three layers), `lib/video-generation/generate.ts` (one clip), and the two shared halves `lib/shared/sd-binding.ts` and `lib/shared/gpu-detect.ts` |
| Which reference an image belongs to — the kind, its gates, its failures and its finishing step | `skills/image-generation/SKILL.md`'s decision table (one row per kind sends to `skills/image-generation/references/<kind>.md`), then that reference |
| Whether a route can make a transparent background or another output format, or what `details.alpha` says | `lib/image-generation/providers/index.ts` (`capabilitiesFor`, the ONE route table), then `lib/image-generation/tool.ts` and `lib/image-generation/alpha.ts` |
| The `/image-generation` panel, its keys or its legends | `lib/image-generation/picker-view.ts` (the pure panel: two entries, each list, the two header lines with their scope suffix, `d` global / `s` project / enter, and the block it draws while a local download runs — `update(progress)`, the 24-cell bar, the phase, `esc cancel`), then `lib/image-generation/command.ts` |
| The install block while a model downloads: its phase, its bar, its bytes or its cancel | `lib/image-generation/local/store.ts` (what each phase really reports: `downloading`, `verifying`, `publishing`, the component's declared bytes and the set's total), then `lib/image-generation/picker-view.ts` (`update`, the block, `cancelInstall`) and `lib/image-generation/command.ts` (the install seam, the `refresh` effect) |
| The local models: which file a model is made of, what it needs, its focus, or its generation defaults | `lib/image-generation/local/catalog.ts` (the entries: `focus`, `components` with a role/size/digest each, `requires`, and the trigger/steps/CFG/sampler defaults), then `lib/image-generation/local/store.ts` (install only the missing files, verified; remove only what the entry owns), `lib/image-generation/local/runtime.ts` (roles to the binding's options, LoRAs to `loras`), `lib/image-generation/local/runtime-install.ts` (the native runtime the first local install installs once, into `<agent dir>/npm`, and the one sentence it posts when it cannot) and `lib/image-generation/local/download.ts` |
| Which image provider a call uses, whether one can be selected, or which document holds it | `lib/image-generation/selection.ts` (`resolveSelection` over the two scopes, `canSelect`), then `lib/image-generation/settings.ts` (`providerSources`, the stored keys, the one write) |
| A create, its refusals or its output lines | `lib/worktree/worktree-create.ts`, `lib/worktree/worktree-hooks.ts`, `lib/worktree/worktree-setup.ts` |
| A listing's rows, order or footer | `lib/worktree/worktree-list.ts` |
| Removal, or the deletion guard | `lib/worktree/worktree-remove.ts`, `lib/worktree/worktree-session-guard.ts` |
| A queued warp or the busy evidence | `lib/worktree/worktree-warp-busy.ts`, `lib/worktree/worktree-warp-sessions.ts` |
| How a card draws | `lib/cards/shell-card.ts` for the substrate, `lib/worktree/worktree-cards.ts` |
| The shell API, its slot or its runtime | `lib/shell-api/` — ordinary package code, edited like any other module (invariant 32) |
| The bash heading design | `lib/bash/bash-design.ts`, `lib/bash/bash-frame.ts`, `lib/bash/bash-activity.ts`, `lib/bash/bash-inline-script.ts` |
| A file card or the `Card tool` line it obeys | `lib/files/file-card.ts`, `lib/cards/skill-odd-card.ts`, `lib/files/file-card-markdown.ts`, `lib/files/file-card-resolver.ts` |
| The card of a background-job tool | `lib/cards/jobs-card.ts`, `lib/cards/jobs-card-resolver.ts` |
| The two advisory message cards | `lib/cards/message-card.ts` |
| The `/odd-settings` panel, its pages or its keys | `lib/settings/settings-panel.ts`, `lib/shell-api/settings-rows.ts`, and the row provider behind the page |
| The card style switch, its mirror or the document it writes | `lib/shell-api/card-style-rows.ts` (`cardStyleSwitchRows`), `lib/cards/card-style.ts` (`writeCardStyle`) |
| The `opencode-go` usage source, or the peak rows above the editor | `lib/usage/opencode-usage.ts`, `lib/shared/peak-schedule.ts`, `lib/shared/peak-providers.ts`, `lib/shared/peak-labels.ts` |
| The `Alert` page or one of its peak switches | `lib/shared/alert-rows.ts`, `lib/shared/alert-mode.ts` |
| Prompt text the model reads | `assets/prompts/worktree/odd-worktrees.md`, `assets/prompts/codegraph/*.md`, `assets/prompts/comments/code-comments.md` and `assets/prompts/tasks/tasks-brief.md` with its Spanish `tasks-brief.es.md` beside it, via `lib/odd/odd-worktrees-prompt.ts`, `lib/codegraph/codegraph-rules.ts`, `lib/shared/comments-prompt.ts` and `lib/tasks/tasks-brief.ts` |
| `/issues`, its tabs or its capabilities | `lib/issues/gh-issues.ts`, `lib/issues/issues-view.ts`, `lib/issues/issue-preview.ts` |
| `/prs`, its tabs, its merge step or its capabilities | `lib/issues/gh-prs.ts`, `lib/issues/prs-view.ts`, `lib/issues/pr-preview.ts` |
| The rail section, its count or its caches | `lib/issues/issues-section.ts`, `lib/issues/related-issues-cache.ts`, `lib/issues/issues-cache-store.ts`, `lib/issues/prs-rail-store.ts` |
| The `ODD` rail, its rows or their order | `lib/odd/odd-rail-model.ts`, `lib/odd/odd-rail-section.ts`, `lib/odd/odd-group.ts`, `lib/odd/odd-session.ts` |
| A `bash` command that should force a rail read | `lib/issues/issues-bash-mutation.ts` |
| CodeGraph indexing, daemon, native tools or MCP entry | `lib/codegraph/codegraph-session.ts`, `lib/codegraph/codegraph-index.ts`, `lib/codegraph/codegraph-native-tools.ts`, `lib/codegraph/codegraph-proxy.ts`, `lib/codegraph/codegraph-mcp-config.ts` |
| The `bash` guards | `lib/worktree/worktree-guard.ts`, `lib/skills/skill-read-guard.ts` |

## Related Decisions / Contracts

- [`invariants.md`](invariants.md) — the 37 rules above, in full, with their tests and limits.
- [`code-map.md`](code-map.md) — every module and the one responsibility it owns.
- [`../reference.md`](../reference.md) — panel keys, refusals, and how each surface behaves.
- [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) — the Node versions the suite runs on.
- [`.github/workflows/pr-check.yml`](../../.github/workflows/pr-check.yml) — the commit and PR-title convention.
- [`.github/workflows/release.yml`](../../.github/workflows/release.yml) — tag, environment, publish and verification.
