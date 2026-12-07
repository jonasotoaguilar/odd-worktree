/**
 * The package's OWN `Card style` row: the float/neon switch this package can offer without a host.
 *
 * Three behaviours, and one of them is live at a time:
 *
 * - with a HOST present (the live slot holds a known style) the row MIRRORS the host's style and is
 *   read-only, because the choice is the host's and it only rereads the document at startup or on its
 *   own Customize save;
 * - without a host it is editable between `float` and `neon` and applies through `writeCardStyle`,
 *   writing the same strict document the reader answers from on the next render;
 * - when the write is refused or fails, the row says why in one plain sentence and keeps showing the
 *   style that actually applies.
 *
 * The rows are driven through the real capture path (`armShellApi` on the fake host), like every other
 * row suite: what a test asserts is what the host draws (`toggleLines()`), the live row objects, and
 * the document on disk. Every case owns a scratch `GENTLE_PI_CONFIG_HOME`, and the slot is restored
 * after every case, so no case reads the real user's preference or decides another case's style.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { armShellApi } from "../../lib/shell-api/arm.ts";
import {
  registerCardStyle,
  registerRows,
  resetBusForTests,
  resetCardStylesForTests,
  resetSectionsForTests,
} from "../../lib/shell-api/bus.ts";
import {
  CARD_STYLE_FALLBACK_SETTING,
  CARD_STYLE_HOST_NOTE,
  CARD_STYLE_SWITCH_ROWS_PROVIDER_ID,
  CARD_STYLE_SWITCH_SETTING,
  installCardStyleRows,
  installCardStyleSwitchRows,
  resetCardStyleRowStateForTests,
} from "../../lib/shell-api/card-style-rows.ts";
import { resetCaptureStateForTests, disableCaptureBackend } from "../../lib/shell-api/capture.ts";
import { resetHookStateForTests } from "../../lib/shell-api/hook.ts";
import { resetNoticesForTests, snapshotNotices } from "../../lib/shell-api/notices.ts";
import { resetRowBuildStateForTests } from "../../lib/shell-api/rows.ts";
import { resetStoreStateForTests } from "../../lib/shell-api/store.ts";
import type { CardStyleRegistration } from "../../lib/shell-api/types.ts";
import { createFakeHost, type FakeRow } from "./fake-host.ts";

/** The style the running host publishes; the slot is the same cell Gentle Shell writes. */
const CARD_STYLE_SLOT = Symbol.for("gentle-pi.card-style");
const CARD_STYLE_SCHEMA = "gentle-pi.card-style/v1";
const CARD_STYLE_FILE = "card-style.json";

/** The exact document the host writes: this schema, this style, one trailing newline. */
const DOCUMENT = (style: string): string =>
  `{"schema":${JSON.stringify(CARD_STYLE_SCHEMA)},"style":${JSON.stringify(style)}}\n`;

let scratch: string;
const documentIn = (home: string): string => join(home, CARD_STYLE_FILE);

const savedConfigHome = process.env.GENTLE_PI_CONFIG_HOME;
const savedShellHome = process.env.GENTLE_SHELL_CONFIG_HOME;

function useSlot(value: string | undefined): void {
  if (value === undefined) delete (globalThis as Record<symbol, unknown>)[CARD_STYLE_SLOT];
  else (globalThis as Record<symbol, unknown>)[CARD_STYLE_SLOT] = value;
}

/** A fresh home per case, so no case can read a document another one wrote. */
function freshHome(name: string): string {
  const home = join(scratch, name);
  mkdirSync(home, { recursive: true });
  return home;
}

test.before(() => {
  scratch = mkdtempSync(join(tmpdir(), "odd-card-style-switch-"));
});

test.beforeEach(() => {
  useSlot(undefined);
  delete process.env.GENTLE_SHELL_CONFIG_HOME;
  resetBusForTests();
  resetSectionsForTests();
  resetCardStylesForTests();
  resetCardStyleRowStateForTests();
  resetCaptureStateForTests();
  resetHookStateForTests();
  resetRowBuildStateForTests();
  resetNoticesForTests();
  resetStoreStateForTests();
  disableCaptureBackend();
});

test.afterEach(() => {
  useSlot(undefined);
  if (savedConfigHome === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
  else process.env.GENTLE_PI_CONFIG_HOME = savedConfigHome;
  if (savedShellHome === undefined) delete process.env.GENTLE_SHELL_CONFIG_HOME;
  else process.env.GENTLE_SHELL_CONFIG_HOME = savedShellHome;
});

test.after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** The host's menu WITHOUT its own `Card style` line: nothing else owns this setting. */
const rowsWithoutHostLine = (): FakeRow[] => [
  { category: "Cards", label: "Card bash: builtin", preview: () => ({ title: "Card bash", sample: "builtin" }), action: () => {} },
  { category: "Cards", label: "Card output: builtin", preview: () => ({ title: "Card output", sample: "builtin" }), action: () => {} },
  { category: "Layout", label: "Layout: builtin", preview: () => ({ title: "Layout", sample: "builtin" }), action: () => {} },
];

const frame = () => ({
  top: (ctx: { width: number }) => "▛".repeat(ctx.width),
  line: (ctx: { text: string }) => ctx.text,
  bottom: (ctx: { width: number }) => "▙".repeat(ctx.width),
});

const style = (id: string, extra: Partial<CardStyleRegistration> = {}): CardStyleRegistration => ({
  id,
  label: id,
  frame: frame(),
  ...extra,
});

const settingLines = (lines: readonly string[], setting: string): string[] =>
  lines.filter((line) => line.startsWith(`${setting} `));

/** The switch's own rows, in the order the host holds them. */
const switchRows = (rows: readonly FakeRow[]): FakeRow[] => {
  const first = rows.findIndex((row) => row.choice?.setting === CARD_STYLE_SWITCH_SETTING);
  if (first === -1) return [];
  const found: FakeRow[] = [];
  for (let index = first; index < rows.length; index += 1) {
    if (rows[index]?.choice?.setting !== CARD_STYLE_SWITCH_SETTING) break;
    found.push(rows[index] as FakeRow);
  }
  return found;
};

/** The read-only mirror row: the one row of the switch that carries no `choice`. */
const mirrorRow = (rows: readonly FakeRow[]): FakeRow | undefined =>
  rows.find(
    (row) =>
      row.category === "Cards" &&
      typeof row.label === "function" &&
      row.label().startsWith(CARD_STYLE_SWITCH_SETTING) &&
      row.choice === undefined,
  );

const labelText = (row: FakeRow): string => (typeof row.label === "function" ? row.label() : row.label ?? "");

// ---------------------------------------------------------------------------------------------
// Without a host: the package's own editable switch
// ---------------------------------------------------------------------------------------------

test("without a host the switch is editable between float and neon, and float is the default", () => {
  process.env.GENTLE_PI_CONFIG_HOME = freshHome("default");
  const host = createFakeHost({ rows: rowsWithoutHostLine() });
  armShellApi(host.ui);
  installCardStyleSwitchRows();

  host.buildMenu();

  assert.deepEqual(
    settingLines(host.toggleLines(), CARD_STYLE_SWITCH_SETTING),
    ["Card style ○ neon ● float"],
    "one line, the host's own order, and the float default marked current",
  );
  const rows = switchRows(host.liveRows());
  assert.deepEqual(rows.map((row) => row.choice?.value), ["neon", "float"]);
  for (const row of rows) {
    assert.equal(row.category, "Cards");
    assert.equal(typeof row.preview, "function", "every offered value carries its depiction");
    assert.equal(row.choice?.applyOnMove, false, "Enter applies; walking the values does not");
  }
  assert.equal(mirrorRow(host.liveRows()), undefined, "no host: nothing to mirror");
});

test("installing the switch twice leaves one line", () => {
  process.env.GENTLE_PI_CONFIG_HOME = freshHome("twice");
  const host = createFakeHost({ rows: rowsWithoutHostLine() });
  armShellApi(host.ui);
  installCardStyleSwitchRows();
  installCardStyleSwitchRows();

  host.buildMenu();

  assert.deepEqual(settingLines(host.toggleLines(), CARD_STYLE_SWITCH_SETTING), [
    "Card style ○ neon ● float",
  ]);
  assert.equal(switchRows(host.liveRows()).length, 2, "one row per value, not one per install");
});

test("a pick writes the strict document and the next read shows it", async () => {
  const home = freshHome("writes");
  process.env.GENTLE_PI_CONFIG_HOME = home;
  const host = createFakeHost({ rows: rowsWithoutHostLine() });
  armShellApi(host.ui);
  installCardStyleSwitchRows();
  host.buildMenu();

  await host.pressRow((row) => row.choice?.setting === CARD_STYLE_SWITCH_SETTING && row.choice?.value === "neon");

  assert.equal(readFileSync(documentIn(home), "utf8"), DOCUMENT("neon"), "the document the host would write");
  assert.deepEqual(readdirSync(home), [CARD_STYLE_FILE], "and no temporary file beside it");
  assert.deepEqual(
    settingLines(host.toggleLines(), CARD_STYLE_SWITCH_SETTING),
    ["Card style ● neon ○ float"],
    "the next read answers from the document, with no refresh of its own",
  );

  await host.pressRow((row) => row.choice?.setting === CARD_STYLE_SWITCH_SETTING && row.choice?.value === "float");
  assert.equal(readFileSync(documentIn(home), "utf8"), DOCUMENT("float"));
  assert.deepEqual(settingLines(host.toggleLines(), CARD_STYLE_SWITCH_SETTING), [
    "Card style ○ neon ● float",
  ]);
});

test("a pick echoes no notice: the row only reports a write that did not land", async () => {
  process.env.GENTLE_PI_CONFIG_HOME = freshHome("quiet");
  const host = createFakeHost({ rows: rowsWithoutHostLine() });
  armShellApi(host.ui);
  installCardStyleSwitchRows();
  host.buildMenu();

  await host.pressRow((row) => row.choice?.setting === CARD_STYLE_SWITCH_SETTING && row.choice?.value === "neon");

  assert.deepEqual(snapshotNotices().entries, []);
});

// ---------------------------------------------------------------------------------------------
// With a host: the row mirrors it, read-only
// ---------------------------------------------------------------------------------------------

test("with a host the row mirrors the host's style and says where it is changed", async () => {
  const home = freshHome("mirror");
  process.env.GENTLE_PI_CONFIG_HOME = home;
  useSlot("neon");
  const host = createFakeHost({ rows: rowsWithoutHostLine() });
  armShellApi(host.ui);
  installCardStyleSwitchRows();
  host.buildMenu();

  assert.deepEqual(
    switchRows(host.liveRows()),
    [],
    "no editable line while the host owns the choice: the host's own line is the switch",
  );
  const mirror = mirrorRow(host.liveRows());
  assert.notEqual(mirror, undefined, "the mirror row is drawn instead");
  assert.equal(labelText(mirror as FakeRow), "Card style neon", "it shows the host's current style");
  const preview = (mirror as FakeRow).preview();
  assert.equal(preview.title, "Card style neon");
  assert.match(preview.sample, /changed in the host's Customize/u, `the note names the host's Customize`);
  assert.match(CARD_STYLE_HOST_NOTE, /changed in the host's Customize/u);

  // Read-only: pressing it changes nothing on disk and says where the choice is made.
  await host.press("Card style neon");
  assert.deepEqual(readdirSync(home), [], "nothing was written");
  const notices = snapshotNotices().entries.map((entry) => entry.message);
  assert.equal(notices.length, 1, "one plain sentence, not a stream of them");
  assert.match(notices[0] ?? "", /Customize/u);

  // The label reads the host live, so a style the host switches is named on the next render.
  useSlot("float");
  assert.equal(labelText(mirror as FakeRow), "Card style float");
});

// ---------------------------------------------------------------------------------------------
// A write that does not land
// ---------------------------------------------------------------------------------------------

test("a refused write reports one sentence and the row keeps showing the style that applies", async () => {
  const home = freshHome("refused");
  process.env.GENTLE_PI_CONFIG_HOME = home;
  const host = createFakeHost({ rows: rowsWithoutHostLine() });
  armShellApi(host.ui);
  installCardStyleSwitchRows();
  host.buildMenu();

  // The rows were built with no host; one appears before the user presses Enter.
  useSlot("neon");
  await host.pressRow((row) => row.choice?.setting === CARD_STYLE_SWITCH_SETTING && row.choice?.value === "neon");

  assert.deepEqual(readdirSync(home), [], "the write was refused, so nothing was written");
  const notices = snapshotNotices().entries.map((entry) => entry.message);
  assert.equal(notices.length, 1, "one plain sentence");
  assert.match(notices[0] ?? "", /host/u, "it names the reason");
  assert.match(notices[0] ?? "", /Customize/u, "and where the choice is made instead");

  assert.deepEqual(
    settingLines(host.toggleLines(), CARD_STYLE_SWITCH_SETTING),
    ["Card style ● neon ○ float"],
    "the line shows the style that actually applies, which is the host's",
  );
});

test("a failed write reports io, keeps the document and the style that applies", async () => {
  const home = freshHome("io");
  process.env.GENTLE_PI_CONFIG_HOME = home;
  // Something other than a writable document sits at the path, and it is not a card style either.
  mkdirSync(documentIn(home));
  writeFileSync(join(documentIn(home), "marker"), "kept");
  const host = createFakeHost({ rows: rowsWithoutHostLine() });
  armShellApi(host.ui);
  installCardStyleSwitchRows();
  host.buildMenu();
  assert.deepEqual(settingLines(host.toggleLines(), CARD_STYLE_SWITCH_SETTING), [
    "Card style ○ neon ● float",
  ]);

  await host.pressRow((row) => row.choice?.setting === CARD_STYLE_SWITCH_SETTING && row.choice?.value === "neon");

  assert.deepEqual(readdirSync(home), [CARD_STYLE_FILE], "the failed write left no temporary file behind");
  assert.equal(readFileSync(join(documentIn(home), "marker"), "utf8"), "kept", "and the occupant is untouched");
  const notices = snapshotNotices().entries.map((entry) => entry.message);
  assert.equal(notices.length, 1, "one plain sentence");
  assert.match(notices[0] ?? "", /could not be written/u, "it names the reason");
  assert.deepEqual(
    settingLines(host.toggleLines(), CARD_STYLE_SWITCH_SETTING),
    ["Card style ○ neon ● float"],
    "the style that actually applies is unchanged",
  );
});

// ---------------------------------------------------------------------------------------------
// The existing fallback line is a different selection and does not move
// ---------------------------------------------------------------------------------------------

test("the API card style fallback line is unchanged by the switch", () => {
  process.env.GENTLE_PI_CONFIG_HOME = freshHome("fallback");
  const host = createFakeHost({ rows: rowsWithoutHostLine() });
  armShellApi(host.ui);
  installCardStyleRows();
  installCardStyleSwitchRows();
  registerCardStyle(style("loon.cute", { label: "cute" }));

  host.buildMenu();

  assert.deepEqual(settingLines(host.toggleLines(), CARD_STYLE_FALLBACK_SETTING), [
    "API card style ● native ○ cute",
  ]);
  assert.deepEqual(settingLines(host.toggleLines(), CARD_STYLE_SWITCH_SETTING), [
    "Card style ○ neon ● float",
  ]);
  assert.notEqual(CARD_STYLE_SWITCH_SETTING, CARD_STYLE_FALLBACK_SETTING);
  assert.notEqual(CARD_STYLE_SWITCH_ROWS_PROVIDER_ID, "shell-api.card-styles", "the fallback line keeps its own provider");
  assert.throws(
    () => registerRows({ id: CARD_STYLE_SWITCH_ROWS_PROVIDER_ID, category: "Cards", rows: () => [] }),
    /belongs to the shell API's own line/u,
    "a plugin cannot take the switch's id away from the package",
  );
});
