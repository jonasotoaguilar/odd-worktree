import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

// The queued `/warp` re-dispatches the command through the host API captured when the surface
// registered, from a timer that fires long after that. Pi loads each entry with its own module
// instances (jiti `moduleCache: false`), so the captured host lives on ONE process-wide slot: these
// tests import the seam TWICE under distinct URL suffixes and prove both instances read and write
// the same host.
const SLOT = Symbol.for("odd-worktree/warp-handoff/v1");
const SEAM = new URL("../../lib/extension-support/warp-handoff.ts", import.meta.url).href;

let counter = 0;
const instance = () => import(`${SEAM}?instance=${process.pid}-${++counter}`);

// The slot is process-wide on purpose; a test that captures a host must not hand it to the next.
afterEach(() => {
  delete globalThis[SLOT];
});

test("the captured host is what every module instance reads", async () => {
  delete globalThis[SLOT];
  const writer = await instance();
  const reader = await instance();
  assert.notEqual(writer, reader, "two module instances: distinct URLs, distinct namespaces");

  const host = { sendUserMessage: () => {}, appendEntry: () => {} };
  writer.setWarpHandoffHost(host);
  assert.equal(reader.warpHandoffHost(), host, "the reader dispatches through the host the writer captured");
  assert.equal(reader.warpHandoffSeam().pi, host, "and the write landed on the process-wide slot");
});

test("the holder starts with no host at all", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  assert.equal(globalThis[SLOT], undefined, "no slot exists until the host is asked for");
  assert.equal(seam.warpHandoffHost(), null, "a surface that never registered leaves no host");
  assert.deepEqual(Object.keys(globalThis[SLOT]), ["pi"], "the holder is one host, never a list");
});

test("a host registered again replaces the first instead of stacking", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  const first = { sendUserMessage: () => "first" };
  const second = { sendUserMessage: () => "second" };
  seam.setWarpHandoffHost(first);
  seam.setWarpHandoffHost(second);
  assert.equal(seam.warpHandoffHost(), second, "the queue dispatches through the live host only");
});
