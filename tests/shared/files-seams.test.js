import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

// S4 (T10, L13): `/files` is its own extension now, and the two loaders a suite replaces are the one
// piece of it its readers do not own. Pi loads each entry as its own module instances (jiti
// `moduleCache: false`), so the loaders live on ONE process-wide slot instead of a module variable:
// these tests import the seam TWICE under distinct URL suffixes — two module instances, exactly the
// shape a second entry sees — and prove they read and write the same loaders.
const SLOT = Symbol.for("odd-worktree/files-seams/v1");
const SEAM = new URL("../../lib/extension-support/files-seams.ts", import.meta.url).href;

// A distinct URL is a distinct module. Every test asks for its own two, so nothing here depends on
// another test's load order.
let counter = 0;
const instance = () => import(`${SEAM}?instance=${process.pid}-${++counter}`);

// The slot is process-wide on purpose; a test that writes it must not hand its loader to the next.
afterEach(() => {
  delete globalThis[SLOT];
});

test("two module instances read and write ONE slot", async () => {
  delete globalThis[SLOT];
  const first = await instance();
  const second = await instance();
  assert.notEqual(first, second, "two module instances: distinct URLs, distinct namespaces");

  const helpers = { fg: (_role, text) => text, bold: (text) => text };
  first.setFilesTuiLoader(async () => helpers);

  assert.equal(globalThis[SLOT].tui instanceof Function, true, "the write landed on the process-wide slot");
  assert.equal(await second.filesTuiHelpers(), helpers, "and the OTHER module instance reads that same loader");
  assert.equal(await first.filesTuiHelpers(), helpers, "whichever instance asks, the answer is the slot's");
});

test("a loader set through one instance is what the other one's reader answers", async () => {
  delete globalThis[SLOT];
  const writer = await instance();
  const reader = await instance();

  const agent = {
    highlightCode: (code, language) => (language === "javascript" ? [`\u001b[32m${code}`] : [code]),
    getLanguageFromPath: (file) => (file.endsWith(".js") ? "javascript" : undefined),
    SessionManager: { listAll: async () => [{ id: "thread-1", name: "one", path: "/tmp/one" }] },
  };
  writer.setFilesAgentLoader(async () => agent);
  assert.equal(await reader.filesAgentModule(), agent, "the reader's module is the one the writer set");

  // The seam built on that loader answers through it: a second reader, reading the file's own
  // exports rather than the raw module, sees the injected highlighter.
  const seam = await reader.filesAgentSeam();
  assert.deepEqual(seam.highlight("const x = 1;", "javascript"), ["\u001b[32mconst x = 1;"], "the highlighter paints");
  assert.equal(seam.highlight("plain", undefined), undefined, "and a uniform tone is not syntax colour");
  assert.equal(seam.languageForPath("a.js"), "javascript", "the language mapper reaches the pane");
  assert.equal(seam.languageForPath("README.md"), undefined, "a path with no language answers nothing");
});

test("a default is used until something is set", async () => {
  delete globalThis[SLOT];
  const seam = await instance();
  assert.equal(globalThis[SLOT], undefined, "no slot exists until a loader is asked for");

  // The default loaders resolve the two Pi packages lazily, from the package root: nothing is
  // imported at module load, and the picker's helpers come from whatever that load answers.
  const defaultAnswer = await seam.filesTuiHelpers();
  const slot = globalThis[SLOT];
  assert.equal(typeof slot.tui, "function", "the slot is created with a default TUI loader, not with one a test set");
  assert.equal(typeof slot.agent, "function", "and with the default highlighter loader");

  const marker = { fg: (_role, text) => text, bold: (text) => text };
  seam.setFilesTuiLoader(async () => marker);
  assert.notEqual(defaultAnswer, marker, "the answer before anything was set was not the marker");
  assert.equal(await seam.filesTuiHelpers(), marker, "once one is set, that is what a reader gets");
  assert.equal(seam.filesTerminalRows(undefined), 24, "a host with no terminal still has a row budget");
  assert.equal(seam.filesTerminalRows({ terminal: { rows: 50 } }), 50, "and one with a terminal has that height");
});
