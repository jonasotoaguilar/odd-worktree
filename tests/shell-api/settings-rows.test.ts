/**
 * The rows the package's OWN panel draws (`settingsPanelRows`) — and the one row that must never reach
 * the host's Customize: the `Card style` switch.
 *
 * The switch is the only value this package offers that the host also owns, so it is the only one that
 * could be contributed twice: once to the host's own menu and once to this panel. It is a pure builder
 * here, its provider is never registered on the bus, and this suite proves both halves — the panel
 * holds it, and the snapshot plus `buildRows()` (what the host calls) hold no trace of it.
 *
 * The rows are read and the panel is driven headlessly: every case owns a scratch
 * `GENTLE_PI_CONFIG_HOME` and restores the host's card-style slot, so no case reads the real user's
 * preference or decides another case's style.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  registerRows,
  resetBusForTests,
  resetCardStylesForTests,
  resetSectionsForTests,
  snapshotProviders,
} from "../../lib/shell-api/bus.ts";
import {
  CARD_STYLE_HOST_NOTE,
  CARD_STYLE_SWITCH_ROWS_PROVIDER_ID,
  CARD_STYLE_SWITCH_SETTING,
  resetCardStyleRowStateForTests,
} from "../../lib/shell-api/card-style-rows.ts";
import { resetNoticesForTests, snapshotNotices } from "../../lib/shell-api/notices.ts";
import { resetPluginLinesForTests } from "../../lib/shell-api/plugin-lines.ts";
import { buildRows, createRowContext, resetRowBuildStateForTests } from "../../lib/shell-api/rows.ts";
import { settingsPanelRows } from "../../lib/shell-api/settings-rows.ts";
import { resetStoreStateForTests } from "../../lib/shell-api/store.ts";
import type { CustomizeRow } from "../../lib/shell-api/types.ts";

/**
 * `lib/settings/settings-panel.ts` is CommonJS (`module.exports`), so it is reached here the way the
 * package's own ES modules reach a CJS one, typed with the members this suite drives.
 */
interface SettingsPanelModule {
  createSettingsPanel: (options: { rows: () => CustomizeRow[] }) => {
    render: (width: number) => string[];
    handleInput: (data: unknown) => void;
  };
}

const panel = createRequire(import.meta.url)(
  "../../lib/settings/settings-panel.ts",
) as SettingsPanelModule;

const CARD_STYLE_SLOT = Symbol.for("gentle-pi.card-style");
const CARD_STYLE_DOCUMENT = "card-style.json";
const CARD_STYLE_SCHEMA = "gentle-pi.card-style/v1";

let scratch: string;
const savedConfigHome = process.env.GENTLE_PI_CONFIG_HOME;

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

const documentIn = (home: string): string => join(home, CARD_STYLE_DOCUMENT);

const labelText = (row: CustomizeRow): string => (typeof row.label === "function" ? row.label() : row.label ?? "");

const switchRowsOf = (rows: readonly CustomizeRow[]): CustomizeRow[] =>
  rows.filter((row) => labelText(row).startsWith(CARD_STYLE_SWITCH_SETTING));

test.before(() => {
  scratch = mkdtempSync(join(tmpdir(), "odd-settings-rows-"));
});

test.beforeEach(() => {
  useSlot(undefined);
  resetBusForTests();
  resetSectionsForTests();
  resetCardStylesForTests();
  resetCardStyleRowStateForTests();
  resetRowBuildStateForTests();
  resetNoticesForTests();
  resetPluginLinesForTests();
  resetStoreStateForTests();
});

test.afterEach(() => {
  useSlot(undefined);
  if (savedConfigHome === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
  else process.env.GENTLE_PI_CONFIG_HOME = savedConfigHome;
});

test.after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** One toggle of our own, so the panel has a page that comes from the bus. */
const layoutRows = (): CustomizeRow[] => [
  {
    category: "Layout",
    label: "Loon banner",
    choice: { setting: "Loon banner", value: "activity", applyOnMove: false, current: () => true },
    preview: () => ({ title: "Loon banner", sample: "activity" }),
    action: () => {},
  },
];

// ---------------------------------------------------------------------------------------------
// Pages, and what the host sees
// ---------------------------------------------------------------------------------------------

test("the panel draws the pages on the bus, and the host's Customize gets neither the switch row nor its provider", () => {
  process.env.GENTLE_PI_CONFIG_HOME = freshHome("pages");
  registerRows({ id: "loon.rows", category: "Layout", rows: layoutRows });

  const rows = settingsPanelRows();
  assert.ok(rows.some((row) => row.category === "Layout"), "the bus page is part of the panel");

  const switchRows = rows.filter((row) => row.choice?.setting === CARD_STYLE_SWITCH_SETTING);
  assert.deepEqual(
    switchRows.map((row) => row.choice?.value),
    ["neon", "float"],
    "and the package's own switch is there, without a host, in the host's own value order",
  );

  // The leak this suite exists for: the switch has no provider, so the host never draws it.
  assert.equal(
    snapshotProviders().some((provider) => provider.id === CARD_STYLE_SWITCH_ROWS_PROVIDER_ID),
    false,
    "no provider registers the switch",
  );
  const hostRows = buildRows(createRowContext(undefined)).rows;
  assert.equal(
    hostRows.some((row) => row.choice?.setting === CARD_STYLE_SWITCH_SETTING),
    false,
    "the host's own build holds no switch value",
  );
  assert.equal(
    hostRows.some((row) => labelText(row).startsWith(CARD_STYLE_SWITCH_SETTING)),
    false,
    "and no switch line of any kind",
  );
});

test("the rows are built when they are asked for, so a page registered later is included", () => {
  process.env.GENTLE_PI_CONFIG_HOME = freshHome("later");
  assert.deepEqual(settingsPanelRows().filter((row) => row.category === "Later"), [], "no page yet");

  registerRows({ id: "loon.later", category: "Later", rows: () => layoutRows().map((row) => ({ ...row, category: undefined })) });

  assert.equal(
    settingsPanelRows().filter((row) => row.category === "Later").length,
    1,
    "the page a provider registers after the first build is drawn by the next one",
  );
});

// ---------------------------------------------------------------------------------------------
// With a host: the style is mirrored, read-only
// ---------------------------------------------------------------------------------------------

test("with a host the switch is read-only, and it says where it is changed", () => {
  const home = freshHome("hosted");
  process.env.GENTLE_PI_CONFIG_HOME = home;
  useSlot("neon");

  const rows = switchRowsOf(settingsPanelRows());
  assert.equal(rows.length, 1, "one mirror row, not one per value");
  const mirror = rows[0] as CustomizeRow;
  assert.equal(mirror.choice, undefined, "read-only by shape: there is no choice to step or apply");
  assert.match(labelText(mirror), /^Card style neon$/);
  assert.match(mirror.preview().sample, new RegExp(CARD_STYLE_HOST_NOTE), "and it names where the value is changed");

  const view = panel.createSettingsPanel({ rows: () => settingsPanelRows() });
  const drawn = view.render(80).join("\n");
  assert.match(drawn, /Card style neon/, "the panel draws the host's style");
  assert.equal(/[●○]/.test(drawn), false, "with no value dots: there is no value to pick here");
  assert.match(drawn, new RegExp(CARD_STYLE_HOST_NOTE), "and the panel says where it is changed");

  view.handleInput("\r");
  assert.equal(existsSync(documentIn(home)), false, "applying it writes no document: the host owns the choice");
  assert.ok(
    snapshotNotices().entries.some((notice) => notice.message.includes(CARD_STYLE_HOST_NOTE)),
    "the honest answer is reported instead",
  );
});

// ---------------------------------------------------------------------------------------------
// Without a host: editable, and it writes the document the reader answers from
// ---------------------------------------------------------------------------------------------

test("without a host the switch is editable, and applying it writes the document", () => {
  const home = freshHome("own");
  process.env.GENTLE_PI_CONFIG_HOME = home;

  const view = panel.createSettingsPanel({ rows: () => settingsPanelRows() });
  assert.match(view.render(80).join("\n"), /● float/, "float is what applies with no document");

  view.handleInput("\x1b[D");
  assert.equal(existsSync(documentIn(home)), false, "moving the cursor writes nothing");
  view.handleInput("\r");

  assert.deepEqual(
    JSON.parse(readFileSync(documentIn(home), "utf8")),
    { schema: CARD_STYLE_SCHEMA, style: "neon" },
    "the write is the strict document the reader answers from",
  );
  assert.match(view.render(80).join("\n"), /● neon/, "and the next render shows it, because current() reads live");
});
