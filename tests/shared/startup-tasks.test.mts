import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

// Startup work that must not sit on the host's awaited `session_start` path is tracked here: the
// epoch says which session a deferred task belongs to, the set says what is still in flight, and the
// await is how a suite (and a shutdown barrier) waits for it. The dispatch moments are spread over the
// file — the `gh` gate, the rail preload and the discovery scan — and the shutdown that advances the
// epoch is the core's own handler, so the two live on ONE process-wide slot: these tests import the
// seam TWICE under distinct URL suffixes and prove both instances track and advance the same state.
const SLOT = Symbol.for("odd-worktree/startup-tasks/v1");
const SEAM = new URL("../../lib/extension-support/startup-tasks.ts", import.meta.url).href;

let counter = 0;
const instance = () => import(`${SEAM}?instance=${process.pid}-${++counter}`);

// The slot is process-wide on purpose; a test that dispatches work must not hand it to the next.
afterEach(() => {
  delete globalThis[SLOT];
});

// A task this test settles by hand, so "in flight" is a state the test names.
const deferred = () => {
  let settle;
  const promise = new Promise((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
};

test("the epoch starts at zero and both instances read the same one", async () => {
  delete globalThis[SLOT];
  const first = await instance();
  const second = await instance();
  assert.notEqual(first, second, "two module instances: distinct URLs, distinct namespaces");

  const epoch = first.beginStartupTask();
  assert.equal(epoch, 0, "the first session of a process is epoch zero");
  assert.equal(second.startupTaskLive(epoch), true, "work the first instance dispatched is live");
});

test("one instance advancing the epoch is what drops the other instance's work, and only once", async () => {
  delete globalThis[SLOT];
  const dispatcher = await instance();
  const shutdown = await instance();

  const epoch = dispatcher.beginStartupTask();
  shutdown.advanceStartupEpoch();
  assert.equal(dispatcher.startupTaskLive(epoch), false, "the ended session's work lands nowhere");

  const next = dispatcher.beginStartupTask();
  assert.equal(dispatcher.startupTaskLive(next), true, "the session that replaced it is live");
  assert.equal(dispatcher.startupTaskLive(next + 1), false, "a future epoch is not this session's either");
});

test("both instances track into ONE set, and either await waits for all of it", async () => {
  delete globalThis[SLOT];
  const first = await instance();
  const second = await instance();

  const one = deferred();
  const two = deferred();
  second.trackStartupTask(one.promise);
  assert.equal(globalThis[SLOT].tasks.size, 1, "the tracked task is on the process-wide slot");

  let settled = false;
  const waiting = first.awaitPendingStartupTasks().then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false, "the await is still waiting for a task in flight");

  // A task dispatched while the await runs is waited for too: that is what makes it a barrier.
  first.trackStartupTask(two.promise);
  one.settle();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(settled, false, "the second task still holds the barrier");

  two.settle();
  await waiting;
  assert.equal(settled, true, "the await answers once every task settled");
  assert.equal(globalThis[SLOT].tasks.size, 0, "and the settled tasks are forgotten");
});

test("awaiting an idle slot answers at once", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  await seam.awaitPendingStartupTasks();
  assert.ok(true, "no task in flight: nothing to wait for");
});

test("a registration episode forgets what a previous load left in flight, and keeps its epoch", async () => {
  delete globalThis[SLOT];
  const previous = await instance();
  const next = await instance();

  const stuck = deferred();
  const epoch = previous.beginStartupTask();
  previous.trackStartupTask(stuck.promise);
  previous.advanceStartupEpoch();

  next.startStartupTasks();
  await next.awaitPendingStartupTasks();
  assert.equal(globalThis[SLOT].tasks.size, 0, "the barrier does not wait for work the load before it dispatched");
  assert.equal(next.startupTaskLive(epoch), false, "and the epoch it carried is still stale");
  stuck.settle();
});

test("a task that rejects settles into silence and leaves the set", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  const tracked = seam.trackStartupTask(Promise.reject(new Error("gh is gone")));
  assert.equal(typeof tracked.then, "function", "the tracked value is a promise, so a caller can await it");
  await tracked;
  await seam.awaitPendingStartupTasks();
  assert.equal(globalThis[SLOT].tasks.size, 0, "a failed task is forgotten instead of holding the barrier");
});

test("awaitPendingStartupTasks never rejects, whatever the tasks do", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  seam.trackStartupTask(Promise.reject(new Error("one")));
  seam.trackStartupTask(Promise.resolve("two"));
  assert.equal(await seam.awaitPendingStartupTasks(), undefined, "the wait answers nothing and throws nothing");
});
