'use strict';
// S1-S9 (skill-triggers): a skill declares, next to its `SKILL.md`, the tool calls that should
// remind the model to read it, and this module turns that declaration into ONE reminder per
// session, only while the skill is still unread.
//
// The manifest is DATA (`<baseDir>/hooks/triggers.json`, S1/S2). It is parsed and validated here,
// and nothing under a skill directory is ever executed: a skill can arrive from an npm or git
// package, another repository or a project, so running discovered code at session start would run
// third-party code with the session's privileges on every start. A missing, unreadable,
// unparseable or invalid file is SILENT and contributes NO trigger at all (S8): the reminder is
// advisory, so a bad manifest costs the reminder and nothing else, never a tool call.
//
// The manifest is keyed by tool (S3). `bash` is a list of literal command fragments, matched
// case-insensitively against the whole `bash` command text; `prompt` is a list of literal
// fragments matched the same way against the user's prompt. Both are DATA, and that is also why
// NEITHER is a regular expression: a `prompt` pattern runs synchronously inside an awaited
// `before_agent_start` handler, where one catastrophic backtrack (`^(a+)+$`) stalls the run, and no
// length cap bounds the time. A typo that half-loads would advise from a document its author never
// wrote, so an unknown key anywhere in the file rejects the WHOLE manifest.
//
// A skill ends in exactly one of three states per session (S5): `pending` (still worth reminding),
// `read` (the session read the `SKILL.md` or invoked `/skill:<name>`, S6) or `notified` (the
// reminder was already sent). Only `pending` is ever matched, the skill is REMOVED from the index
// on either transition so the matchers never visit it again, and a session with nothing pending
// returns before matching anything. Both signals are exact, which invariant 22 makes safe: a
// `bash` reader pointed at a skill file is refused and redirected to the `read` tool.
//
// Skills whose frontmatter sets `disable-model-invocation: true` contribute no reminder (S9):
// Pi already told the model not to select them on its own.
//
// Everything here is pure over its arguments: no host import, no file read outside the injected
// `readFile` seam (which defaults to `fs`), no clock, no shared state, and no function throws — a
// throwing `tool_result` or `input` handler would break the result it rides on.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** The manifest's own location below a skill's `baseDir` (S1). */
const MANIFEST_DIR = 'hooks';
const MANIFEST_NAME = 'triggers.json';

/** The three kinds this version understands (S3, S10); any other key rejects the manifest. */
const BASH_KIND = 'bash';
const PROMPT_KIND = 'prompt';
const BEFORE_KIND = 'before';
const KINDS = Object.freeze([BASH_KIND, PROMPT_KIND, BEFORE_KIND]);

/** How Pi spells an invocation of a skill: the input that starts with this is a read (S6). */
const INVOCATION_PREFIX = '/skill:';

/**
 * S8: a manifest's text, or `null` when the path is not a small REGULAR file. Everything is decided
 * on ONE open descriptor: `open` accepts a non-blocking open so a FIFO cannot wait for a writer,
 * `fstat` answers for the inode actually opened — a pathname stat/read pair lets the file be
 * replaced or grown in between — and the read stops one byte past the cap, so a file that grows
 * while it is read is refused rather than loaded.
 */
function readManifestDefault(file) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0);
  let fd;
  try {
    fd = fs.openSync(file, flags);
    const stats = fs.fstatSync(fd);
    if (stats.isFile() !== true) return null;
    const buffer = Buffer.allocUnsafe(MAX_MANIFEST_BYTES + 1);
    let total = 0;
    while (total < buffer.length) {
      const read = fs.readSync(fd, buffer, total, buffer.length - total, total);
      if (read === 0) break;
      total += read;
    }
    if (total > MAX_MANIFEST_BYTES) return null;
    return buffer.toString('utf8', 0, total);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* nothing left to close */ }
    }
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && Array.isArray(value) === false;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

/**
 * S6: the host expands a leading `~` before a tool sees a path, so the same expansion here keeps
 * the comparison against the skill's real `SKILL.md` honest. Nothing else is expanded or read.
 */
function expandHome(value) {
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

/**
 * S8: the largest manifest read. A manifest is a handful of command fragments; anything past this is
 * not one, and reading it synchronously inside an awaited handler is work nobody asked for.
 */
const MAX_MANIFEST_BYTES = 16 * 1024;

/**
 * One kind's value: a list of non-empty strings. `null` means the value is invalid, which rejects
 * the manifest that carries it.
 */
function triggerList(value) {
  if (Array.isArray(value) === false) return null;
  for (const item of value) {
    if (nonEmptyString(item) === false) return null;
  }
  return [...value];
}

/**
 * S2/S8: the manifest as `{ bash, prompt }`, or `null` for a file that must contribute nothing.
 * Unknown keys reject the WHOLE document; a kind the file leaves out is an empty list.
 */
function parseTriggersManifest(text) {
  try {
    if (typeof text !== 'string') return null;
    const document = JSON.parse(text);
    if (isPlainObject(document) === false) return null;
    const manifest = { bash: [], prompt: [], before: [] };
    for (const key of Object.keys(document)) {
      if (KINDS.includes(key) === false) return null;
      const list = triggerList(document[key]);
      if (list === null) return null;
      manifest[key] = list;
    }
    return manifest;
  } catch {
    return null;
  }
}

/** The one file a skill may declare its triggers in, below the `baseDir` Pi loaded it from. */
function manifestFileIn(baseDir) {
  return path.join(baseDir, MANIFEST_DIR, MANIFEST_NAME);
}

/**
 * The trigger index (S1/S3/S8/S9): one entry per eligible skill, in the order Pi handed them in,
 * frozen, with the manifest already parsed. A skill whose manifest is missing, unreadable or
 * invalid still gets an entry, but with no triggers, so it is silent and costs nothing. A skill
 * with no name or no paths is skipped, and a `disable-model-invocation` skill never enters.
 *
 * `readFile` is the seam every suite injects; it defaults to `fs` so the host passes nothing.
 */
function buildTriggerIndex(skills, options) {
  const settings = isPlainObject(options) ? options : {};
  const readManifest = typeof settings.readManifest === 'function' ? settings.readManifest : readManifestDefault;
  const index = [];
  for (const skill of Array.isArray(skills) ? skills : []) {
    try {
      if (isPlainObject(skill) === false) continue;
      const { name, filePath, baseDir } = skill;
      if (nonEmptyString(name) === false) continue;
      if (nonEmptyString(filePath) === false) continue;
      if (nonEmptyString(baseDir) === false) continue;
      if (skill.disableModelInvocation === true) continue;
      // S8: one call, one decision. The reader owns the regular-file and size rules, so no
      // pathname is ever checked and then read separately.
      const text = readManifest(manifestFileIn(baseDir));
      const manifest = typeof text === 'string' ? parseTriggersManifest(text) : null;
      const read = manifest === null ? { bash: [], prompt: [], before: [] } : manifest;
      index.push(Object.freeze({
        name,
        // S4: the reminder names this exact path, as Pi loaded it.
        path: filePath,
        // S6: the comparison path, resolved against the skill's own directory so a relative
        // `filePath` needs no process state and an absolute one is taken as written.
        absPath: path.resolve(baseDir, filePath),
        bash: Object.freeze(read.bash),
        prompt: Object.freeze(read.prompt),
        before: Object.freeze(read.before),
      }));
    } catch {
      // S8: an unreadable manifest contributes no trigger and never breaks its siblings.
    }
  }
  return index;
}

/**
 * The per-session state machine (S5). `pending` holds only skills that are still worth matching;
 * `settled` remembers the names that are `read` or `notified` — including a `/skill:<name>` the
 * user typed BEFORE the skill list was known — and `known` remembers every skill the index already
 * judged, so a session reads each manifest at most once.
 */
function createTriggerSession() {
  return { pending: new Map(), settled: new Set(), known: new Set() };
}

/** S5: whether any skill is still `pending`; nothing else is ever matched. */
function hasPending(session) {
  try {
    return isPlainObject(session) && session.pending instanceof Map && session.pending.size > 0;
  } catch {
    return false;
  }
}

/**
 * S5/S6: the reminder Pi delivers, exactly as the spec words it — the skill's name and the exact
 * `SKILL.md` path the session still has to read.
 */
function reminderText(name, skillPath) {
  return `Leé la skill \`${name}\` si todavía no la leíste en esta sesión: \`${skillPath}\``;
}

/**
 * S4: the record of one reminder — the skill's name, its path and the text the extension sends.
 * A reminder settles the skill (S5) and prunes it from the index, so no later match reaches it.
 */
function remind(session, entry) {
  session.pending.delete(entry.name);
  session.settled.add(entry.name);
  return { name: entry.name, path: entry.path, text: reminderText(entry.name, entry.path) };
}

/**
 * The skill list of `before_agent_start` (`event.systemPromptOptions.skills`), read into the
 * session. Called on every run, but each skill is judged once: a name already settled (read or
 * notified) never returns to `pending`, and a triggerless skill is dropped from the machine, so
 * nothing is left for the matchers to visit.
 */
function setSkills(session, skills, options) {
  const added = [];
  try {
    if (isPlainObject(session) === false || session.pending instanceof Map === false) return added;
    // S5/S8: the filter comes FIRST, so a skill this session already judged never reaches the
    // index. That is what keeps each manifest read at most once per session, instead of once per
    // run: `buildTriggerIndex` reads `<baseDir>/hooks/triggers.json` synchronously.
    const fresh = (Array.isArray(skills) ? skills : []).filter((skill) =>
      isPlainObject(skill) && nonEmptyString(skill.name) && session.known.has(skill.name) === false);
    if (fresh.length === 0) return added;
    for (const entry of buildTriggerIndex(fresh, options)) {
      session.known.add(entry.name);
      if (session.settled.has(entry.name)) continue;
      // A manifest with no trigger can never remind anyone; it is not pending, and its file is
      // never read again this session (`known` above).
      if (entry.bash.length === 0 && entry.prompt.length === 0 && entry.before.length === 0) continue;
      session.pending.set(entry.name, entry);
      added.push(entry.name);
    }
    // S5: a skill whose manifest was MISSING or unreadable produced no entry at all, so it has to be
    // marked here as well — `known` is what keeps a broken manifest from being re-read on every run.
    for (const skill of fresh) session.known.add(skill.name);
  } catch {
    // S8: a list this module cannot read leaves the session exactly as it was.
  }
  return added;
}

/** The skill name an input invokes, or `null`: `input.startsWith("/skill:<name>")` (S6). */
function invokedSkillName(text) {
  if (typeof text !== 'string' || text.startsWith(INVOCATION_PREFIX) === false) return null;
  const rest = text.slice(INVOCATION_PREFIX.length);
  const end = rest.search(/\s/);
  const name = end < 0 ? rest : rest.slice(0, end);
  return name.length === 0 ? null : name;
}

/**
 * S6: a successful read that resolves to a skill's `SKILL.md` marks that skill `read`. A read of
 * any other path settles nothing, so the reminder stays available. `cwd` resolves a relative read
 * path the way the `read` tool received it, and a `~` the host expanded is expanded here too.
 */
function noteSkillRead(session, readPath, cwd) {
  const answer = { read: false, skills: [] };
  try {
    if (isPlainObject(session) === false || session.pending instanceof Map === false) return answer;
    if (nonEmptyString(readPath) === false) return answer;
    const resolved = path.resolve(nonEmptyString(cwd) ? cwd : '.', expandHome(readPath));
    for (const entry of [...session.pending.values()]) {
      if (entry.absPath !== resolved) continue;
      session.pending.delete(entry.name);
      session.settled.add(entry.name);
      answer.skills.push(entry.name);
      answer.read = true;
    }
  } catch {
    return { read: false, skills: [] };
  }
  return answer;
}

/**
 * S3/S5/S6: one user input, and the ONLY thing it decides is an invocation. An input that starts with
 * `/skill:<name>` is a read of that skill, so it is settled before anything is matched (a not-yet-known
 * name too, which the next skill list then skips). The prompt triggers are NOT matched here: this
 * event fires before a turn exists, so its only possible delivery is a steered message that can land
 * after the model's first step. `before_agent_start` judges every prompt, first or later, and delivers
 * through the message of the run it starts.
 */
function noteUserInput(session, text) {
  try {
    if (isPlainObject(session) === false || session.pending instanceof Map === false) return;
    const invoked = invokedSkillName(text);
    if (invoked !== null) {
      session.pending.delete(invoked);
      session.settled.add(invoked);
    }
  } catch {
    // S8: an input is never stopped by a reminder rule.
  }
}

/**
 * S3/S5: the `prompt` triggers of the run that is about to start, matched against the prompt that
 * started it. The run's own `before_agent_start` calls this AFTER its skill list is read, which is
 * the only place the FIRST prompt of a session can be judged: `input` runs before a turn exists,
 * so on that first prompt nothing is pending yet. A skill `input` already settled is no longer
 * pending, so the two paths never send the same reminder twice.
 */
function notePrompt(session, text) {
  try {
    if (isPlainObject(session) === false || session.pending instanceof Map === false) return [];
    return matchPrompts(session, text);
  } catch {
    return [];
  }
}

/** S3/S5: every pending skill whose `prompt` triggers match one text, each settling as it matches. */
function matchPrompts(session, text) {
  const reminders = [];
  // S5: once nothing is pending, nothing is matched at all.
  if (hasPending(session) === false) return reminders;
  if (typeof text !== 'string' || text.length === 0) return reminders;
  const subject = text.toLowerCase();
  for (const entry of [...session.pending.values()]) {
    if (entry.prompt.some((fragment) => subject.includes(fragment.toLowerCase()))) reminders.push(remind(session, entry));
  }
  return reminders;
}

/**
 * S3/S5/S10: one `bash` command about to run, matched against the `before` fragments of the pending
 * skills. This is the only trigger kind that can act BEFORE the command: a `tool_call` preflight can
 * refuse the call, so the reminder arrives as the refusal itself and the model reads the skill before
 * re-issuing it. One skill per call is settled — the caller refuses once — so two skills that want the
 * same command refuse it in turn instead of burying the reason in a wall of text.
 */
function noteBashCall(session, command) {
  try {
    if (hasPending(session) === false) return [];
    if (typeof command !== 'string' || command.length === 0) return [];
    const text = command.toLowerCase();
    for (const entry of [...session.pending.values()]) {
      if (entry.before.some((fragment) => text.includes(fragment.toLowerCase()))) return [remind(session, entry)];
    }
  } catch {
    // S8: a command the matcher cannot judge blocks nothing and never breaks the call.
  }
  return [];
}

/**
 * S3/S5: one `bash` command result. Every literal fragment is matched case-insensitively against
 * the WHOLE command text, and a command that names two pending skills reminds for both — each
 * skill still fires at most once per session.
 */
function noteBashCommand(session, command) {
  const reminders = [];
  try {
    if (hasPending(session) === false) return reminders;
    if (typeof command !== 'string' || command.length === 0) return reminders;
    const text = command.toLowerCase();
    for (const entry of [...session.pending.values()]) {
      if (entry.bash.some((fragment) => text.includes(fragment.toLowerCase()))) reminders.push(remind(session, entry));
    }
  } catch {
    // S8: a command the matcher cannot judge reminds nobody and never breaks the result.
  }
  return reminders;
}

module.exports = {
  BEFORE_KIND,
  BASH_KIND,
  INVOCATION_PREFIX,
  KINDS,
  MANIFEST_DIR,
  MANIFEST_NAME,
  PROMPT_KIND,
  buildTriggerIndex,
  createTriggerSession,
  hasPending,
  invokedSkillName,
  manifestFileIn,
  noteBashCall,
  noteBashCommand,
  noteSkillRead,
  noteUserInput,
  parseTriggersManifest,
  readManifestDefault,
  reminderText,
  notePrompt,
  setSkills,
};
