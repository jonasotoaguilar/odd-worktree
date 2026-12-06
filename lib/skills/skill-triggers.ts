'use strict';
// S1-S11 (skill-triggers): a skill declares, next to its `SKILL.md`, the tool calls that should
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
// The manifest is keyed by TOOL (S3/S11). `bash` entries match the whole command text; `read`,
// `write` and `edit` entries match the PATH the call names, as a glob — `**/auth/**` for a folder,
// `login.*` for a file name wherever it lives, and `docs/*.md` for that folder in THIS checkout or in
// any other, because the glob is matched against the path's own segments, so which checkout the file
// lives in does not decide — the session relative form is tried beside them, for the patterns that
// name it. `prompt` entries match a PHRASE of the user's
// prompt, whole words only. Every tool entry declares WHEN it acts: `before` runs on the call's
// preflight and refuses it once, so the
// skill is read BEFORE the command or the write; `after` runs on its result and sends a message.
// `after` is the default because most triggers describe what just happened; a skill that needs both
// declares two entries, one per moment.
//
// Nothing here is a regular expression a skill author supplies, and neither are the command
// fragments: a `bash` fragment is a literal substring of the command, and a `prompt` fragment is a
// literal PHRASE — both compared case-insensitively, without accents and with whitespace runs
// collapsed, and a phrase's edges must fall on a word boundary,
// so `pr` is not read inside `chained-pr`. Both are because an author-supplied pattern runs
// synchronously inside an awaited handler where one catastrophic backtrack stalls the run and no
// length cap bounds the time. A path entry is a glob the author
// writes as data and this module walks (S11), never a pattern handed to a regex engine — the same
// reason, one layer down.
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
// `readManifest` seam (which defaults to a bounded descriptor read), no clock, no shared state, and
// no function throws — a throwing `tool_call`, `tool_result` or `input` handler would break the
// thing it rides on.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** The manifest's own location below a skill's `baseDir` (S1). */
const MANIFEST_DIR = 'hooks';
const MANIFEST_NAME = 'triggers.json';

/** The keys this version understands (S3, S11); any other key rejects the manifest. */
const BASH_KIND = 'bash';
const READ_KIND = 'read';
const WRITE_KIND = 'write';
const EDIT_KIND = 'edit';
const PROMPT_KIND = 'prompt';
/** The keys whose entries match a PATH rather than command or prompt text. */
const PATH_KINDS = Object.freeze([READ_KIND, WRITE_KIND, EDIT_KIND]);
const KINDS = Object.freeze([BASH_KIND, ...PATH_KINDS, PROMPT_KIND]);

/** The two moments a tool entry can act at (S10): the preflight or the result. */
const WHEN_BEFORE = 'before';
const WHEN_AFTER = 'after';
const WHENS = Object.freeze([WHEN_BEFORE, WHEN_AFTER]);

/** How Pi spells an invocation of a skill: the input that starts with this is a read (S6). */
const INVOCATION_PREFIX = '/skill:';

/**
 * S8: the largest manifest read. A manifest is a handful of entries; anything past this is not one,
 * and reading it synchronously inside an awaited handler is work nobody asked for.
 */
const MAX_MANIFEST_BYTES = 16 * 1024;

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
 * S6: the host expands a leading `~` before a tool sees a path, so the same expansion here keeps a
 * path comparison honest. Nothing else is expanded or read.
 */
function expandHome(value) {
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

/**
 * S11: whether one path glob fits one text. `**` spans any depth, `*` and `?` stay inside one
 * segment, and everything else is literal. This is a memoized walk over (pattern, text) pairs and NOT
 * a compiled regular expression: translating `**` to `.*` would hand an author-supplied document a
 * backtracking engine inside an awaited handler, the exact defect the `prompt` kind had, and a pattern
 * such as `**a**a**a**a` costs O(pattern * text) here and cannot blow up.
 */
function globMatches(pattern, text) {
  const memo = new Map();
  const walk = (p, t) => {
    const key = `${p}:${t}`;
    const known = memo.get(key);
    if (known !== undefined) return known;
    let answer;
    if (p === pattern.length) {
      answer = t === text.length;
    } else if (pattern.startsWith('**', p)) {
      answer = walk(p + 2, t) || (t < text.length && walk(p, t + 1));
    } else if (pattern[p] === '*') {
      answer = walk(p + 1, t) || (t < text.length && text[t] !== '/' && walk(p, t + 1));
    } else if (pattern[p] === '?') {
      answer = t < text.length && text[t] !== '/' && walk(p + 1, t + 1);
    } else {
      answer = t < text.length && pattern[p] === text[t] && walk(p + 1, t + 1);
    }
    memo.set(key, answer);
    return answer;
  };
  return walk(0, 0);
}

/**
 * S11: whether a glob fits the path a call names. The entry is matched against the ABSOLUTE path and
 * against EVERY SUFFIX of it that starts at a path-segment boundary, so `docs/*.md` means that folder
 * in this checkout or in any other one — a worktree, a sibling repository — and `login.*` means a file
 * called `login.<ext>` anywhere, since the file NAME is the last of those suffixes. A suffix is never a
 * substring (`docs/*.md` does not match `mydocs/a.md`) and it starts at a boundary, so the pattern
 * decides the depth at which it applies, so a pattern without `**` is not confined to a checkout's
 * root. The one cwd-dependent form is kept BESIDE them: the path relative to the session, which is the
 * only form a pattern naming a LITERAL `..` segment can ever fit.
 * Nothing beyond `~` and the cwd is resolved, and nothing is read.
 */
function pathMatches(patterns, rawPath, cwd) {
  if (nonEmptyString(rawPath) === false) return false;
  const base = nonEmptyString(cwd) ? path.resolve(cwd) : process.cwd();
  const absolute = path.resolve(base, expandHome(rawPath));
  const relative = path.relative(base, absolute);
  const texts = [absolute, relative];
  for (let at = absolute.indexOf('/'); at >= 0; at = absolute.indexOf('/', at + 1)) {
    texts.push(absolute.slice(at + 1));
  }
  return patterns.some((pattern) => texts.some((text) => globMatches(pattern, text)));
}

/**
 * One tool kind's value: a list of entries. A bare string is shorthand for an `after` rule, and an
 * object is `{ match: [...], when?: "before" | "after" }`. `null` means the value is invalid, which
 * rejects the manifest that carries it.
 */
function ruleList(value) {
  if (Array.isArray(value) === false) return null;
  const rules = [];
  for (const item of value) {
    if (typeof item === 'string') {
      if (nonEmptyString(item) === false) return null;
      rules.push({ when: WHEN_AFTER, match: [item] });
      continue;
    }
    if (isPlainObject(item) === false) return null;
    for (const key of Object.keys(item)) {
      if (key !== 'match' && key !== 'when') return null;
    }
    if (Array.isArray(item.match) === false) return null;
    for (const fragment of item.match) {
      if (nonEmptyString(fragment) === false) return null;
    }
    const when = item.when === undefined ? WHEN_AFTER : item.when;
    if (WHENS.includes(when) === false) return null;
    rules.push({ when, match: [...item.match] });
  }
  return rules;
}

/** `prompt` is a plain list of literals: it has no before/after, only a run start (S3). */
function fragmentList(value) {
  if (Array.isArray(value) === false) return null;
  for (const item of value) {
    if (nonEmptyString(item) === false) return null;
  }
  return [...value];
}

/**
 * S2/S8: the manifest as one list per kind, or `null` for a file that must contribute nothing.
 * Unknown keys reject the WHOLE document, inside an entry too; a kind the file leaves out is empty.
 */
function parseTriggersManifest(text) {
  try {
    if (typeof text !== 'string') return null;
    const document = JSON.parse(text);
    if (isPlainObject(document) === false) return null;
    const manifest = { bash: [], read: [], write: [], edit: [], prompt: [] };
    for (const key of Object.keys(document)) {
      if (KINDS.includes(key) === false) return null;
      const list = key === PROMPT_KIND ? fragmentList(document[key]) : ruleList(document[key]);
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

/** What a skill with no usable manifest contributes: five empty lists, and no work at all. */
function emptyManifest() {
  return { bash: [], read: [], write: [], edit: [], prompt: [] };
}

/**
 * The trigger index (S1/S3/S8/S9/S11): one entry per eligible skill, in the order Pi handed them
 * in, frozen, with every entry compiled once — a `bash` fragment lowercased, a path glob as a
 * regular expression, a prompt fragment lowercased. A skill whose manifest is missing, unreadable
 * or invalid still gets an entry, but with no triggers, so it is silent and costs nothing. A skill
 * with no name or no paths is skipped, and a `disable-model-invocation` skill never enters.
 *
 * `readManifest` is the seam every suite injects; it defaults to the bounded descriptor read.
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
      const read = manifest === null ? emptyManifest() : manifest;
      const rulesOf = (kind) => Object.freeze(read[kind].map((rule) => Object.freeze({
        when: rule.when,
        // A path entry stays the pattern its author wrote; the matcher walks it (S11).
        fragments: Object.freeze(rule.match.map((fragment) =>
          (PATH_KINDS.includes(kind) ? fragment : fold(fragment)))),
      })));
      index.push(Object.freeze({
        name,
        // S4: the reminder names this exact path, as Pi loaded it.
        path: filePath,
        // S6: the comparison path, resolved against the skill's own directory so a relative
        // `filePath` needs no process state and an absolute one is taken as written.
        absPath: path.resolve(baseDir, filePath),
        bash: rulesOf(BASH_KIND),
        read: rulesOf(READ_KIND),
        write: rulesOf(WRITE_KIND),
        edit: rulesOf(EDIT_KIND),
        prompt: Object.freeze(read.prompt.map((fragment) => fold(fragment))),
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
 * S4/S5: the text Pi delivers, composed for the WHOLE moment: one sentence naming every skill that
 * matched together, each with the exact `SKILL.md` path the session still has to read. Two skills
 * matched by one command are one instruction, not two messages. The sentence states no condition,
 * because it only fires for a skill this session never read.
 */
function reminderText(reminders) {
  const list = (Array.isArray(reminders) ? reminders : []).filter((reminder) =>
    isPlainObject(reminder) && nonEmptyString(reminder.name) && nonEmptyString(reminder.path));
  if (list.length === 0) return '';
  const names = list.map((reminder) => `\`${reminder.name}\``).join(', ');
  const paths = list.map((reminder) => `\`${reminder.path}\``).join(', ');
  return `Read and follow the ${list.length === 1 ? 'skill' : 'skills'} ${names}: ${paths}`;
}

/**
 * S4: the record of one reminder — the skill's name and its path, which is all the sentence needs.
 * A reminder settles the skill (S5) and prunes it from the index, so no later match reaches it.
 */
function remind(session, entry) {
  session.pending.delete(entry.name);
  session.settled.add(entry.name);
  return { name: entry.name, path: entry.path };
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
      const triggerless = entry.bash.length === 0 && entry.prompt.length === 0
        && PATH_KINDS.every((kind) => entry[kind].length === 0);
      if (triggerless) continue;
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
 * S3/S5/S6: one user input, and the ONLY thing it decides is an invocation. An input that starts
 * with `/skill:<name>` is a read of that skill, so it is settled before anything is matched (a
 * not-yet-known name too, which the next skill list then skips). The prompt entries are NOT matched
 * here: this event fires before a turn exists, so its only possible delivery is a steered message
 * that can land after the model's first step. `before_agent_start` judges every prompt, first or
 * later, and delivers through the message of the run it starts.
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
 * S3: the form every `bash` and `prompt` fragment is compared in, and the form the command or the
 * prompt is compared in: lowercase, without accents, and with every run of whitespace collapsed to
 * one space. `armá la cadena` and `arma    la cadena` are the same request, and nobody should have
 * to know whether the person typed the accent or a second space. A path kind is never folded: a path
 * is matched as the file system spells it.
 */
function fold(value) {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * S3: the characters that make a WORD, and so keep a `prompt` fragment from matching inside one. A
 * hyphen belongs to the word on purpose: `chained-pr` names a skill rather than saying "pr".
 */
const WORD_CHAR = /[\p{L}\p{N}_-]/u;

/**
 * S3: whether a `prompt` fragment is one PHRASE of the text. The fragment is literal, but both of
 * its edges must fall on a boundary: `pr` matches "abrí el pr" and "¿pr?" and never "chained-pr",
 * whose hyphen glues it to the word before it. A phrase an author writes with hyphens or spaces
 * matches exactly as written.
 */
function phraseMatches(text, fragment) {
  if (fragment.length === 0) return false;
  let at = text.indexOf(fragment);
  while (at >= 0) {
    const before = at === 0 ? '' : text[at - 1];
    const after = text.slice(at + fragment.length, at + fragment.length + 1);
    if (WORD_CHAR.test(before) === false && WORD_CHAR.test(after) === false) return true;
    at = text.indexOf(fragment, at + 1);
  }
  return false;
}

/**
 * S3/S5: every pending skill whose `prompt` entries match one text, each settling as it matches.
 * The `prompt` kind has no moment: it is judged at the run start, never before or after a tool.
 */
function matchPrompts(session, text) {
  const reminders = [];
  // S5: once nothing is pending, nothing is matched at all.
  if (hasPending(session) === false) return reminders;
  if (typeof text !== 'string' || text.length === 0) return reminders;
  const subject = fold(text);
  for (const entry of [...session.pending.values()]) {
    if (entry.prompt.some((fragment) => phraseMatches(subject, fragment))) reminders.push(remind(session, entry));
  }
  return reminders;
}

/**
 * S3/S5: the `prompt` entries of the run that is about to start. The run's own `before_agent_start`
 * calls this AFTER its skill list is read, which is the only place the FIRST prompt of a session
 * can be judged: `input` runs before a turn exists, so on that first prompt nothing is pending yet.
 */
function notePrompt(session, text) {
  try {
    if (isPlainObject(session) === false || session.pending instanceof Map === false) return [];
    return matchPrompts(session, text);
  } catch {
    return [];
  }
}

/**
 * S3/S5/S10: every pending skill whose `bash` entries match one command at one moment. The whole
 * command text decides, case- and accent-insensitively, and a command that FAILED still matched: it
 * ran. A `before` match returns at most ONE skill, because the caller refuses the call once and two
 * skills naming the same command refuse it in turn instead of burying the reason.
 */
function matchCommands(session, when, command) {
  const reminders = [];
  try {
    if (hasPending(session) === false) return reminders;
    if (typeof command !== 'string' || command.length === 0) return reminders;
    const text = fold(command);
    for (const entry of [...session.pending.values()]) {
      if (entry.bash.some((rule) => rule.when === when && rule.fragments.some((fragment) => text.includes(fragment)))) {
        reminders.push(remind(session, entry));
        if (when === WHEN_BEFORE) return reminders;
      }
    }
  } catch {
    // S8: a command the matcher cannot judge reminds nobody and never breaks the call.
  }
  return reminders;
}

/**
 * S11: every pending skill whose entry for `tool` matches the path a call names, at one moment.
 * Same shape as `matchCommands`: a `before` match is one skill, because it becomes one refusal.
 */
function matchPaths(session, tool, when, rawPath, cwd) {
  const reminders = [];
  try {
    if (hasPending(session) === false) return reminders;
    if (PATH_KINDS.includes(tool) === false) return reminders;
    for (const entry of [...session.pending.values()]) {
      if (entry[tool].some((rule) => rule.when === when && pathMatches(rule.fragments, rawPath, cwd))) {
        reminders.push(remind(session, entry));
        if (when === WHEN_BEFORE) return reminders;
      }
    }
  } catch {
    // S8: a path the matcher cannot judge reminds nobody and never breaks the call.
  }
  return reminders;
}

/** S10: a `bash` command ABOUT to run; the caller refuses the call with the reminder as the reason. */
function noteBashCall(session, command) {
  return matchCommands(session, WHEN_BEFORE, command);
}

/** S3/S5: a `bash` command that already ran; the caller sends the reminder as a steered message. */
function noteBashCommand(session, command) {
  return matchCommands(session, WHEN_AFTER, command);
}

/** S10/S11: a `read`/`write`/`edit` call ABOUT to run; the caller refuses it once. */
function noteToolCall(session, tool, inputPath, cwd) {
  return matchPaths(session, tool, WHEN_BEFORE, inputPath, cwd);
}

/** S11: a `read`/`write`/`edit` call that already ran; the caller sends the reminder. */
function noteToolResult(session, tool, inputPath, cwd) {
  return matchPaths(session, tool, WHEN_AFTER, inputPath, cwd);
}

module.exports = {
  BASH_KIND,
  EDIT_KIND,
  INVOCATION_PREFIX,
  KINDS,
  MANIFEST_DIR,
  MANIFEST_NAME,
  PATH_KINDS,
  PROMPT_KIND,
  READ_KIND,
  WHEN_AFTER,
  WHEN_BEFORE,
  WRITE_KIND,
  buildTriggerIndex,
  globMatches,
  createTriggerSession,
  hasPending,
  invokedSkillName,
  manifestFileIn,
  noteBashCall,
  noteBashCommand,
  notePrompt,
  noteSkillRead,
  noteToolCall,
  noteToolResult,
  noteUserInput,
  parseTriggersManifest,
  readManifestDefault,
  reminderText,
  setSkills,
};
