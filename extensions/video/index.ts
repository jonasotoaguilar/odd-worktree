// @ts-nocheck
// extensions/video/index.ts — video generation as its own Pi extension.
//
// S4 (T10): `extensions/` holds several extensions grouped by what they do, and Pi loads each one
// as an INDEPENDENT extension (its own jiti load with `moduleCache: false`, its own factory call),
// so no two entries share in-memory module state. This file therefore carries exactly its own
// slice: the `/video-generation` command, the `video_assets` and `video_compose` tools and the login
// event that serves `video_assets`. It owns nothing of the monolith's state and nothing of it stays
// behind — unlike image generation there is no card or resolver of its own.
//
// Plain JavaScript under a `.ts` name (`// @ts-nocheck`), like every entry, because
// `tests/fixtures/load-extension.js` copies an entry to a scratch `.mjs` and imports it under plain
// node. Everything below the header is moved byte-for-byte from the monolith.
import { libRequire } from "../../lib/extension-support/lib-seam.ts";
import { issuesSidebarShellApi } from "../../lib/extension-support/shell-api.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes
// it at module load (first publish wins; every later copy hands back the same object). This entry
// sorts AFTER the monolith, so the monolith has usually published it already — but "usually" is not
// a contract: Pi's discovery is a directory listing, not a sorted walk, so this import is what makes
// the gate answer the same way whatever order the host chose. It publishes the object and does
// nothing else — the shell surfaces are still armed by the monolith's own factory.
import "../../lib/shell-api/api.ts";

// video-generation T9 (S8, S9): the SECOND model-facing slice of this package, beside image
// generation and wired in exactly the same two moments for exactly the same reasons. It is not a
// worktree surface either, so it registers inside the shell API gate (invariant 32) and outside the
// `Worktrees+` block, which is what makes `Worktrees+` Off keep it.
//
// What it adds, and what none of it changes:
// - `/video-generation` is its own surface and registers FIRST and on its own, like `/image-generation`:
//   it needs no provider registration and no host tool, so a host that refuses a tool still gets
//   the picker that configures the four sections.
// - THE TWO TOOLS (`video_assets`, `video_compose`) register at the FACTORY, each on its own: one
//   refusal leaves the other, the command and every other surface of this package exactly as it was.
// - THE FIVE LOGIN ENTRIES (`video-pexels`, `video-pixabay`, `video-freesound`, `video-azure`,
//   `video-elevenlabs`) register from ONE `session_start` event, with `ctx.modelRegistry` handed on,
//   because `registerVideoAuth` establishes absence through that registry before it writes anything
//   — Pi 1.8 applies a factory provider write blind, and `unregisterProvider` deletes without an
//   owner check, so the factory must write no provider at all and nothing is ever removed.
// - The entries serve `video_assets` (the stock, music and narration sections) and nothing else, so
//   a host that refused THAT tool attaches no login event: an entry nothing can use is the
//   half-state worth avoiding, exactly as with the image login.
//
// Every step is its own guard: a missing `registerCommand`, `registerTool`, `on` or
// `registerProvider` is a silent false, a module that fails to load is a silent skip, and none of
// them can take the rest of the package down or change what an existing command, tool or login does.
const VIDEO_LOGIN_EVENT = "session_start";

// The one session-start registration of this slice. Synchronous from lookup to write, like the image
// one: `registerVideoAuth` asks the registry before each id and skips the ids another extension
// already serves, so a repeated session only reads and a foreign entry is left exactly as it is.
function registerVideoLoginOnce(pi, ctx) {
  const registry = ctx === null || typeof ctx !== "object" ? null : ctx.modelRegistry;
  if (registry === null || typeof registry !== "object" || typeof registry.getProvider !== "function") return;
  try {
    libRequire("video-generation/auth.js").registerVideoAuth(pi, { registry });
  } catch {
    // An unloadable auth module registers nothing; both tools keep every operation that needs no key.
  }
}

function registerVideoGeneration(pi) {
  // The picker: its own surface, registered before the tools so a host that refuses one keeps it.
  try {
    libRequire("video-generation/command.js").registerVideoGenerationCommand(pi);
  } catch {
    // An unloadable command module leaves both tools exactly as they were.
  }
  // `video_assets`: the half that resolves a credential, and therefore the half the login serves.
  let assetsTool = false;
  try {
    assetsTool = libRequire("video-generation/assets-tool.js").registerVideoAssetsTool(pi) === true;
  } catch {
    // An unloadable tool module leaves the command, the other tool and the package exactly as they were.
  }
  // `video_compose`: no credential of its own (the engine is ffmpeg, or HyperFrames through npx),
  // so it registers whatever happened to its sibling.
  try {
    libRequire("video-generation/compose-tool.js").registerVideoComposeTool(pi);
  } catch {
    // An unloadable tool module leaves the command, the other tool and the package exactly as they were.
  }
  // A refused `video_assets` never attaches the login event; a host without the lifecycle or the
  // provider API attaches none either. Both tools keep serving every operation that needs no key.
  if (!assetsTool) return;
  if (typeof pi.on !== "function" || typeof pi.registerProvider !== "function") return;
  try {
    pi.on(VIDEO_LOGIN_EVENT, (_event, ctx) => registerVideoLoginOnce(pi, ctx));
  } catch {
    // A host that refuses the hook keeps both tools on the operations that need no key.
  }
}

export default function (pi) {
  // Invariant 32 is unchanged by the move: no surface of this package registers without a compatible
  // published object, and the video slice is a surface. The object is published at module load above;
  // a slot another plugin filled with an incompatible object first ("first wins") is not one this
  // package may load on, so the whole slice stays out and the shell API records the notice.
  if (issuesSidebarShellApi() === null) return;
  registerVideoGeneration(pi);
}
