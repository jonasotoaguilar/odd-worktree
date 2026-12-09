// The user's own name, as its own extension: the `/identity` command and the one line of the
// orchestrator prompt it rides.
//
// Pi loads each entry as an INDEPENDENT module instance, in `readdirSync` order, so no two entries
// share in-memory module state and none may rely on having loaded first.
//
// TRANSVERSAL on purpose: no module switch gates it, because the name is the person's and not one of
// the package's optional halves. The stored name itself is the switch of the prompt line.
//
// The prompt line registers no `pi.on` of its own, and that is the contract. The four blocks are
// appended in ONE fixed order — the ODD worktrees rules, the CodeGraph section with the `bash` line,
// the comment rules, the user's name — inside the core's single `before_agent_start` handler, and Pi's
// discovery order cannot promise a position. The core keeps the handler and asks the channel
// `odd-worktree/prompt/identity` for its pieces at the point this block goes
// (`lib/extension-support/process-slot.ts`); this entry only registers one.
//
// The one thing it cannot own is the repaint a stored name asks for: what a repaint means, and which
// session may ask for one, is the prompt card's lifecycle in the core extension, so it sits in
// `lib/extension-support/prompt-repaint.ts`, behind a process slot the core fills.
import { libRequire } from "../lib/extension-support/lib-seam.ts";
import { registerPiece } from "../lib/extension-support/process-slot.ts";
import { issuesSidebarShellApi } from "../lib/extension-support/shell-api.ts";
import { askForPromptRepaint } from "../lib/extension-support/prompt-repaint.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes
// it at module load (first publish wins; every later copy hands back the same object). Pi's discovery
// is a directory listing, not a sorted walk, so this entry may be the first one loaded and the core's
// own import has not run yet: without this the gate would answer "absent" and both the command and the
// prompt line would silently not register. It publishes the object and does nothing else — the shell
// surfaces are still armed by the core's own factory.
import "../lib/shell-api/api.ts";

// The user's own name, one line, in its own try/catch. TRANSVERSAL on purpose: no module switch gates
// it, and the stored name itself is the switch — a child session and a named-agent event get nothing,
// because the line is the orchestrator's.
// What `/identity` asks of the host: one command registry and the notice it reports through. Nothing
// else of the host object is touched, so nothing else is declared.
interface IdentityCommandContext {
  ui?: { notify?: (text: string, level?: string) => void };
}

interface IdentityHost {
  registerCommand?: (name: string, command: {
    description: string;
    handler: (args: string, ctx: IdentityCommandContext) => void;
  }) => void;
}

let userIdentityModule;

// The event is the host's `before_agent_start`, forwarded whole: the lib block owns the fields it
// reads and appends the line to them.
function appendIdentityBlock(event: unknown) {
  try {
    // The module this load read at registration; a load that could not read it tries once more per
    // prompt.
    (userIdentityModule ||= libRequire("user-identity.js")).appendUserIdentitySection(event);
  } catch {
    // The prompt block is best effort.
  }
}

// `/identity`: the user's own name.
//
// TRANSVERSAL, like `/files` and `/odd`: it is registered wherever the shell API is
// and takes no module switch, because the name is the person's, not one of the
// package's optional halves. The name lives in the shell API's own store
// (`lib/shared/user-identity.ts`, document `identity`), so it survives a restart, and
// the card learns about it by READING that document on every paint — which is
// why a change only has to ask for ONE repaint instead of invalidating
// anything: every prompt already on screen, old or new, heads with the name the
// next frame reads.
//
// `clear` is RESERVED: it is the one argument that is a verb. Anything else is a
// name, normalized by the lib module, and a value that does not normalize is
// refused with one sentence and writes nothing.

// The two state reports and the one refusal. A name that is stored is said as it
// was stored (normalized), and an unset one says what the card heads with.
function identityStateText(name: string | null | undefined): string {
  return name === undefined || name === null
    ? 'identity: not set · messages head with "You"'
    : `identity: ${name}`;
}
const IDENTITY_REFUSAL = 'identity: a name needs 1-40 printable characters and no markdown heading';

function registerIdentityCommand(pi: IdentityHost | null | undefined) {
  if (typeof pi?.registerCommand !== 'function') return;
  pi.registerCommand('identity', {
    description: "Store your name, which heads your prompts instead of \"You\" and rides one line of the orchestrator prompt; `clear` is reserved and unsets it",
    handler: (args: string, ctx: IdentityCommandContext) => {
      const notify = ctx && ctx.ui && typeof ctx.ui.notify === 'function' ? ctx.ui.notify : undefined;
      // The optional-call posture every command here uses, plus the one thing a
      // report can still cost: a UI that throws is never a failed write.
      const say = (text: string, level?: string) => {
        try {
          if (level === undefined) notify?.(text);
          else notify?.(text, level);
        } catch {
          // A dead UI never turns a report into a throw.
        }
      };
      const raw = String(args ?? '').trim();
      try {
        const identity = libRequire('user-identity.js');
        const resolver = libRequire('file-card-resolver.js');
        const api = resolver && typeof resolver.shellApi === 'function' ? resolver.shellApi() : undefined;
        const before = identity.readIdentityName(api);
        if (raw.length === 0) {
          say(identityStateText(before));
          return;
        }
        // The reserved word is decided on the NORMALIZED value, in any case: `cle\u0001ar` only
        // BECOMES `clear` once the control is dropped, and treating it as a name would store a
        // name the command could never unset — `clear` is always the verb.
        const normalized = identity.normalizeIdentityName(raw);
        if (normalized !== undefined && normalized.toLowerCase() === 'clear') {
          identity.clearIdentityName(api);
          const after = identity.readIdentityName(api);
          say(identityStateText(after));
          // ONE repaint, and only when the stored state actually changed: the
          // prompts already on screen need it, an unchanged one already has it.
          if (after !== before) askForPromptRepaint();
          return;
        }
        // A refused name writes nothing, so it says the one sentence and stops.
        if (normalized === undefined) {
          say(IDENTITY_REFUSAL, 'error');
          return;
        }
        // A value the store already holds changes nothing: no write and no repaint, and the
        // state is still said honestly.
        if (normalized === before) {
          say(identityStateText(before));
          return;
        }
        if (!identity.writeIdentityName(api, raw)) {
          say(IDENTITY_REFUSAL, 'error');
          return;
        }
        say(identityStateText(normalized));
        // ONE repaint, and only for a change: the prompts already on screen need it.
        askForPromptRepaint();
      } catch {
        // A store this build cannot read is no name, never a crash of the command.
        say('identity: the name could not be read or written', 'error');
      }
    },
  });
}

// The group's registration: the command, the prompt line as a piece, and the one lib read this load
// makes. The read is HERE, at registration, and not left to the prompt itself: `libRequire` drops this
// load's lib subtree from the require cache on its FIRST call (one load, one fresh read), and a first
// call made mid-session purges under a running session — handing the next reader a fresh module and
// forgetting every seam a caller had patched onto the old one. The piece id is stable, so a `/reload`
// replaces its own instead of doubling it.
function registerIdentitySurface(pi: IdentityHost) {
  try {
    userIdentityModule = libRequire("user-identity.js");
  } catch {
    // A module that cannot load leaves the block out; it never breaks the prompt.
  }
  registerIdentityCommand(pi);
  registerPiece("odd-worktree/prompt/identity", {
    id: "identity-section",
    priority: 10,
    run: (event: unknown) => appendIdentityBlock(event),
  });
}

export default function (pi: IdentityHost) {
  // Nothing of this package registers without a compatible published object, and a slot another plugin
  // filled with an incompatible object first ("first wins") is not one this package may load on, so
  // nothing registers.
  if (issuesSidebarShellApi() === null) return;
  registerIdentitySurface(pi);
}
