// The SKILLS group as its own extension: the two skill read rules and the skill-trigger reminders,
// with the per-session state machine they live in and every helper only they use.
//
// Pi loads each entry as an INDEPENDENT module instance, in `readdirSync` order, so no two entries
// share in-memory module state and none may rely on having loaded first.
//
// It registers no `pi.on` of its own, and that is the contract. WHERE each observation sits is fixed:
// the skill-read guard after the two worktree guards, and the `input` observation after every input
// guard this package registers. A second entry cannot promise a position in Pi's discovery order, so
// the core keeps ONE observation per event and runs the pieces registered here in priority order
// (`lib/extension-support/process-slot.ts`); the first answer wins, exactly like a row of Pi handlers.
//
// The one thing this entry cannot own is the session the reminders live in: the teardown that ends it
// is the core's single `session_shutdown` handler, so the machine of the current session sits in
// `lib/extension-support/skill-trigger-session.ts`, behind a process slot both sides read. `Skills+`
// gates the whole group, read ONCE at registration from the shell API's store: a change made on the
// `Tools` page lands on the next load, and a store that cannot be read keeps the group out.
import { oddChildSession } from "../lib/extension-support/context.ts";
import { libRequire } from "../lib/extension-support/lib-seam.ts";
import { registerPiece } from "../lib/extension-support/process-slot.ts";
import { issuesSidebarShellApi } from "../lib/extension-support/shell-api.ts";
import { skillTriggerSessionSlot } from "../lib/extension-support/skill-trigger-session.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes
// it at module load (first publish wins; every later copy hands back the same object). Pi's discovery
// is a directory listing, not a sorted walk, so this entry may be the first one loaded and the core's
// own import has not run yet: without this the gate would answer "absent", `Skills+` would read as Off
// and the group would silently not register. It publishes the object and does nothing else — the shell
// surfaces are still armed by the core's own factory.
import "../lib/shell-api/api.ts";

// What this group reads of the host events, narrowed to the fields its rules judge: a tool call's
// name and input, the prompt being assembled with the skills the host loaded, and one user input.
interface SkillToolEvent {
	toolName?: string;
	input?: Record<string, unknown>;
	isError?: unknown;
}

interface SkillPromptEvent {
	systemPromptOptions?: { skills?: unknown };
	messageType?: unknown;
	prompt?: unknown;
}

interface SkillInputEvent {
	text?: unknown;
}

// The context a tool event runs in: the checkout a call's path is resolved against.
interface SkillCallContext {
	cwd?: unknown;
}

// The one host member the reminders go out on.
interface SkillHost {
	sendMessage?: (message: unknown, options?: { deliverAs?: string }) => void;
}

// A skill's or an ODD's Markdown is read WHOLE. The host's `read` takes `offset`
// and `limit`, so a caller paging through a skill cuts it in half — and a half-read skill
// states an incomplete procedure. This observation DROPS those two fields from the call the
// host executes (`event.input` is the host's mutable seam; no re-validation follows), so the
// read delivers the file from its first line to its last. It blocks nothing, answers nothing
// and adds no tool: a call that is not a skill's Markdown is left byte-identical, and the
// decision itself is `lib/shared/artifact-read-full.ts`'s, which reads the file card's own identity.
function keepSkillReadWholeCall(event: SkillToolEvent) {
  try {
    if (!event || event.toolName !== "read") return undefined;
    libRequire("artifact-read-full.js").keepArtifactReadWhole("read", event.input);
    return undefined;
  } catch {
    // A read is never failed by a rule that only meant to complete it.
    return undefined;
  }
}

// The skill-read guard: the `tool_call` piece that REFUSES a `bash` call — a reader (`cat`,
// `sed -n`, `head`, …) pointed at a skill file, which the `read` tool is for. The decision is
// `lib/skills/skill-read-guard.ts`'s: text-only, over the command string, and only for the `bash`
// tool. Nothing is registered here either — no command, no tool, no option and no setting —
// and `ODD_WORKTREE_GUARD=0`, the worktree guard's own switch, turns this guard off the same
// way, read per call.
function guardSkillReadBashCall(event: SkillToolEvent) {
  try {
    if (process.env.ODD_WORKTREE_GUARD === "0") return undefined;
    if (!event || event.toolName !== "bash") return undefined;
    const guard = libRequire("skill-read-guard.js");
    if (!guard || typeof guard.decideSkillReadGuard !== "function") return undefined;
    const input = event.input || {};
    const decision = guard.decideSkillReadGuard(input.command);
    if (decision && decision.block === true && typeof decision.reason === "string") {
      return { block: true, reason: decision.reason };
    }
    return undefined;
  } catch {
    // The guard never throws into the host, and a command it cannot judge passes.
    return undefined;
  }
}

// The per-session state machine, ONE per session of the process. A `/reload`
// compiles this entry again, so the factory below clears the slot and the next load starts empty;
// `session_shutdown` — the core's one handler, which owns the teardown — clears it too, so a session
// switch (`/warp`, a resume, a fork) never carries one session's `notified` skills into the next,
// and a remembered read belongs to the session that made it.

/** The library module, read lazily so a module-off load never touches it. */
function skillTriggers() {
  return libRequire("skill-triggers.js");
}

/** The state machine of this session, built on first use. */
function skillTriggerSessionOf() {
  const slot = skillTriggerSessionSlot();
  if (slot.session === null) slot.session = skillTriggers().createTriggerSession();
  return slot.session;
}

// The skill list is the host's own
// `event.systemPromptOptions.skills` — what Pi actually loaded — and never a registry file. Each
// skill's own `hooks/triggers.json` is parsed as DATA; a missing, unreadable or invalid manifest is
// silent, and a `disable-model-invocation` skill contributes nothing.
// The run's `prompt` triggers are matched HERE, right after that list is
// read, because this is the only place the FIRST prompt of a session can be judged — `input` runs
// before a turn exists, so nothing is pending yet when it fires. The reminder rides out as the
// handler's own `message`, the host's seam for text that belongs to the run that is starting;
// returning nothing leaves the run exactly as the host proposed it.
function noteSkillTriggerSkills(event: SkillPromptEvent) {
  try {
    // The reminder half is the PRIMARY session's, so a delegated child returns before the
    // skill list is even read.
    if (oddChildSession()) return undefined;
    const options = event && typeof event === "object" ? event.systemPromptOptions : null;
    const skills = options && Array.isArray(options.skills) ? options.skills : [];
    const session = skillTriggerSessionOf();
    skillTriggers().setSkills(session, skills);
    if (!event || event.messageType !== "user" || typeof event.prompt !== "string") return undefined;
    const reminders = skillTriggers().notePrompt(session, event.prompt);
    if (reminders.length === 0) return undefined;
    return {
      message: {
        customType: "odd-worktree.skill-trigger",
        content: skillTriggers().reminderText(reminders),
        display: true,
      },
    };
  } catch {
    // An advisory reminder never breaks the run it rides on.
  }
  return undefined;
}

// A SUCCESSFUL `read` that resolves to a skill's `SKILL.md` is the read
// signal, because the skill-read guard above already refuses a `bash` reader of a skill file and
// names `read`.
function noteSkillTriggerRead(event: SkillToolEvent, ctx: SkillCallContext | undefined) {
  try {
    // A child has no pending skill to settle.
    if (oddChildSession()) return undefined;
    if (!event || event.toolName !== "read" || event.isError === true) return undefined;
    const input = event.input || {};
    if (typeof input.path !== "string") return undefined;
    const cwd = ctx && typeof ctx === "object" && typeof ctx.cwd === "string" ? ctx.cwd : undefined;
    skillTriggers().noteSkillRead(skillTriggerSessionOf(), input.path, cwd);
  } catch {
    // A read is never failed by a reminder rule.
  }
  return undefined;
}

// One tool call ABOUT TO run, matched against the `before` entries of the
// pending skills. A `tool_call` preflight is the only seam the host lets refuse a call, so the
// reminder rides out as the refusal itself and the model reads the skill before re-issuing. `bash`
// matches the whole command text and `read`/`write`/`edit` match the path the call names. One skill
// per call, so two skills that want the same moment refuse it in turn instead of burying the reason.
function noteSkillTriggerCall(event: SkillToolEvent, ctx: SkillCallContext | undefined) {
  try {
    // A delegated child is never refused for a skill; the orchestrator that launched it is
    // what tells it to read one, by naming the document, the task and the specs.
    if (oddChildSession()) return undefined;
    if (!event || typeof event !== "object" || typeof event.toolName !== "string") return undefined;
    const input = event.input && typeof event.input === "object" ? event.input : {};
    const cwd = ctx && typeof ctx === "object" && typeof ctx.cwd === "string" ? ctx.cwd : undefined;
    const session = skillTriggerSessionOf();
    const reminders = event.toolName === "bash"
      ? skillTriggers().noteBashCall(session, typeof input.command === "string" ? input.command : "")
      : skillTriggers().noteToolCall(session, event.toolName, typeof input.path === "string" ? input.path : "", cwd);
    if (reminders.length === 0) return undefined;
    return { block: true, reason: skillTriggers().reminderText(reminders) };
  } catch {
    // A refused call is never failed twice by a reminder rule.
  }
  return undefined;
}

// A finished tool call, matched against the `after` entries of the pending
// skills — the default moment. `bash` decides on the whole command text and on nothing else: a
// command that FAILED still matched a trigger, because it ran and a `gh pr create` refused by auth
// is exactly when the skill is worth reading. `read`/`write`/`edit` decide on the path. The
// SKILL.md read signal above rides the same event and is not this rule.
function noteSkillTriggerResult(event: SkillToolEvent, ctx: SkillCallContext | undefined, pi: SkillHost | null) {
  try {
    // No reminder rides a result of a delegated child.
    if (oddChildSession()) return undefined;
    if (!event || typeof event !== "object" || typeof event.toolName !== "string") return undefined;
    const input = event.input && typeof event.input === "object" ? event.input : {};
    const cwd = ctx && typeof ctx === "object" && typeof ctx.cwd === "string" ? ctx.cwd : undefined;
    const session = skillTriggerSessionOf();
    const reminders = event.toolName === "bash"
      ? skillTriggers().noteBashCommand(session, typeof input.command === "string" ? input.command : "")
      : skillTriggers().noteToolResult(session, event.toolName, typeof input.path === "string" ? input.path : "", cwd);
    sendSkillTriggerReminders(pi, reminders);
  } catch {
    // A tool result is never failed by a reminder rule.
  }
  return undefined;
}

// One user input, and its only decision is an invocation — an input starting
// with `/skill:<name>` counts as a read. Prompt triggers are judged in `before_agent_start` instead:
// this event fires before a turn exists, so a steered reminder from here can land after the model's
// first step, while the run's own message always arrives before it. The host awaits this handler and
// treats a return value as a decision, so it answers `undefined` and nothing else.
function noteSkillTriggerInput(event: SkillInputEvent) {
  try {
    // An invocation settles nothing in a child, which holds no pending skill.
    if (oddChildSession()) return undefined;
    const text = event && typeof event === "object" && typeof event.text === "string" ? event.text : "";
    skillTriggers().noteUserInput(skillTriggerSessionOf(), text);
  } catch {
    // An input is never stopped by a reminder rule.
  }
  return undefined;
}

// The reminder is USER-FACING text, never a tool — ONE `pi.sendMessage` for
// every skill the same moment matched, because together they are one instruction to read, with a
// `customType`, `display: true` and `deliverAs: "steer"`. A host without the seam, or one that
// throws, costs the notice and never the tool call or the input.
function sendSkillTriggerReminders(pi: SkillHost | null | undefined, reminders: unknown) {
  if (Array.isArray(reminders) === false || reminders.length === 0) return;
  if (!pi || typeof pi !== "object" || typeof pi.sendMessage !== "function") return;
  try {
    pi.sendMessage({
      customType: "odd-worktree.skill-trigger",
      content: skillTriggers().reminderText(reminders),
      display: true,
    }, { deliverAs: "steer" });
  } catch {
    // The reminder is advisory; a host that cannot show it still runs the call.
  }
}

// The group's registration, and the only thing this entry does to the host: the pieces. The priorities
// are fixed, so each channel runs in this order whatever order Pi loaded the two entries in — the
// skill-read guard, then the whole-read rewrite, then the trigger refusal, and the read signal before
// the result half that reads what it settled. The ids are stable, so a `/reload` replaces its own
// pieces instead of doubling them.
function registerSkillPieces(pi: SkillHost) {
  registerPiece("odd-worktree/skills/tool_call", {
    id: "skill-read-guard",
    priority: 10,
    run: (event: SkillToolEvent) => guardSkillReadBashCall(event),
  });
  registerPiece("odd-worktree/skills/tool_call", {
    id: "skill-read-whole",
    priority: 20,
    run: (event: SkillToolEvent) => keepSkillReadWholeCall(event),
  });
  registerPiece("odd-worktree/skills/tool_call", {
    id: "skill-trigger-call",
    priority: 30,
    run: (event: SkillToolEvent, ctx: SkillCallContext | undefined) => noteSkillTriggerCall(event, ctx),
  });
  registerPiece("odd-worktree/skills/before_agent_start", {
    id: "skill-trigger-skills",
    priority: 10,
    run: (event: SkillPromptEvent) => noteSkillTriggerSkills(event),
  });
  registerPiece("odd-worktree/skills/tool_result", {
    id: "skill-trigger-read",
    priority: 10,
    run: (event: SkillToolEvent, ctx: SkillCallContext | undefined) => noteSkillTriggerRead(event, ctx),
  });
  registerPiece("odd-worktree/skills/tool_result", {
    id: "skill-trigger-result",
    priority: 20,
    run: (event: SkillToolEvent, ctx: SkillCallContext | undefined) => noteSkillTriggerResult(event, ctx, pi),
  });
  registerPiece("odd-worktree/skills/input", {
    id: "skill-trigger-input",
    priority: 10,
    run: (event: SkillInputEvent) => noteSkillTriggerInput(event),
  });
}

export default function (pi: SkillHost) {
  // Nothing of this package registers without a compatible published object; a slot another plugin
  // filled with an incompatible object first ("first wins") is not one this package may load on, so
  // nothing registers and the shell API records the notice.
  if (issuesSidebarShellApi() === null) return;
  // `Skills+`: OFF until a stored `true`, read ONCE and here — a change made on the `Tools` page lands
  // on the next load. A store that cannot be read keeps the group out.
  let modules;
  try {
    modules = libRequire("modules.js").readModules(issuesSidebarShellApi());
  } catch {
    modules = { skills: false };
  }
  if (!modules.skills) return;
  // A `/reload` compiles this entry again and the machine of a previous load belongs to the process,
  // not to this module: clearing it is what makes the next load start empty.
  skillTriggerSessionSlot().session = null;
  registerSkillPieces(pi);
}
