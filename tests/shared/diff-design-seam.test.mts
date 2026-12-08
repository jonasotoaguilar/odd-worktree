import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

// The syntax-highlighting seam the `Card file` design paints through is resolved asynchronously
// (Pi's own `highlightCode` and `getLanguageFromPath`) while the design is registered
// synchronously, so a stable holder carries whatever has resolved. Pi loads each entry with its own
// module instances (jiti `moduleCache: false`), so the holder lives on ONE process-wide slot: these
// tests import the seam TWICE under distinct URL suffixes and prove both instances read and write
// the same object.
const SLOT = Symbol.for("odd-worktree/diff-design-seam/v1");
const SEAM = new URL("../../lib/extension-support/diff-design-seam.ts", import.meta.url).href;

let counter = 0;
const instance = () => import(`${SEAM}?instance=${process.pid}-${++counter}`);

// The slot is process-wide on purpose; a test that fills it must not hand its seam to the next.
afterEach(() => {
  delete globalThis[SLOT];
});

test("two module instances read and write ONE holder", async () => {
  delete globalThis[SLOT];
  const writer = await instance();
  const reader = await instance();
  assert.notEqual(writer, reader, "two module instances: distinct URLs, distinct namespaces");

  const seam = { highlight: (code) => [code], languageForPath: () => "javascript" };
  writer.setDiffDesignSeam(seam);
  assert.equal(reader.diffDesignSeam().current, seam, "the other instance reads the seam the writer stored");
  assert.equal(globalThis[SLOT].current, seam, "and the write landed on the process-wide slot");
});

test("the holder starts with an empty seam, so the pane paints plain before anything resolves", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  assert.equal(globalThis[SLOT], undefined, "no slot exists until the seam is asked for");
  assert.deepEqual(seam.diffDesignSeam().current, {}, "an unresolved seam is an empty object, not null");
  assert.equal(globalThis[SLOT].current, seam.diffDesignSeam().current, "and the default is what the slot holds");
});

test("a seam that is not an object is stored as the empty one", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  for (const value of [null, undefined, "highlight", 42]) {
    seam.setDiffDesignSeam(value);
    assert.deepEqual(seam.diffDesignSeam().current, {}, `${JSON.stringify(value)} is not a seam`);
  }
});

test("a later resolution replaces the holder's seam instead of adding a second one", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  const first = { highlight: () => ["one"] };
  const second = { highlight: () => ["two"] };
  seam.setDiffDesignSeam(first);
  seam.setDiffDesignSeam(second);
  assert.equal(seam.diffDesignSeam().current, second, "the frame that asks paints with what resolved last");
  assert.deepEqual(Object.keys(globalThis[SLOT]), ["current"], "the holder is one slot, never a list");
});
