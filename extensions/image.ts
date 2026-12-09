// Image generation as its own extension: the `/image-generation` command, the `image_generate` tool
// and the login event that serves it.
//
// Pi loads each entry as an independent module instance, so no two entries share in-memory module
// state. The card the tool paints is `image-generation/card-resolver.js` (`registerImageCard`), which
// reads the worktree tool card metrics the core owns.
import { libRequire } from "../lib/extension-support/lib-seam.ts";
import { issuesSidebarShellApi } from "../lib/extension-support/shell-api.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes
// it at module load (first publish wins; every later copy hands back the same object). The import is
// here because Pi imports AND activates each entry before it looks at the next one, and
// `extensions/image.ts` sorts before `extensions/odd-worktree-tools.ts`: without this, the core would
// not have published anything yet and the gate would answer "absent", leaving image generation
// silently unregistered. It publishes the object and does nothing else — the shell surfaces are still
// armed by the core's own factory.
import "../lib/shell-api/api.ts";

// Image generation is NOT a worktree surface, but it is still a SURFACE: it registers inside the shell
// API gate (nothing registers without a compatible published object) and outside the `Worktrees+`
// block, which is what makes `Worktrees+` Off keep it. Its login is Pi’s own `/login` entry —
// the auth-only provider `codex-images` — so the person signs in from Pi’s menu and no
// command of this package exists. The TOOL reads that existing login; it never signs in.
//
// WHY THE TWO WRITES HAPPEN AT DIFFERENT MOMENTS (Pi 1.8, confirmed from its public source and
// docs): `pi.registerProvider` called in the FACTORY is only QUEUED and applied blindly once the
// runner initialises — a duplicate id silently merges/overwrites whichever extension registered it
// first — `ExtensionAPI` exposes no registry to ask, a deferred flush failure is not observable from
// the factory, and `pi.unregisterProvider` deletes another extension’s entry without any owner
// check. So the factory must NOT write a provider, and must not try to undo one either. What Pi does
// offer is `ctx.modelRegistry.getProvider(id)` in a session_start context, and a
// `registerProvider` called after the initial load “ takes effect immediately”.
//
// So:
// - THE TOOL REGISTERS AT THE FACTORY, exactly once, and it is the half a host refusal removes.
// - THE LOGIN ENTRY REGISTERS FROM ONE session_start EVENT, and only when the factory actually left
//   a tool behind: an entry with no surface is the half-state worth avoiding. The handler asks the
//   REAL registry first and writes only when that lookup positively shows the id is absent —
//   synchronously, with no await between the check and the write. A composed provider or another
//   extension’s registration is left exactly as it is, and a lookup that cannot establish absence
//   (throwing, no `getProvider`, no registry) registers nothing rather than guess.
// - NOTHING IS EVER REMOVED. If the host lacks the lifecycle or the provider API, if the tool was
//   refused, or if the registration throws, the tool keeps serving from the ChatGPT/Codex account
//   login Pi already stores.
// - This is NOT a transaction: Pi 1.8 cannot offer one, so nothing here claims atomicity, and
//   nothing here can protect the entry from a third-party write that lands later.
//
// Nothing here is per turn: the model enum and the description are fixed by the tool module when it
// registers, the login is resolved only when the tool is invoked, and the one lifecycle hook
// registers a provider and nothing else.
const IMAGE_LOGIN_EVENT = "session_start";

// What image generation asks of the host: the lifecycle hook the login event rides, and the provider
// write the login makes once the registry showed the id absent. Everything else it does with `pi` it
// hands whole to `lib/`, which is untyped like every lib module.
interface ImageHost {
  on?: (event: string, handler: (event: unknown, ctx: ImageLoginContext | null | undefined) => void) => void;
  registerProvider?: (provider: unknown) => void;
}

// The one host member the login itself writes through, and it writes only after the factory found it.
interface ImageLoginHost {
  registerProvider: (provider: unknown) => void;
}

// The `session_start` context, narrowed to the registry the absence check is made against.
interface ImageLoginContext {
  modelRegistry?: { getProvider?: unknown } | null;
}

// The one session-start registration. Synchronous from the lookup to the write: an `await` here
// would open the window this whole design exists to keep shut, so there is none.
function registerImageLoginOnce(pi: ImageLoginHost, ctx: ImageLoginContext | null | undefined) {
  let providerId = "codex-images";
  let provider = null;
  try {
    const authModule = libRequire("image-generation/auth.js");
    if (authModule === null || typeof authModule !== "object") return;
    if (typeof authModule.PROVIDER_ID === "string" && authModule.PROVIDER_ID !== "") providerId = authModule.PROVIDER_ID;
    if (typeof authModule.createImageAuthProvider !== "function") return;
    provider = authModule.createImageAuthProvider();
  } catch {
    // An unloadable auth module registers nothing; the stored account login still serves the tool.
    return;
  }
  if (provider === null || typeof provider !== "object") return;
  const registry = ctx === null || typeof ctx !== "object" ? null : ctx.modelRegistry;
  if (registry === null || typeof registry !== "object" || typeof registry.getProvider !== "function") return;
  let existing;
  try {
    existing = registry.getProvider(providerId);
  } catch {
    // Fail closed: a lookup that cannot establish absence never overwrites what it cannot see.
    return;
  }
  // A composed provider, or another extension’s registration, is served as it is. The resolver asks
  // the REGISTRY for this id, so either registrant serves the tool.
  if (existing !== undefined && existing !== null) return;
  try {
    pi.registerProvider(provider);
  } catch {
    // A refused write leaves the tool on the account login Pi already stores; nothing is removed.
  }
}

function registerImageGeneration(pi: ImageHost) {
  // `/image-generation` is its own surface beside the tool — the picker that writes the chosen model
  // and its effort into Pi’s own settings document, and the local model catalog with its install and
  // remove. It registers first and on its own, because it needs no provider registration and no host
  // tool: a host that refuses the tool still gets the picker.
  try {
    libRequire("image-generation/command.js").registerImageModelCommand(pi);
  } catch {
    // An unloadable command module leaves the tool and the login exactly as they were.
  }
  // THE TOOL: the only registration that happens before a session exists, and the only one whose
  // refusal makes the login entry pointless.
  let toolRegistered = false;
  try {
    toolRegistered = libRequire("image-generation/tool.js").registerImageGenerateTool(pi) === true;
  } catch {
    // An unloadable tool module leaves the package exactly as it was.
  }
  // A refused tool never attaches the login event: an entry nothing can use is exactly the
  // half-state to avoid. A host without the lifecycle or the provider API keeps the tool, which then
  // serves from the account login Pi already stores.
  if (!toolRegistered) return;
  if (typeof pi.on !== "function" || typeof pi.registerProvider !== "function") return;
  // Held from the narrowed member: the hook's handler is a closure, and narrowing of a property does
  // not reach into one.
  const registerProvider = pi.registerProvider;
  try {
    pi.on(IMAGE_LOGIN_EVENT, (_event, ctx) => registerImageLoginOnce({ registerProvider }, ctx));
  } catch {
    // A host that refuses the hook keeps the tool on the stored account login; nothing is removed.
  }
}

export default function (pi: ImageHost) {
  // Nothing of this package registers without a compatible published object, and image generation is a
  // surface. A slot another plugin filled with an incompatible object first ("first wins") is not one
  // this package may load on, so the whole slice stays out and the shell API records the notice.
  if (issuesSidebarShellApi() === null) return;
  registerImageGeneration(pi);
}
