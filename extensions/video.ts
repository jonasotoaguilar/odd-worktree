// Video generation as its own extension: the `/video-generation` command, the `video_assets` and
// `video_compose` tools and the login event that serves `video_assets`.
//
// Pi loads each entry as an independent module instance, so no two entries share in-memory module
// state. Unlike image generation there is no card or resolver of its own to share with the core.
import { libRequire } from "../lib/extension-support/lib-seam.ts";
import { issuesSidebarShellApi } from "../lib/extension-support/shell-api.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes
// it at module load (first publish wins; every later copy hands back the same object). This entry
// sorts AFTER the core, so the core has usually published it already — but "usually" is not a
// contract: Pi's discovery is a directory listing, not a sorted walk, so this import is what makes
// the gate answer the same way whatever order the host chose. It publishes the object and does
// nothing else — the shell surfaces are still armed by the core's own factory.
import "../lib/shell-api/api.ts";

// The SECOND model-facing slice of this package, beside image generation and wired in exactly the same
// two moments for exactly the same reasons. It is not a worktree surface either, so it registers
// inside the shell API gate and outside the `Worktrees+` block, which is what makes `Worktrees+` Off
// keep it.
//
// What it adds, and what none of it changes:
// - `/video-generation` is its own surface and registers FIRST and on its own, like `/image-generation`:
//   it needs no provider registration and no host tool, so a host that refuses a tool still gets
//   the picker that configures the four sections.
// - THE TWO TOOLS (`video_assets`, `video_compose`) register at the FACTORY, each on its own: one
//   refusal leaves the other, the command and every other surface of this package exactly as it was.
// - THE SIX LOGIN ENTRIES (`video-pexels`, `video-pixabay`, `video-freesound`, `video-azure`,
//   `video-elevenlabs`, `video-google`) register from ONE `session_start` event, with `ctx.modelRegistry` handed on,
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

// What the video slice asks of the host: the two members the login event is attached with. Everything
// else it does with `pi` it hands whole to `lib/`, which is untyped like every lib module.
interface VideoHost {
  on?: (event: string, handler: (event: unknown, ctx: VideoLoginContext | null | undefined) => void) => void;
  // Checked for presence only: the auth module behind `lib/` is what writes a provider.
  registerProvider?: (...args: unknown[]) => unknown;
}

// The `session_start` context, narrowed to the registry a login entry is established against.
interface VideoLoginContext {
  modelRegistry?: { getProvider?: unknown } | null;
}

// The one session-start registration of this slice. Synchronous from lookup to write, like the image
// one: `registerVideoAuth` asks the registry before each id and skips the ids another extension
// already serves, so a repeated session only reads and a foreign entry is left exactly as it is.
function registerVideoLoginOnce(pi: VideoHost, ctx: VideoLoginContext | null | undefined) {
  const registry = ctx === null || typeof ctx !== "object" ? null : ctx.modelRegistry;
  if (registry === null || typeof registry !== "object" || typeof registry.getProvider !== "function") return;
  try {
    libRequire("video-generation/auth.js").registerVideoAuth(pi, { registry });
  } catch {
    // An unloadable auth module registers nothing; both tools keep every operation that needs no key.
  }
}

function registerVideoGeneration(pi: VideoHost) {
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

export default function (pi: VideoHost) {
  // Nothing of this package registers without a compatible published object, and the video slice is a
  // surface. A slot another plugin filled with an incompatible object first ("first wins") is not one
  // this package may load on, so the whole slice stays out and the shell API records the notice.
  if (issuesSidebarShellApi() === null) return;
  registerVideoGeneration(pi);
}
