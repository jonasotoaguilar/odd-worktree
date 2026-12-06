# Codebase Mental Model

Read this before tracing code. It states what this package owns, where execution
starts, which rule each change must preserve, and where to begin.

## What This Codebase Owns

One Pi extension package, `pi-odd-worktree`: five agent tools (`worktree_create`,
`worktree_list`, `image_generate`, `video_assets` and `video_compose`), six panels (`/warp`, `/odd`, `/files`, `/issues`, `/prs`, `/tasks`), the
`/identity` command, `/image-generation` and `/video-generation` (the two pickers beside the two
model-facing slices), two
optional sidebar sections — the `GITHUB` issues rail and the `ODD` rail — and two tool designs on the shell API — the `activity`
value of its `Card tool` line (`bash`, the read-only shell tools `grep`, `find`,
`ls`, `read`, `write` and `edit`, the last two through a scope limited to
skill and ODD paths, which is what lets the file cards ask about them, the four
background-job tools, and the five native CodeGraph tools this package registers) and the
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
rail sections and the design (which the file cards read). The two host shortcuts are
neither: the file picker's `alt+p` and the issues panel's `alt+i` are
bound directly on the host, and `GENTLE_PI_FILES_KEY` and `GENTLE_PI_ISSUES_KEY`
override them. `gh` is optional and belongs to the three GitHub surfaces
alone — `/issues`, `/prs` and the `GITHUB` rail section: it is a local `PATH` walk
(`lib/which-command.js`), never a child process,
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
  `color` one, and this package owns no
  preference at all (invariants 2, 3, 23).
- Any child process through a shell string: fixed argv, always (invariant 9).

## Main Flow

1. `extensions/odd-worktree-tools.ts` — the only entry point the host loads. Its
   factory calls the shell API's factory first (`lib/shell-api/`, imported as
   `../lib/shell-api/extension.ts`, which published the API slot at module load), so
   the API is published before anything here looks for its object; then, if the slot
   holds a compatible object, it registers the nine commands this package owns
   (`/issues` and `/prs`
   only when the
   local `gh` probe finds the CLI), the two worktree tools, the message renderer, the file
   card, the two rail sections (`GITHUB`, also `gh` only, and `ODD`, scoped to the
   ODDs the session is associated with inside its registered worktrees and therefore
   outside `Worktrees+`), the two tool
   designs and the hooks. The THIRD tool, `image_generate`, is a surface too — it registers
   inside that slot check, like every other one — but it sits OUTSIDE the module switches,
   because image generation is not a worktree surface: `lib/image-generation/`'s one tool loads
   whatever the switches say, on every host — it registers no provider of its own and resolves
   the Codex OAuth login Pi already holds when it runs. Its provider is the one `/image-generation`
   selected, resolved once per call by `lib/image-generation/selection.js` from Pi's own local
   readiness: the project value (`s`) while it is ready, else the global one (`d`), else the
   resolver's own choice, and it takes no provider or model parameter at all. Since T32 it also takes
   `background` and `outputFormat`, dispatched only where the route's wire really carries them —
   `transparent` only on the subscription and the openai wire, and only with png or webp — and its
   answer reports what the SAVED file's header proves about alpha (`present`, `absent`,
   `unverified`) instead of promising transparency. It adds no hook, probe or per-turn
   model refresh. The VIDEO slice is wired in the same two moments and for the same reasons:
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
2. `lib/worktree-*.js` — a create validates and plans in
   `lib/worktree-create.js`, prepares through `lib/worktree-hooks.js`, then
   `lib/worktree-setup-runner.js` starts the install as a tracked background
   task; a listing renders in `lib/worktree-list.js`; `/warp` composes
   `lib/warp-*.js`; `/odd` reads through `lib/odd-docs.js`.
3. `lib/worktree-git.js` — the one git seam, where a child argv leaves for git,
   with `lib/worktree-remove.js` the one removal. `lib/gh-issues.js` and
   `lib/gh-prs.js` are the `gh` seams of the three GitHub surfaces, reached only by a
   read that is already off the
   session path; `lib/issues-cache-store.js` and `lib/prs-rail-store.js` write the
   two cache documents
   under the user's cache home; the file cards own no switch and ask the shell API's
   published reader on every paint (invariant 23);
   `lib/codegraph-mcp-config.js` is the only
   toucher of the user's own MCP configuration (invariant 19).

## Major Areas

Every module and what it owns is one row in [`code-map.md`](code-map.md).

| Area | Responsibility | Start here |
| --- | --- | --- |
| Extension entry point | Registration, renderers, optional shell API surfaces, hooks | `extensions/odd-worktree-tools.ts` |
| Shell API | This package's own extension point for gentle-shell — the slot and every compat key, rows, the rail, card styles and transforms, tool and message designs, the store — plus its own suite and docs | `lib/shell-api/index.ts`, `lib/shell-api/extension.ts`, `docs/shell-api/` |
| Tasks board | The per-clone kanban: model, append-only journal store, view, controller, panel, the issue field the board keeps to ONE rule with its create mark (`issuePair`: a card relates an issue or creates its own, never both, and an edit sets or clears the mark it shows), the PR capture and the issue capture (each only in this checkout's own repository), the claim tag the `input` hook verifies on a consumed text (only when it STARTS with the tag, and then whole), and the deep brief a send dispatches (`tasks-brief.js`: the claim tag, the card's own words and the brief, with no heading and no issue marker; the exploration is delegated to the read-only explorer first, with the four Depth questions, and a closing half that settles the questions and turns the work into an ODD document to implement — with one clause for a card marked as one that must create its issue, the prose being one file per language with Spanish as the default, and `lib/tasks-language.js` deciding which one a dispatch carries). A busy agent is intentionally unsupported: `x` only says to retry, so there is no queue, no marker and no grace | `lib/tasks-board.js` |
| Worktrees | Create, list, ownership, removal, the `bash` guards | `lib/worktree-create.js` |
| `/warp` panel | Selector, extended list, create wizard, delete confirmation, queued warp | `lib/warp-selector-view.js` |
| ODD reader | `odd/tasks/*.md` discovery, ordering and markdown rendering; the grouped model and the `ODD` rail | `lib/odd-view.js` |
| `/issues` | The `gh` client, the view, the repository pin, the linked-PR click and the rail section with its two cache halves | `lib/gh-issues.js` |
| `/prs` | The pull-request `gh` client, the panel, its preview, the linked-issue click and the rail's pull-request count | `lib/gh-prs.js` |
| Cards | The card substrate, the tool cards, the file cards and the two tool designs | `lib/shell-card.js` |
| Prompt blocks | The `## ODD worktrees` text and the `## Code exploration` role texts | `lib/codegraph-rules.js` |
| CodeGraph wiring | Index, lock, daemon, the five native tools, the agents' `tools.json`, the MCP entry it takes out, compaction, edit sync | `lib/codegraph-session.js` |
| Tests | The plain-JS suites and their fixtures (`tools/*.test.js`), plus the shell API's own TypeScript suite (`tools/shell-api/*.test.ts`, `.test.mjs`) | `tools/*.test.js` |

## Core Invariants

Read these before your first edit: a change that breaks one is wrong even when
its tests pass. The numbers are cited across this repository; the full sentence
for each is in [`invariants.md`](invariants.md).

| # | Rule a change must preserve |
| --- | --- |
| [1](invariants.md) | One extension entry point: `pi.extensions` is exactly `["./extensions/odd-worktree-tools.ts"]` and `extensions/` holds no other file. |
| [2](invariants.md) | No customize command, plugin-tools toggle or Herdr panel surface; CodeGraph only as 18 and 19 allow. |
| [3](invariants.md) | The shipped surface is exactly nine commands (`/warp`, `/odd`, `/files`, `/identity`, `/image-generation`, `/video-generation`, `/issues`, `/prs` and `/tasks`), five tools (`worktree_create`, `worktree_list`, the transversal `image_generate` and the transversal `video_assets` and `video_compose`), two sidebar sections and two tool designs. |
| [4](invariants.md) | Deletion refuses on a live session and discloses every caveat it could not resolve. |
| [5](invariants.md) | Deletion is git only: `git worktree remove <absolute path>`, branch kept. |
| [6](invariants.md) | `/issues` keeps repository identity pinning, and refuses a mutation after the remote moves. |
| [7](invariants.md) | `/issues` capabilities fail closed: anything but a literal `true` means no mutation. |
| [8](invariants.md) | The package ships `extensions`, `lib`, `skills`, `tools` and `README.md` only: two skills, `image-generation` (which may carry its own `references/`, `assets/`, `hooks/` and Pillow-only `scripts/`) and `video-generation` (which carries its `NOTICE.md`, `references/`, `assets/` and `hooks/`, and no `scripts/`). |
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
| [32](invariants.md) | The shell API is native: `lib/shell-api/` is this package's own code at the same slot and store, loaded first by the entry, with no external dependency, no import by package name and no copy rule. |
| [33](invariants.md) | The tasks board is one append-only journal read back after every write; an in-progress task goes back to backlog only with its EXACT owner, forward to done with the owner or its `/warp` lineage, done is terminal, anyone deletes, and a deleted session returns an in-progress task to backlog, while a session with no id yet sends nothing and reaches no `In progress`; a busy agent is intentionally unsupported (`x` only says to retry, and no queue, marker or grace exists), and every idle prompt carries a claim tag the host's `input` event verifies before the turn starts — only on a text that STARTS with the tag, decided whole, so a restored or resumed text is swallowed instead of arriving twice and nothing the person wrote is ever rewritten. |
| [34](invariants.md) | A skill's triggers are DATA, one reminder per skill per session is the whole effect, and only a regular file of at most 16 KiB is read. |
| [35](invariants.md) | The `/files` query matches like fzf — every term a subsequence of the whole path, smart case, ranked by score — and the characters it matched are the ones painted, in the original path's own offsets and inside the cursor's band too; a note holds 600 characters over at most ten rows. |
| [36](invariants.md) | A task relates an issue or creates its own, never both (`issuePair`, written by a creation and by an edit), and a dispatch states the task once — tag, card text, brief — with no heading and no issue marker; both captures take only this checkout's repository. |
| [37](invariants.md) | The brief has one language at a time, kept in its own persisted document, read at the dispatch, stated as the third segment of the panel's title, and switched only where that choice can persist. |

## Common Change Paths

Work on a branch, never on `main`: an ODD gets its own checkout at
`<repo-parent>/<repo-name>-worktrees/<odd>`, created with `worktree_create`
(invariant 12). Verify with `node --test tools/*.test.js`, or with
`node --test tools/issues-command.test.js` for one suite while iterating; the
shell API has its own gate under `node --test tools/shell-api/*.test.ts
tools/shell-api/*.test.mjs` (`npm run test:shell-api`), which needs Node >= 22.18.

| Change | Start here |
| --- | --- |
| Add or change a command, a tool or a hook | `extensions/odd-worktree-tools.ts`, then the `lib/` module behind it |
| The image tool, its login, its format acceptance or its temp directory | `lib/image-generation/tool.js`, `lib/image-generation/auth.js`, `lib/image-generation/subscription.js`, `skills/image-generation/SKILL.md` |
| The video slice: the picker, the two tools, the six logins or the skill | `lib/video-generation/command.js`, `lib/video-generation/assets-tool.js`, `lib/video-generation/compose-tool.js`, `lib/video-generation/auth.js`, `skills/video-generation/SKILL.md` |
| The local Wan pool, its install layers or the generated clip | `lib/video-generation/wan/catalog.js` (the nine files and the four entries), `wan/store.js`, `wan/download.js`, `wan/engine.js` (`detectBinding`, `detectVulkan`, `fitOf`), `wan/install.js` (the three layers), `lib/video-generation/generate.js` (one clip), and the two shared halves `lib/sd-binding.js` and `lib/gpu-detect.js` |
| Which reference an image belongs to — the kind, its gates, its failures and its finishing step | `skills/image-generation/SKILL.md`'s decision table (one row per kind sends to `skills/image-generation/references/<kind>.md`), then that reference |
| Whether a route can make a transparent background or another output format, or what `details.alpha` says | `lib/image-generation/providers/index.js` (`capabilitiesFor`, the ONE route table), then `lib/image-generation/tool.js` and `lib/image-generation/alpha.js` |
| The `/image-generation` panel, its keys or its legends | `lib/image-generation/picker-view.js` (the pure panel: two entries, each list, the two header lines with their scope suffix, `d` global / `s` project / enter, and the block it draws while a local download runs — `update(progress)`, the 24-cell bar, the phase, `esc cancel`), then `lib/image-generation/command.js` |
| The install block while a model downloads: its phase, its bar, its bytes or its cancel | `lib/image-generation/local/store.js` (what each phase really reports: `downloading`, `verifying`, `publishing`, the component's declared bytes and the set's total), then `lib/image-generation/picker-view.js` (`update`, the block, `cancelInstall`) and `lib/image-generation/command.js` (the install seam, the `refresh` effect) |
| The local models: which file a model is made of, what it needs, its focus, or its generation defaults | `lib/image-generation/local/catalog.js` (the entries: `focus`, `components` with a role/size/digest each, `requires`, and the trigger/steps/CFG/sampler defaults), then `lib/image-generation/local/store.js` (install only the missing files, verified; remove only what the entry owns), `lib/image-generation/local/runtime.js` (roles to the binding's options, LoRAs to `loras`), `lib/image-generation/local/runtime-install.js` (the native runtime the first local install installs once, into `<agent dir>/npm`, and the one sentence it posts when it cannot) and `lib/image-generation/download.js` |
| Which image provider a call uses, whether one can be selected, or which document holds it | `lib/image-generation/selection.js` (`resolveSelection` over the two scopes, `canSelect`), then `lib/image-generation/settings.js` (`providerSources`, the stored keys, the one write) |
| A create, its refusals or its output lines | `lib/worktree-create.js`, `lib/worktree-hooks.js`, `lib/worktree-setup.js` |
| A listing's rows, order or footer | `lib/worktree-list.js` |
| Removal, or the deletion guard | `lib/worktree-remove.js`, `lib/worktree-session-guard.js` |
| A queued warp or the busy evidence | `lib/worktree-warp-busy.js`, `lib/worktree-warp-sessions.js` |
| How a card draws | `lib/shell-card.js` for the substrate, `lib/worktree-cards.js` |
| The shell API, its slot or its runtime | `lib/shell-api/` — ordinary package code, edited like any other module (invariant 32) |
| The bash heading design | `lib/bash-design.js`, `lib/bash-frame.js`, `lib/bash-activity.js`, `lib/bash-inline-script.js` |
| A file card or the `Card tool` line it obeys | `lib/file-card.js`, `lib/skill-odd-card.js`, `lib/file-card-markdown.js`, `lib/file-card-resolver.js` |
| The card of a background-job tool | `lib/jobs-card.js`, `lib/jobs-card-resolver.js` |
| The two advisory message cards | `lib/message-card.js` |
| The `opencode-go` usage source, or the peak rows above the editor | `lib/opencode-usage.js`, `lib/peak-schedule.js`, `lib/peak-providers.js`, `lib/peak-labels.js` |
| The `Alert` page or one of its peak switches | `lib/alert-rows.js`, `lib/alert-mode.js` |
| Prompt text the model reads | `lib/worktree-prompt/odd-worktrees.md`, `lib/codegraph-prompt/*.md`, `lib/comments-prompt/code-comments.md` and `lib/tasks-prompt/tasks-brief.md` with its Spanish `tasks-brief.es.md` beside it, via `lib/odd-worktrees-prompt.js`, `lib/codegraph-rules.js`, `lib/comments-prompt.js` and `lib/tasks-brief.js` |
| `/issues`, its tabs or its capabilities | `lib/gh-issues.js`, `lib/issues-view.js`, `lib/issue-preview.js` |
| `/prs`, its tabs, its merge step or its capabilities | `lib/gh-prs.js`, `lib/prs-view.js`, `lib/pr-preview.js` |
| The rail section, its count or its caches | `lib/issues-section.js`, `lib/related-issues-cache.js`, `lib/issues-cache-store.js`, `lib/prs-rail-store.js` |
| The `ODD` rail, its rows or their order | `lib/odd-rail-model.js`, `lib/odd-rail-section.js`, `lib/odd-group.js`, `lib/odd-session.js` |
| A `bash` command that should force a rail read | `lib/issues-bash-mutation.js` |
| CodeGraph indexing, daemon, native tools or MCP entry | `lib/codegraph-session.js`, `lib/codegraph-index.js`, `lib/codegraph-native-tools.js`, `lib/codegraph-proxy.js`, `lib/codegraph-mcp-config.js` |
| The `bash` guards | `lib/worktree-guard.js`, `lib/skill-read-guard.js` |

## Related Decisions / Contracts

- [`invariants.md`](invariants.md) — the 37 rules above, in full, with their tests and limits.
- [`code-map.md`](code-map.md) — every module and the one responsibility it owns.
- [`../reference.md`](../reference.md) — panel keys, refusals, and how each surface behaves.
- [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) — the Node versions the suite runs on.
- [`.github/workflows/pr-check.yml`](../../.github/workflows/pr-check.yml) — the commit and PR-title convention.
- [`.github/workflows/release.yml`](../../.github/workflows/release.yml) — tag, environment, publish and verification.
