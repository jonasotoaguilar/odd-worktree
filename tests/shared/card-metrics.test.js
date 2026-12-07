import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

// The measurement every card renders with is ONE seam shared by the file card, the message cards,
// the worktree tool cards and the CodeGraph session. Pi loads each entry with its own module
// instances (jiti `moduleCache: false`), so the injected measurement and the runtime lookup behind it
// live on ONE process-wide slot: these tests import the seam TWICE under distinct URL suffixes and
// prove both instances read and write the same measurement.
const SLOT = Symbol.for("odd-worktree/card-metrics/v1");
const SEAM = new URL("../../lib/extension-support/card-metrics.ts", import.meta.url).href;

let counter = 0;
const instance = () => import(`${SEAM}?instance=${process.pid}-${++counter}`);

// The slot is process-wide on purpose; a test that injects a measurement must not hand it to the next.
afterEach(() => {
  delete globalThis[SLOT];
});

test("an injected measurement is what every module instance answers", async () => {
  delete globalThis[SLOT];
  const writer = await instance();
  const reader = await instance();
  assert.notEqual(writer, reader, "two module instances: distinct URLs, distinct namespaces");

  const metrics = { visibleWidth: () => 1, truncateToWidth: (text) => text, wrapTextWithAnsi: (text) => [text] };
  writer.setCardMetricsOverride(metrics);
  assert.equal(
    reader.resolveCardMetrics(() => {
      throw new Error("the runtime lookup must not run while a measurement is injected");
    }),
    metrics,
    "the reader answers the measurement the writer injected",
  );
  assert.equal(globalThis[SLOT].override, metrics, "and the write landed on the process-wide slot");
});

test("with nothing injected the runtime lookup runs once, and its answer is kept", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  assert.equal(globalThis[SLOT], undefined, "no slot exists until the measurement is asked for");

  let asked = 0;
  const metrics = { visibleWidth: () => 2 };
  const load = () => {
    asked += 1;
    return metrics;
  };
  assert.equal(seam.resolveCardMetrics(load), metrics);
  assert.equal(seam.resolveCardMetrics(load), metrics);
  assert.equal(asked, 1, "resolved once per process, not once per paint");

  const slot = globalThis[SLOT];
  assert.equal(slot.override, undefined, "nothing was injected");
  assert.equal(slot.probed, true, "the lookup is remembered as having run");
  assert.equal(slot.auto, metrics, "and its answer is what the slot holds");
});

test("a host with no measuring package costs one failed lookup and answers null", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  let asked = 0;
  const load = () => {
    asked += 1;
    return null;
  };
  assert.equal(seam.resolveCardMetrics(load), null, "the cards paint plain");
  assert.equal(seam.resolveCardMetrics(load), null);
  assert.equal(asked, 1, "a missing package is asked for once, never on every frame");
});

test("injecting `undefined` restores the runtime lookup, and an injected `null` is an answer", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  const runtime = { visibleWidth: () => 3 };
  let asked = 0;
  const load = () => {
    asked += 1;
    return runtime;
  };

  seam.setCardMetricsOverride({ visibleWidth: () => 4 });
  assert.notEqual(seam.resolveCardMetrics(load), runtime, "the injected measurement wins");
  seam.setCardMetricsOverride(null);
  assert.equal(seam.resolveCardMetrics(load), null, "`null` is injected as `no measurement`, not as a reset");
  seam.setCardMetricsOverride(undefined);
  assert.equal(seam.resolveCardMetrics(load), runtime, "`undefined` hands the answer back to the runtime lookup");
  assert.equal(asked, 1, "the lookup that already ran is not asked again");
});
