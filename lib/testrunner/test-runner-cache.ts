'use strict';
// S2: where one project's runner record lives. It sits beside the hooks file this package already keeps in
// `<git-common-dir>/gentle-ai`, so every worktree of a clone reads the same record; outside git it falls back to the
// agent directory, keyed by the project path, so no checkout writes into another's home.
//
// Reads and writes are seams. A missing, unreadable or malformed record is `null` — never a throw — because a cache
// that cannot be read is the same as a cache that was never written: the caller detects again.

const nodeCrypto = require('node:crypto');
const nodePath = require('node:path');

/** The record's own version: a table that learns a runner writes a new one, so an older record is never reused. */
const RECORD_VERSION = 2;

const RECORD_DIR = 'gentle-ai';
const RECORD_FILE = 'test-runner.json';
const FALLBACK_DIR = 'test-runners';

/** What a record location is asked for: the project, the fallback directory, and the seam that reads git state. */
interface RecordFileInput {
  project?: string | undefined;
  agentDir?: string | undefined;
  runGit?: ((...args: any[]) => any) | undefined;
}

/** The absolute path of a project's runner record, and where it came from. */
async function runnerRecordFile(input: RecordFileInput = {}) {
  const project = typeof input.project === 'string' && input.project.length > 0 ? input.project : process.cwd();
  const runGit = typeof input.runGit === 'function' ? input.runGit : null;
  if (runGit !== null) {
    const answered = await runGit(['rev-parse', '--git-common-dir'], project, 5000);
    if (answered !== null && answered !== undefined && answered.ok === true) {
      const printed = String(answered.stdout).trim();
      if (printed.length > 0) {
        const common = nodePath.isAbsolute(printed) ? printed : nodePath.resolve(project, printed);
        return { file: nodePath.join(common, RECORD_DIR, RECORD_FILE), from: 'git-common-dir' };
      }
    }
  }
  const agentDir = typeof input.agentDir === 'string' && input.agentDir.length > 0 ? input.agentDir : null;
  if (agentDir === null) return { file: null, from: 'none' };
  const key = nodeCrypto.createHash('sha256').update(project).digest('hex').slice(0, 16);
  return { file: nodePath.join(agentDir, FALLBACK_DIR, `${key}.json`), from: 'agent-dir' };
}

/** What a record read is given: the path, and the seam that reads it. */
interface ReadRecordInput {
  file?: string | null | undefined;
  readFile?: ((file: string) => any) | undefined;
}

/** The record a path holds, or null when there is none this call can trust. */
async function readRunnerRecord(input: ReadRecordInput = {}) {
  const file = typeof input.file === 'string' && input.file.length > 0 ? input.file : null;
  if (file === null) return null;
  const readFile = typeof input.readFile === 'function' ? input.readFile : null;
  if (readFile === null) return null;
  let source;
  try {
    source = await readFile(file);
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(String(source));
    return parsed !== null && typeof parsed === 'object' && typeof parsed.runner === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

/** What a record write is given: the path, the record, and the seams that create its directory and write it. */
interface WriteRecordInput {
  file?: string | null | undefined;
  record?: Record<string, unknown> | null | undefined;
  writeFile?: ((...args: any[]) => any) | undefined;
  mkdir?: ((...args: any[]) => any) | undefined;
}

/** Stores the record, creating its directory first. A write that fails is `false`, never a throw. */
async function writeRunnerRecord(input: WriteRecordInput = {}) {
  const file = typeof input.file === 'string' && input.file.length > 0 ? input.file : null;
  if (file === null) return false;
  const record = input.record !== null && typeof input.record === 'object' ? input.record : null;
  if (record === null) return false;
  const writeFile = typeof input.writeFile === 'function' ? input.writeFile : null;
  const mkdir = typeof input.mkdir === 'function' ? input.mkdir : null;
  if (writeFile === null) return false;
  try {
    if (mkdir !== null) await mkdir(nodePath.dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** True when a record still describes the project: same record version, same fingerprint, same runner. */
function recordIsCurrent(record, detected) {
  if (record === null || detected === null || detected === undefined) return false;
  if (detected.status !== 'identified') return false;
  if (record.version !== RECORD_VERSION) return false;
  return record.runner === detected.runner && record.fingerprint === detected.fingerprint && record.status === 'identified';
}

module.exports = { runnerRecordFile, readRunnerRecord, writeRunnerRecord, recordIsCurrent, RECORD_FILE, RECORD_DIR, RECORD_VERSION };
