import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

// The ODD attribution of the current session is ONE seam: the record the rail orders its rows by,
// the ODD names the session is associated with, and the immediate refresh a touch asks the rail for.
// The attribution writes them and the rail reads them, and Pi loads each entry with its own module
// instances (jiti `moduleCache: false`), so the three live on ONE process-wide slot: these tests
// import the seam TWICE under distinct URL suffixes — two module instances, exactly the shape a
// second entry sees — and prove both instances read and write the same state.
const SLOT = Symbol.for("odd-worktree/odd-session/v1");
const SEAM = new URL("../../lib/extension-support/odd-session.ts", import.meta.url).href;

// A distinct URL is a distinct module. Every test asks for its own two, so nothing here depends on
// another test's load order.
let counter = 0;
const instance = () => import(`${SEAM}?instance=${process.pid}-${++counter}`);

// The slot is process-wide on purpose; a test that fills it must not hand it to the next.
afterEach(() => {
  delete globalThis[SLOT];
});

// The record of a session, as `lib/odd/odd-session.ts` builds one: the seam carries it as an opaque
// value and never reads it.
const recordOf = (names = []) => ({ touched: () => names.map((name) => ({ name })) });

test("two module instances read and write ONE session record", async () => {
  delete globalThis[SLOT];
  const writer = await instance();
  const reader = await instance();
  assert.notEqual(writer, reader, "two module instances: distinct URLs, distinct namespaces");

  const record = recordOf(["alpha"]);
  writer.startOddSession(record);
  assert.equal(reader.oddSessionRecord(), record, "the reader orders its rows by the record the writer built");
  assert.equal(globalThis[SLOT].session, record, "and the record landed on the process-wide slot");
});

test("the association is ONE Set, replaced in place so an instance keeps seeing the live names", async () => {
  delete globalThis[SLOT];
  const writer = await instance();
  const reader = await instance();

  const names = writer.oddAssociatedNames();
  assert.equal(reader.oddAssociatedNames(), names, "both instances name the same Set object");

  writer.replaceOddAssociated(["alpha", "beta"]);
  assert.equal(reader.oddAssociatedNames(), names, "the slot's Set is never swapped for another one");
  assert.deepEqual([...reader.oddAssociatedNames()].sort(), ["alpha", "beta"], "the reader sees the names the writer set");

  writer.replaceOddAssociated(["gamma"]);
  assert.deepEqual([...names], ["gamma"], "a replacement REPLACES: the previous association is gone");
});

test("a registration episode starts with no record, no association and no refresh", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  assert.equal(globalThis[SLOT], undefined, "no slot exists until the seam is asked for");
  assert.equal(seam.oddSessionRecord(), null, "no session has been recorded yet");
  assert.deepEqual([...seam.oddAssociatedNames()], [], "and nothing is associated with it");
  assert.equal(seam.oddSessionSeam().refresh, null, "and no section is asking for a refresh");

  // A load after an earlier one is the case that matters: the slot is process-wide, so an episode
  // has to leave the PREVIOUS session's attribution behind instead of inheriting it.
  seam.startOddSession(recordOf(["alpha"]));
  seam.replaceOddAssociated(["alpha"]);
  seam.setOddSessionRefresh(() => {});
  seam.startOddSession(recordOf(["beta"]));
  assert.deepEqual([...seam.oddAssociatedNames()], [], "the previous session's association is gone");
  assert.equal(seam.oddSessionSeam().refresh, null, "and its refresh request with it");
  assert.equal(seam.oddSessionRecord().touched()[0].name, "beta", "the new episode carries its own record");
});

test("the refresh callback two module instances share is called, and an unset one is a no-op", async () => {
  delete globalThis[SLOT];
  const writer = await instance();
  const reader = await instance();

  writer.requestOddSessionRefresh();
  assert.ok(true, "no callback set: the request is a no-op");

  const requested = [];
  reader.setOddSessionRefresh((name) => requested.push(name));
  writer.requestOddSessionRefresh();
  assert.deepEqual(requested, [undefined], "the callback the reader set is the one the writer's touch asks");

  reader.setOddSessionRefresh(null);
  writer.requestOddSessionRefresh();
  assert.equal(requested.length, 1, "unsetting it is the same no-op as never setting it");
});

test("a request that is not a function is no refresh at all", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  for (const value of [null, undefined, "refresh", 42, {}]) {
    seam.setOddSessionRefresh(value);
    assert.equal(seam.oddSessionSeam().refresh, null, `${JSON.stringify(value)} is not a callback`);
    seam.requestOddSessionRefresh();
  }
});

test("a refresh that throws never costs the touch that asked for it", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  const requested = [];
  seam.setOddSessionRefresh(() => {
    requested.push("asked");
    throw new Error("the section is gone");
  });
  assert.doesNotThrow(() => seam.requestOddSessionRefresh(), "the caller's touch is never turned into a failure");
  assert.deepEqual(requested, ["asked"], "and the callback really ran");
});
