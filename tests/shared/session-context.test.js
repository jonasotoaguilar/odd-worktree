import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

// The session context is ONE seam: the `ctx` of the most recent `session_start`, which the issues
// rail reads its checkout and its notifier from, the ODD rail reads its rows from, and the CodeGraph
// card resolves its cwd through. The core's `session_start` writes it and three readers reach it, and
// Pi loads each entry with its own module instances (jiti `moduleCache: false`), so it lives on ONE
// process-wide slot: these tests import the seam TWICE under distinct URL suffixes and prove both
// instances read and write the same context.
const SLOT = Symbol.for("odd-worktree/session-context/v1");
const SEAM = new URL("../../lib/extension-support/session-context.ts", import.meta.url).href;

let counter = 0;
const instance = () => import(`${SEAM}?instance=${process.pid}-${++counter}`);

// The slot is process-wide on purpose; a test that remembers a session must not hand it to the next.
afterEach(() => {
  delete globalThis[SLOT];
});

test("two module instances read and write ONE session context", async () => {
  delete globalThis[SLOT];
  const writer = await instance();
  const reader = await instance();
  assert.notEqual(writer, reader, "two module instances: distinct URLs, distinct namespaces");

  const ctx = { cwd: "/repo", ui: { notify: () => {} } };
  writer.setSessionContext(ctx);
  assert.equal(reader.sessionContext(), ctx, "the reader reads the context the writer remembered");
  assert.equal(globalThis[SLOT].ctx, ctx, "and the write landed on the process-wide slot");
});

test("the holder starts with no session at all", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  assert.equal(globalThis[SLOT], undefined, "no slot exists until the context is asked for");
  assert.equal(seam.sessionContext(), null, "a frame drawn before any session_start has no context");
  assert.deepEqual(Object.keys(globalThis[SLOT]), ["ctx"], "the holder is one context, never a list");
});

test("a new session replaces the previous one instead of stacking", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  const first = { cwd: "/repo/one" };
  const second = { cwd: "/repo/two" };
  seam.setSessionContext(first);
  seam.setSessionContext(second);
  assert.equal(seam.sessionContext(), second, "the readers belong to the session that is running now");
});

test("an ended session leaves no context behind", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  seam.setSessionContext({ cwd: "/repo" });
  seam.setSessionContext(null);
  assert.equal(seam.sessionContext(), null, "a frame drawn after a shutdown reads no dead session's cwd");
  assert.equal(globalThis[SLOT].ctx, null, "and the slot says so too");
});
