// @ts-nocheck
// extensions/comments/index.ts — the COMMENTS group as its own Pi extension.
//
// S4 (T10): `extensions/` holds several extensions grouped by what they do, and Pi loads each one as
// an INDEPENDENT extension (its own jiti load with `moduleCache: false`, its own factory call, in
// `readdirSync` order), so no two entries share in-memory module state and none may rely on having
// loaded first. This entry carries what `Comments+` gates: the `## Code comments` block of the
// orchestrator prompt, for the primary session and for a `gentle-ai-worker` child, with the decision
// itself in `lib/comments/comments-prompt.ts`.
//
// It registers no `pi.on` of its own, and that is the contract. The four prompt blocks are appended in
// ONE fixed order — the ODD worktrees rules, the CodeGraph section with the `bash` line, the comment
// rules, the user's name — inside the core's single `before_agent_start` handler, and a second entry
// cannot promise a position in Pi's discovery order. The core therefore keeps the handler and, at the
// exact point this block sat, asks the channel `odd-worktree/prompt/comments` for its pieces
// (`lib/extension-support/process-slot.ts`); this entry only registers one. `Comments+` is read here
// the way the monolith read it — the same store, at the same moment, registration.
//
// Plain JavaScript under a `.ts` name (`// @ts-nocheck`), like every entry, because
// `tests/fixtures/load-extension.js` copies an entry to a scratch `.mjs` and imports it under plain
// node. Everything below the header is moved byte-for-byte from the monolith.
import { libRequire } from "../../lib/extension-support/lib-seam.ts";
import { registerPiece } from "../../lib/extension-support/process-slot.ts";
import { issuesSidebarShellApi } from "../../lib/extension-support/shell-api.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes
// it at module load (first publish wins; every later copy hands back the same object). Pi's discovery
// is a directory listing, not a sorted walk, so this entry may be the first one loaded and the
// monolith's own import has not run yet: without this the gate would answer "absent", `Comments+`
// would read as absent and the block would silently never register. It publishes the object and does
// nothing else — the shell surfaces are still armed by the monolith's own factory.
import "../../lib/shell-api/api.ts";

// S4 (comments-plus): the inline-comment rules ride the prompt's append-only channel, for the
// primary session and for a `gentle-ai-worker` child only (`assets/prompts/comments/code-comments.md`).
// `Comments+` is their only switch, so nothing here reads `ODD_WORKTREE_PROMPT`.
function appendCommentsBlock(event) {
  try {
    libRequire("comments-prompt.js").appendCommentsSection(event);
  } catch {
    // The prompt block is best effort.
  }
}

// The group's registration, and the only thing this entry does to the host: the piece. The id is
// stable, so a `/reload` replaces its own piece instead of doubling it, and the priority is the one
// this channel runs at — it holds one block, and the position relative to the other three is the
// core's, decided by where the core asks the channel.
function registerCommentsPieces() {
  registerPiece("odd-worktree/prompt/comments", {
    id: "comments-section",
    priority: 10,
    run: (event) => appendCommentsBlock(event),
  });
}

export default function (pi) {
  // Invariant 32 is unchanged by the move: nothing of this package registers without a compatible
  // published object, and the block registered inside that same gate in the monolith. The object is
  // published at module load above; a slot another plugin filled with an incompatible object first
  // ("first wins") is not one this package may load on, so nothing registers.
  if (issuesSidebarShellApi() === null) return;
  // `Comments+`: OFF until a stored `true`, read ONCE and here, exactly like the monolith's own
  // `oddModules.comments` — a change made on the `Tools` page lands on the next load. The fallback is
  // the monolith's: a store that cannot be read keeps the group out.
  let modules;
  try {
    modules = libRequire("modules.js").readModules(issuesSidebarShellApi());
  } catch {
    modules = { comments: false };
  }
  if (!modules.comments) return;
  registerCommentsPieces();
}
