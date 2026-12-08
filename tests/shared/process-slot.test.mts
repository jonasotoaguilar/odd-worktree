import assert from "node:assert/strict";
import test from "node:test";

import { piecesOf, processSlot, registerPiece } from "../../lib/extension-support/process-slot.ts";

// Each test uses its own channel/slot name: the slots are process-wide on purpose.
let counter = 0;
const fresh = (label) => `test/${label}/${process.pid}/${++counter}`;

test("a slot is created by the first reader and shared by every later one", () => {
  const name = fresh("slot");
  let created = 0;
  const first = processSlot(name, () => ({ created: ++created }));
  const second = processSlot(name, () => ({ created: ++created }));
  assert.equal(first, second);
  assert.equal(created, 1);
});

test("a slot is visible through Symbol.for, so a second module instance reads the same object", () => {
  const name = fresh("symbol");
  const slot = processSlot(name, () => ({ value: 1 }));
  assert.equal(globalThis[Symbol.for(name)], slot);
});

test("pieces run by priority, and equal priorities keep their registration order", () => {
  const channel = fresh("order");
  registerPiece(channel, { id: "c", priority: 20, run: "c" });
  registerPiece(channel, { id: "a", priority: 10, run: "a" });
  registerPiece(channel, { id: "b", priority: 10, run: "b" });
  assert.deepEqual(piecesOf(channel).map((piece) => piece.run), ["a", "b", "c"]);
});

test("registration order across entries never changes the run order", () => {
  const forward = fresh("forward");
  const backward = fresh("backward");
  for (const [id, priority] of [["odd", 10], ["codegraph", 20], ["comments", 30], ["identity", 40]] as [string, number][]) {
    registerPiece(forward, { id, priority, run: id });
  }
  for (const [id, priority] of [["identity", 40], ["comments", 30], ["codegraph", 20], ["odd", 10]] as [string, number][]) {
    registerPiece(backward, { id, priority, run: id });
  }
  assert.deepEqual(piecesOf(forward).map((piece) => piece.run), piecesOf(backward).map((piece) => piece.run));
});

test("registering an id again replaces the piece, so a reload never doubles it", () => {
  const channel = fresh("replace");
  registerPiece(channel, { id: "x", priority: 1, run: "old" });
  registerPiece(channel, { id: "x", priority: 1, run: "new" });
  assert.deepEqual(piecesOf(channel).map((piece) => piece.run), ["new"]);
});

test("withdrawing removes only the piece that call registered", () => {
  const channel = fresh("withdraw");
  const withdrawOld = registerPiece(channel, { id: "x", priority: 1, run: "old" });
  registerPiece(channel, { id: "x", priority: 1, run: "new" });
  withdrawOld();
  assert.deepEqual(piecesOf(channel).map((piece) => piece.run), ["new"]);
  const withdrawOther = registerPiece(channel, { id: "y", priority: 2, run: "y" });
  withdrawOther();
  assert.deepEqual(piecesOf(channel).map((piece) => piece.run), ["new"]);
});

test("piecesOf is a snapshot and an empty channel is an empty list", () => {
  const channel = fresh("snapshot");
  assert.deepEqual(piecesOf(channel), []);
  registerPiece(channel, { id: "a", priority: 1, run: "a" });
  const snapshot = piecesOf(channel);
  registerPiece(channel, { id: "b", priority: 2, run: "b" });
  assert.equal(snapshot.length, 1);
  assert.equal(piecesOf(channel).length, 2);
});

test("channels do not see each other's pieces", () => {
  const left = fresh("left");
  const right = fresh("right");
  registerPiece(left, { id: "a", priority: 1, run: "a" });
  assert.deepEqual(piecesOf(right), []);
});
