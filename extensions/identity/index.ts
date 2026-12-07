// @ts-nocheck
// extensions/identity/index.ts — the IDENTITY group as its own Pi extension.
//
// S4 (T10): `extensions/` holds several extensions grouped by what they do, and Pi loads each one as
// an INDEPENDENT extension (its own jiti load with `moduleCache: false`, its own factory call, in
// `readdirSync` order), so no two entries share in-memory module state and none may rely on having
// loaded first. This entry carries the user's own name: the `/identity` command, and the one line of
// the orchestrator prompt it rides.
//
// TRANSVERSAL on purpose, exactly as it was in the monolith: no module switch gates it, because the
// name is the person's and not one of the package's optional halves. The stored name itself is the
// switch of the prompt line, and the line is one of the four prompt blocks.
//
// The prompt line registers no `pi.on` of its own, and that is the contract. The four blocks are
// appended in ONE fixed order — the ODD worktrees rules, the CodeGraph section with the `bash` line,
// the comment rules, the user's name — inside the core's single `before_agent_start` handler, and a
// second entry cannot promise a position in Pi's discovery order. The core keeps the handler and, at
// the exact point this block sat, asks the channel `odd-worktree/prompt/identity` for its pieces
// (`lib/extension-support/process-slot.ts`); this entry only registers one.
//
// The one thing it cannot own is the repaint a stored name asks for: what a repaint means, and which
// session may ask for one, is the prompt card's lifecycle in the core extension, so it sits in
// `lib/extension-support/prompt-repaint.ts`, behind a process slot the core fills.
//
// Plain JavaScript under a `.ts` name (`// @ts-nocheck`), like every entry, because
// `tests/fixtures/load-extension.js` copies an entry to a scratch `.mjs` and imports it under plain
// node. Everything below the header is moved byte-for-byte from the monolith.
import { libRequire } from "../../lib/extension-support/lib-seam.ts";
import { registerPiece } from "../../lib/extension-support/process-slot.ts";
import { issuesSidebarShellApi } from "../../lib/extension-support/shell-api.ts";
import { askForPromptRepaint } from "../../lib/extension-support/prompt-repaint.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes
// it at module load (first publish wins; every later copy hands back the same object). Pi's discovery
// is a directory listing, not a sorted walk, so this entry may be the first one loaded and the
// monolith's own import has not run yet: without this the gate would answer "absent" and both the
// command and the prompt line would silently not register. It publishes the object and does nothing
// else — the shell surfaces are still armed by the monolith's own factory.
import "../../lib/shell-api/api.ts";

// identity-command (D4): the user's own name, one line, in its own try/catch beside the prompt blocks
// that stay in the core. TRANSVERSAL on purpose: no module switch gates it, and the stored name
// itself is the switch — a child session and a named-agent event get nothing, because the line is the
// orchestrator's.
let userIdentityModule;

function appendIdentityBlock(event) {
  try {
    // The module this load read at registration; a load that could not read it tries once more per
    // prompt, which is the lazy read the monolith's own block made.
    (userIdentityModule ||= libRequire("user-identity.js")).appendUserIdentitySection(event);
  } catch {
    // The prompt block is best effort.
  }
}

// ---------------------------------------------------------------------------
// `/identity` (identity-command S1/S2/S4): the user's own name.
//
// TRANSVERSAL, like `/files` and `/odd`: it is registered wherever the shell API is
// and takes no module switch, because the name is the person's, not one of the
// package's optional halves. The name lives in the shell API's own store
// (`lib/user-identity.js`, document `identity`), so it survives a restart, and
// the card learns about it by READING that document on every paint — which is
// why a change only has to ask for ONE repaint instead of invalidating
// anything: every prompt already on screen, old or new, heads with the name the
// next frame reads.
//
// `clear` is RESERVED: it is the one argument that is a verb. Anything else is a
// name, normalized by the lib module, and a value that does not normalize is
// refused with one sentence and writes nothing.
// ---------------------------------------------------------------------------

// The two state reports and the one refusal. A name that is stored is said as it
// was stored (normalized), and an unset one says what the card heads with.
function identityStateText(name) {
  return name === undefined || name === null
    ? 'identity: not set · messages head with "You"'
    : `identity: ${name}`;
}
const IDENTITY_REFUSAL = 'identity: a name needs 1-40 printable characters and no markdown heading';

function registerIdentityCommand(pi) {
  if (typeof pi?.registerCommand !== 'function') return;
  pi.registerCommand('identity', {
    description: "Store your name, which heads your prompts instead of \"You\" and rides one line of the orchestrator prompt; `clear` is reserved and unsets it",
    handler: (args, ctx) => {
      const notify = ctx && ctx.ui && typeof ctx.ui.notify === 'function' ? ctx.ui.notify : undefined;
      // The optional-call posture every command here uses, plus the one thing a
      // report can still cost: a UI that throws is never a failed write.
      const say = (text, level) => {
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
        // No argument: report the state. Nothing is written and nothing repaints.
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
// makes. The read is HERE, at registration, and not only when the piece runs: `libRequire` drops this
// load's lib subtree from the require cache on its FIRST call (one load, one fresh read), and a FIRST
// call made from the session's own first prompt would purge mid-session — handing the next reader a
// fresh module and forgetting every seam a caller had patched onto the old one. The piece id is
// stable, so a `/reload` replaces its own instead of doubling it; the channel runs one block, and its
// position relative to the other three is the core's, decided by where the core asks the channel.
function registerIdentitySurface(pi) {
  try {
    userIdentityModule = libRequire("user-identity.js");
  } catch {
    // A module that cannot load leaves the block out; it never breaks the prompt.
  }
  registerIdentityCommand(pi);
  registerPiece("odd-worktree/prompt/identity", {
    id: "identity-section",
    priority: 10,
    run: (event) => appendIdentityBlock(event),
  });
}

export default function (pi) {
  // Invariant 32 is unchanged by the move: no surface of this package registers without a compatible
  // published object, and `/identity` and its prompt line registered inside that same gate in the
  // monolith. The object is published at module load above; a slot another plugin filled with an
  // incompatible object first ("first wins") is not one this package may load on, so nothing
  // registers.
  if (issuesSidebarShellApi() === null) return;
  registerIdentitySurface(pi);
}
