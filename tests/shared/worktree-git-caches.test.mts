import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

// The two git memos the worktree guards judge with are read by whichever entry registers those
// guards, and Pi loads each entry with its own module instances (jiti `moduleCache: false`), so they
// live on ONE process-wide slot instead of a module variable: these tests import the seam TWICE
// under distinct URL suffixes — two module instances, exactly the shape a second entry sees — and
// prove both instances read and write the same two caches.
const SLOT = Symbol.for("odd-worktree/worktree-git-caches/v1");
const SEAM = new URL("../../lib/extension-support/worktree-git-caches.ts", import.meta.url).href;

// A distinct URL is a distinct module. Every test asks for its own two, so nothing here depends on
// another test's load order.
let counter = 0;
const instance = () => import(`${SEAM}?instance=${process.pid}-${++counter}`);

// The slot is process-wide on purpose; a test that fills a cache must not hand it to the next.
afterEach(() => {
  delete globalThis[SLOT];
});

test("two module instances read and write ONE repository-identity cache", async () => {
  delete globalThis[SLOT];
  const first = await instance();
  const second = await instance();
  assert.notEqual(first, second, "two module instances: distinct URLs, distinct namespaces");

  const identity = { root: "/repo", isRepository: true };
  assert.equal(first.memoizedRepoIdentity("/repo", () => identity), identity);
  let asked = 0;
  assert.equal(
    second.memoizedRepoIdentity("/repo", () => {
      asked += 1;
      return { root: "/repo", isRepository: false };
    }),
    identity,
    "the OTHER module instance reads the answer the first one cached",
  );
  assert.equal(asked, 0, "and asks nothing again");
});

test("two module instances read and write ONE default-branch cache", async () => {
  delete globalThis[SLOT];
  const first = await instance();
  const second = await instance();
  assert.equal(first.memoizedDefaultBranch("/repo", () => "main"), "main");
  let asked = 0;
  assert.equal(
    second.memoizedDefaultBranch("/repo", () => {
      asked += 1;
      return "trunk";
    }),
    "main",
    "the default branch the first instance resolved is the one the second sees",
  );
  assert.equal(asked, 0, "and asks nothing again");
});

test("both caches start empty, keyed by checkout", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  assert.equal(globalThis[SLOT], undefined, "no slot exists until a cache is asked for");

  assert.equal(seam.memoizedRepoIdentity("/a", () => "a"), "a");
  const slot = globalThis[SLOT];
  assert.equal(slot.repoIdentity instanceof Map, true, "the slot is created with the identity cache");
  assert.equal(slot.defaultBranch instanceof Map, true, "and with the default-branch cache");
  assert.equal(slot.repoIdentity.size, 1, "only the key that was asked for is in it");
  assert.equal(slot.defaultBranch.size, 0, "and the other cache is untouched");

  assert.equal(seam.memoizedRepoIdentity("/b", () => "b"), "b");
  assert.equal(seam.memoizedRepoIdentity("/a", () => "wrong"), "a", "each checkout keeps its own answer");
});

test("an answer of `no resolvable default` is cached as an answer, not read as a miss", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  let asked = 0;
  const resolve = () => {
    asked += 1;
    return undefined;
  };
  assert.equal(seam.memoizedDefaultBranch("/repo", resolve), undefined);
  assert.equal(seam.memoizedDefaultBranch("/repo", resolve), undefined);
  assert.equal(asked, 1, "a checkout with no default branch is not resolved again on every call");
});

test("both caches are bounded, and the checkout in use is never the one evicted", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  const limit = seam.CHECKOUT_CACHE_LIMIT;
  assert.equal(limit, 32, "the bound the guards have always had");

  for (let index = 0; index < limit; index += 1) seam.memoizedRepoIdentity(`/r${index}`, () => index);
  assert.equal(globalThis[SLOT].repoIdentity.size, limit, "the cache fills to its bound and no further");

  // Reading a key refreshes its recency, so the checkout a session keeps judging survives the
  // entry that pushed the cache over the bound.
  assert.equal(seam.memoizedRepoIdentity("/r0", () => "wrong"), 0);
  seam.memoizedRepoIdentity("/fresh", () => "fresh");
  assert.equal(globalThis[SLOT].repoIdentity.size, limit, "one entry over the bound evicts one");
  assert.equal(seam.memoizedRepoIdentity("/r0", () => "wrong"), 0, "the refreshed key survived");
  assert.equal(globalThis[SLOT].repoIdentity.has("/r1"), false, "the least recently used one did not");

  for (let index = 0; index < limit; index += 1) seam.memoizedDefaultBranch(`/b${index}`, () => index);
  seam.memoizedDefaultBranch("/b0", () => "wrong");
  seam.memoizedDefaultBranch("/fresh", () => "fresh");
  assert.equal(globalThis[SLOT].defaultBranch.size, limit, "the default-branch cache is bounded the same way");
  assert.equal(globalThis[SLOT].defaultBranch.get("/b0").value, 0, "the refreshed key survived");
  assert.equal(globalThis[SLOT].defaultBranch.has("/b1"), false, "and the least recently used one did not");
});

test("a compute that throws leaves the cache as it was", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  assert.throws(() => seam.memoizedRepoIdentity("/repo", () => {
    throw new Error("git failed");
  }), /git failed/);
  assert.equal(globalThis[SLOT].repoIdentity.has("/repo"), false, "a failed read caches nothing");
});
