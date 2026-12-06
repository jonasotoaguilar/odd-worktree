'use strict';
// video-generation: the ONE child-process seam of the slice (invariant 9).
//
//   run(bin, argv, { timeoutMs, input?, cwd?, signal? }) -> Promise<{ status, stdout, stderr, error }>
//
// A fixed argv and never a shell string. `input`, when given, is written to the child's stdin and
// closed, so a binary that reads its text from stdin (a local voice) never sees it in an argument
// list. The promise always RESOLVES: `status === 0 && error === null` is success; a timeout, a
// spawn failure (ENOENT/EACCES) or a non-zero exit is a result, never a throw, so every caller
// maps it to its own fixed sentence. Output is captured under a hard cap so a runaway child cannot
// fill memory.

const { spawn } = require('node:child_process');

const MAX_TIMEOUT_MS = 3_600_000;
const DEFAULT_OUTPUT_BYTES = 1024 * 1024;

function invalid(message) {
  return { status: null, stdout: '', stderr: '', error: new Error(message) };
}

function createRunner({ spawnImpl = spawn, maxOutputBytes = DEFAULT_OUTPUT_BYTES } = {}) {
  return function run(bin, argv, options = {}) {
    const settings: { timeoutMs?: any; input?: any; cwd?: any; signal?: any } = options !== null && typeof options === 'object' ? options : {};
    const { timeoutMs, input, cwd, signal } = settings;
    if (typeof bin !== 'string' || bin.length === 0 || bin.includes('\0')) return Promise.resolve(invalid('bin_invalid'));
    if (!Array.isArray(argv) || argv.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) {
      return Promise.resolve(invalid('argv_invalid'));
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
      return Promise.resolve(invalid('timeout_invalid'));
    }
    if (input !== undefined && typeof input !== 'string') return Promise.resolve(invalid('input_invalid'));
    if (cwd !== undefined && (typeof cwd !== 'string' || cwd.length === 0)) return Promise.resolve(invalid('cwd_invalid'));
    if (signal !== undefined && (signal === null || typeof signal !== 'object')) return Promise.resolve(invalid('signal_invalid'));
    // A caller that already gave up starts no child at all: an install someone cancelled must not
    // begin, and a probe it abandoned must not run either.
    if (signal !== undefined && signal.aborted === true) return Promise.resolve(invalid('aborted'));

    return new Promise((resolve) => {
      let settled = false;
      let timedOut = false;
      let aborted = false;
      let stdout = '';
      let stderr = '';
      const detach = () => {
        if (signal === undefined || typeof signal.removeEventListener !== 'function') return;
        try { signal.removeEventListener('abort', onAbort); } catch { /* a foreign signal is never trusted */ }
      };
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        detach();
        resolve(result);
      };

      let child;
      try {
        child = spawnImpl(bin, argv, { cwd, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (error) {
        resolve({ status: null, stdout: '', stderr: '', error });
        return;
      }

      const timer = setTimeout(() => {
        timedOut = true;
        try { child.kill('SIGKILL'); } catch { /* the child is already gone */ }
      }, timeoutMs);

      // A cancelled install kills its child, so the tool cannot keep installing behind a person who
      // said stop. The result says `aborted`, which the caller maps to its own cancelled sentence.
      const onAbort = () => {
        aborted = true;
        try { child.kill('SIGKILL'); } catch { /* the child is already gone */ }
      };
      if (signal !== undefined && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const collect = (current, chunk) => {
        const next = current + chunk.toString('utf8');
        return next.length > maxOutputBytes ? next.slice(next.length - maxOutputBytes) : next;
      };
      child.stdout?.on('data', (chunk) => { stdout = collect(stdout, chunk); });
      child.stderr?.on('data', (chunk) => { stderr = collect(stderr, chunk); });
      child.on('error', (error) => finish({ status: null, stdout, stderr, error }));
      child.on('close', (code) => {
        if (aborted) finish({ status: null, stdout, stderr, error: new Error('aborted') });
        else if (timedOut) finish({ status: null, stdout, stderr, error: new Error('timeout') });
        else finish({ status: code, stdout, stderr, error: null });
      });

      if (child.stdin) {
        child.stdin.on('error', () => { /* a child that exits early closes the pipe */ });
        child.stdin.end(input === undefined ? undefined : input);
      }
    });
  };
}

module.exports = {
  MAX_TIMEOUT_MS,
  createRunner,
};
