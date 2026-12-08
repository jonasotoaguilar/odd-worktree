// The `## Code comments` block of the orchestrator prompt, as its own extension.
//
// Pi loads each entry as an INDEPENDENT module instance, in `readdirSync` order, so no two entries
// share in-memory module state and none may rely on having loaded first.
//
// It registers no `pi.on` of its own, and that is the contract. The four prompt blocks are appended
// in ONE fixed order — the ODD worktrees rules, the CodeGraph section with the `bash` line, the
// comment rules, the user's name — inside the core's single `before_agent_start` handler, and Pi's
// discovery order cannot promise a position. The core therefore keeps the handler and asks the
// channel `odd-worktree/prompt/comments` for its pieces at the point this block goes
// (`lib/extension-support/process-slot.ts`); this entry only registers one. `Comments+` gates the
// block, and it is read ONCE, at registration, from the shell API's store — a change made on the
// `Tools` page lands on the next load, and a store that cannot be read keeps the group out.
import { libRequire } from "../lib/extension-support/lib-seam.ts";
import { registerPiece } from "../lib/extension-support/process-slot.ts";
import { issuesSidebarShellApi } from "../lib/extension-support/shell-api.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes
// it at module load (first publish wins; every later copy hands back the same object). Pi's discovery
// is a directory listing, not a sorted walk, so this entry may be the first one loaded and the core's
// own import has not run yet: without this the gate would answer "absent" and the block would
// silently never register. It publishes the object and does nothing else — the shell surfaces are
// still armed by the core's own factory.
import "../lib/shell-api/api.ts";

// The inline-comment rules ride the prompt's append-only channel, for the
// primary session and for a `gentle-ai-worker` child only (`assets/prompts/comments/code-comments.md`).
// `Comments+` is their only switch, so nothing here reads `ODD_WORKTREE_PROMPT`.
// The event is the host's `before_agent_start` and this entry reads nothing in it: the block behind
// `libRequire` owns the fields it looks at and appends its section to them.
function appendCommentsBlock(event: unknown) {
  try {
    libRequire("comments-prompt.js").appendCommentsSection(event);
  } catch {
    // The prompt block is best effort.
  }
}

// The group's registration, and the only thing this entry does to the host: the piece. The id is
// stable, so a `/reload` replaces its own piece instead of doubling it; the priority is the one this
// channel runs at, and the order of the four blocks is the core's, decided by where it asks each
// channel.
function registerCommentsPieces() {
  registerPiece("odd-worktree/prompt/comments", {
    id: "comments-section",
    priority: 10,
    run: (event: unknown) => appendCommentsBlock(event),
  });
}

// The host object is unused: the piece above rides this package's own channel, and the core's single
// `before_agent_start` handler is the one that runs it.
export default function (pi: unknown) {
  // Nothing of this package registers without a compatible published object, and a slot another plugin
  // filled with an incompatible object first ("first wins") is not one this package may load on, so
  // nothing registers.
  if (issuesSidebarShellApi() === null) return;
  // `Comments+`: OFF until a stored `true`. A store that cannot be read keeps the group out.
  let modules;
  try {
    modules = libRequire("modules.js").readModules(issuesSidebarShellApi());
  } catch {
    modules = { comments: false };
  }
  if (!modules.comments) return;
  registerCommentsPieces();
}
