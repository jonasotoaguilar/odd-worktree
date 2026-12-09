/**
 * The row-name shape (N7–N9): one vocabulary, enforced instead of trusted.
 *
 * A row name is what a user reads where a setting line's name goes — an entry provider's
 * `choice.setting`, or the label of the row that provider, a section or a card style contributes.
 * The host names its own rows in one to three plain words (`Card style`, `stats`); the example read
 * `Bash card → Bash rendering`, a breadcrumb with an arrow and a repeated qualifier. Third instance
 * of one class of defect, so the rule lives in one place and BOTH boundaries apply it: a
 * registration (section, card style) and a menu build (provider rows).
 *
 * These tests pin the rule itself, the rejection everywhere it can happen, the derived names that
 * can therefore never violate it, and the example's corrected row. They also pin that nothing is
 * rewritten: the offending string is reported verbatim and the row is simply absent.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { publishShellApi, resetShellApiForTests } from "../../lib/shell-api/api.ts";
import { armShellApi } from "../../lib/shell-api/arm.ts";
import {
  registerCardStyle,
  registerRows,
  resetBusForTests,
  resetCardStylesForTests,
  resetSectionsForTests,
  snapshotCardStyles,
} from "../../lib/shell-api/bus.ts";
import { installCardStyleRows } from "../../lib/shell-api/card-style-rows.ts";
import { HOST_CARD_STYLE_SETTING } from "../../lib/shell-api/card-style-line.ts";
import { disableCaptureBackend, resetCaptureStateForTests } from "../../lib/shell-api/capture.ts";
import { resetHookStateForTests } from "../../lib/shell-api/hook.ts";
import { resetNoticesForTests } from "../../lib/shell-api/notices.ts";
import {
  cardStyleRowLabelText,
  sectionRowLabelText,
  sectionRowLabels,
} from "../../lib/shell-api/row-labels.ts";
import {
  MAX_ROW_NAME_WORDS,
  ROW_NAME_MARKS,
  getRowNameRejections,
  resetRowNameRejectionsForTests,
  rowNameProblem,
} from "../../lib/shell-api/row-names.ts";
import { getLastRowBuild, resetRowBuildStateForTests } from "../../lib/shell-api/rows.ts";
import { installSectionRows } from "../../lib/shell-api/sections-rows.ts";
import { resetStoreStateForTests } from "../../lib/shell-api/store.ts";
import { registerToolDesign, resetToolDesignsForTests } from "../../lib/shell-api/tool-designs.ts";
import {
  installToolDesignRows,
  resetToolDesignRowStateForTests,
} from "../../lib/shell-api/tool-design-rows.ts";
import type { CardFrame, CustomizeRow, SidebarSection } from "../../lib/shell-api/types.ts";
import { createFakeHost, type FakeHost } from "./fake-host.ts";

const MARK_RULE =
  'a row name is one to three plain words with no arrow, colon, dot, pipe, slash or bracket';
const WORD_RULE = "a row name is one to three plain words";

let configHome: string;
let previousConfigHome: string | undefined;

test.before(() => {
  configHome = mkdtempSync(join(tmpdir(), "gsb-row-names-"));
  previousConfigHome = process.env.GENTLE_PI_CONFIG_HOME;
  process.env.GENTLE_PI_CONFIG_HOME = configHome;
});

test.after(() => {
  if (previousConfigHome === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
  else process.env.GENTLE_PI_CONFIG_HOME = previousConfigHome;
  rmSync(configHome, { recursive: true, force: true });
});

test.beforeEach(() => {
  rmSync(join(configHome, "gentle-shell-bridge"), { recursive: true, force: true });
  resetShellApiForTests();
  resetBusForTests();
  resetSectionsForTests();
  resetCardStylesForTests();
  resetRowNameRejectionsForTests();
  resetCaptureStateForTests();
  resetHookStateForTests();
  resetRowBuildStateForTests();
  resetNoticesForTests();
  resetStoreStateForTests();
  resetToolDesignsForTests();
  resetToolDesignRowStateForTests();
  disableCaptureBackend();
});

const frame = (): CardFrame => ({
  top: (ctx) => "▛".repeat(ctx.width),
  line: (ctx) => ctx.text,
  bottom: (ctx) => "▙".repeat(ctx.width),
});

const section = (id: string, extra: Partial<SidebarSection> = {}): SidebarSection => ({
  id,
  title: id.toUpperCase(),
  lines: () => [`body ${id}`],
  ...extra,
});

const menuHost = (): FakeHost => {
  const host = createFakeHost();
  armShellApi(host.ui);
  return host;
};

const sectionsHost = (): FakeHost => {
  installSectionRows();
  return menuHost();
};

const rowsOfLastBuild = (providerId: string): CustomizeRow[] =>
  getLastRowBuild()?.find((record) => record.providerId === providerId)?.rows ?? [];

/** A provider's toggle: two consecutive rows sharing the line name. */
const toggle = (setting: string, label: string, values: [string, string]): CustomizeRow[] =>
  values.map((value) => ({
    category: "Cards",
    label,
    choice: { setting, value, current: () => value === values[0] },
    preview: () => ({ title: "Loon row", sample: "what this row reads" }),
    action: () => {},
  }));

// ---------------------------------------------------------------------------------------------
// The rule: each mark, and the word limit (N7)
// ---------------------------------------------------------------------------------------------

test("every structural mark is rejected, named in the reason with the rule it broke", () => {
  // The list is the documented one: an arrow, a colon, a dot, a pipe, a slash, a bracket. Each is
  // checked inside an otherwise valid two-word name, so the mark is the only reason.
  const expected = new Map<string, string>();
  for (const mark of [
    "→", "←", "↑", "↓",
    ":", ".", "|", "/", "\\",
    "[", "]", "(", ")", "{", "}",
  ]) {
    expected.set(mark, `it contains ${JSON.stringify(mark)}; ${MARK_RULE}`);
  }

  for (const [mark, reason] of expected) {
    assert.ok(ROW_NAME_MARKS.includes(mark), `${mark} is part of the documented mark list`);
    assert.deepEqual(
      rowNameProblem(`Bash ${mark} rendering`),
      { rule: "mark", reason },
      `a name carrying ${mark} is rejected`,
    );
  }

  // The observed bad names, verbatim.
  assert.deepEqual(rowNameProblem("Bash card → Bash rendering"), {
    rule: "mark",
    reason: `it contains "→"; ${MARK_RULE}`,
  });
  assert.deepEqual(rowNameProblem("Bash card: rendering"), {
    rule: "mark",
    reason: `it contains ":"; ${MARK_RULE}`,
  });
});

test("a name is one to three plain words, and the limit is exact", () => {
  assert.equal(rowNameProblem("Bash rendering"), undefined);
  assert.equal(rowNameProblem("Bash"), undefined, "one word is a row name");
  assert.equal(rowNameProblem("Bash card rendering"), undefined, "three words are the limit");
  assert.equal(rowNameProblem("  Bash   rendering  "), undefined, "runs of spaces are not words");

  assert.deepEqual(rowNameProblem("Bash card rendering extra"), {
    rule: "words",
    reason: `it has 4 words; ${WORD_RULE}`,
  });
  assert.deepEqual(rowNameProblem(""), {
    rule: "words",
    reason: `it has 0 words; ${WORD_RULE}`,
  });
  assert.deepEqual(rowNameProblem("   "), {
    rule: "words",
    reason: `it has 0 words; ${WORD_RULE}`,
  });
  assert.equal(MAX_ROW_NAME_WORDS, 3, "the documented limit");
});

// ---------------------------------------------------------------------------------------------
// An entry provider's line name and row label (N8)
// ---------------------------------------------------------------------------------------------

test("a provider's row label with a colon is rejected, and its siblings still render", () => {
  const providerId = "loon.banner-source";
  registerRows({
    id: providerId,
    category: "Cards",
    rows: () => [
      ...toggle("Loon banner source", "Loon: banner source", ["activity", "output"]),
      ...toggle("Loon banner count", "Loon banner count", ["one", "two"]),
    ],
  });
  const host = menuHost();

  host.buildMenu();

  assert.deepEqual(
    host.toggleLines(),
    ["Loon banner count ● one ○ two"],
    "only the rejected line is absent; the provider's good rows are untouched",
  );
  assert.equal(
    host.liveRows().some((row) => row.choice?.setting === "Loon banner source"),
    false,
  );
  assert.deepEqual(
    rowsOfLastBuild(providerId).map((row) => row.choice?.setting),
    ["Loon banner count", "Loon banner count"],
    "the effective set holds the good rows only",
  );
  assert.deepEqual(getRowNameRejections(), [
    {
      surface: "rows",
      id: providerId,
      field: "row label",
      value: "Loon: banner source",
      rule: "mark",
      reason: `it contains ":"; ${MARK_RULE}`,
    },
  ]);
});

test("a provider line name over the word limit is rejected with the count", () => {
  const providerId = "loon.verbose";
  registerRows({
    id: providerId,
    category: "Cards",
    rows: () => toggle("Loon banner source activity", "Loon banner", ["on", "off"]),
  });
  const host = menuHost();

  host.buildMenu();

  assert.deepEqual(host.toggleLines(), []);
  assert.deepEqual(getRowNameRejections(), [
    {
      surface: "rows",
      id: providerId,
      field: "line name",
      value: "Loon banner source activity",
      rule: "words",
      reason: `it has 4 words; ${WORD_RULE}`,
    },
  ]);
});

// ---------------------------------------------------------------------------------------------
// The required preview (S7)
// ---------------------------------------------------------------------------------------------
//
// A row the menu cannot preview is a value nobody can judge before choosing it, so it is not
// offered. The drop shares the row-name record, because a reader of the diagnostics record should
// find every refused row in one list instead of learning a second report.

const PREVIEW_RULE =
  "a plugin row must carry a preview(): { title, sample } so /gentle:customize shows what the value does instead of a placeholder";

test("S7: a row without a preview is dropped, its siblings stay, and the record names it", () => {
  const providerId = "loon.no-preview";
  registerRows({
    id: providerId,
    category: "Cards",
    rows: () => [
      { category: "Cards", label: "Loon first", action: () => {} },
      {
        category: "Cards",
        label: "Loon second",
        preview: () => ({ title: "Loon second", sample: "Loon second: what this row does" }),
        action: () => {},
      },
    ] as CustomizeRow[],
  });
  const host = menuHost();

  host.buildMenu();

  assert.deepEqual(
    host.rendered().filter((label) => label.startsWith("Loon")),
    ["Loon second"],
    "only the row without a preview is absent; its sibling still reaches the menu",
  );
  assert.deepEqual(
    rowsOfLastBuild(providerId).map((row) => row.label),
    ["Loon second"],
    "the effective set holds the previewable row only",
  );
  assert.deepEqual(getRowNameRejections(), [
    {
      surface: "rows",
      id: providerId,
      field: "preview",
      value: "undefined",
      rule: "preview",
      reason: `it carries no preview function; ${PREVIEW_RULE}`,
    },
  ]);
});

test("S7: a preview that throws keeps its row, and a fixed row clears the record", () => {
  const providerId = "loon.throwing-preview";
  let throwing = true;
  registerRows({
    id: providerId,
    category: "Cards",
    rows: () => [
      {
        category: "Cards",
        label: "Loon drawn",
        preview: () => {
          if (throwing) throw new Error("preview exploded");
          return { title: "Loon drawn", sample: "Loon drawn: what this row does" };
        },
        action: () => {},
      },
    ],
  });
  const host = menuHost();

  host.buildMenu();
  assert.deepEqual(
    host.rendered().filter((label) => label === "Loon drawn"),
    ["Loon drawn"],
    "a throwing preview is a different failure: the row is still offered",
  );
  assert.deepEqual(getRowNameRejections(), [], "and nothing is refused");

  // The same row, now without a preview at all, is dropped and reported; the next build that has one
  // again forgets the record, so the report describes the current state.
  const row = {
    category: "Cards",
    label: "Loon drawn",
    action: () => {},
  } as unknown as CustomizeRow;
  resetBusForTests();
  registerRows({ id: providerId, category: "Cards", rows: () => [row] });
  const second = menuHost();
  second.buildMenu();
  assert.deepEqual(second.rendered().filter((label) => label === "Loon drawn"), []);
  assert.equal(getRowNameRejections()[0]?.field, "preview");

  resetBusForTests();
  throwing = false;
  registerRows({
    id: providerId,
    category: "Cards",
    rows: () => [
      {
        category: "Cards",
        label: "Loon drawn",
        preview: () => ({ title: "Loon drawn", sample: "Loon drawn: what this row does" }),
        action: () => {},
      },
    ],
  });
  const third = menuHost();
  third.buildMenu();
  assert.deepEqual(third.rendered().filter((label) => label === "Loon drawn"), ["Loon drawn"]);
  assert.deepEqual(getRowNameRejections(), [], "a conforming build clears the stale record");
});

// ---------------------------------------------------------------------------------------------
// Sections and card styles (N8)
// ---------------------------------------------------------------------------------------------

test("a card style whose rowLabel breaks the shape is not registered and never reaches the line", () => {
  registerCardStyle({
    id: "loon.cute",
    label: "cute",
    rowLabel: "Cute → card",
    frame: frame(),
  });

  assert.deepEqual(snapshotCardStyles(), [], "a rejected style is never stored");
  installCardStyleRows();
  const host = createFakeHost({
    rows: [
      { category: "Cards", label: "Card bash: builtin", preview: () => ({ title: "Card bash: builtin", sample: `${"Card bash: builtin"}: what this row reads` }), action: () => {} },
      { category: "Cards", label: "Card output: builtin", preview: () => ({ title: "Card output: builtin", sample: `${"Card output: builtin"}: what this row reads` }), action: () => {} },
      {
        category: "Cards",
        label: () => "Card style: neon",
        choice: { setting: HOST_CARD_STYLE_SETTING, value: "neon", current: () => false },
        preview: () => ({ title: "Card style: neon", sample: `${"Card style: neon"}: what this row reads` }),
        action: async () => {},
      },
      {
        category: "Cards",
        label: () => "Card style: float",
        choice: { setting: HOST_CARD_STYLE_SETTING, value: "float", current: () => true },
        preview: () => ({ title: "Card style: float", sample: `${"Card style: float"}: what this row reads` }),
        action: async () => {},
      },
    ],
  });
  armShellApi(host.ui);
  host.buildMenu();

  assert.deepEqual(host.toggleLines(), ["Card style ○ neon ● float"], "the host's line is unchanged");
  assert.deepEqual(getRowNameRejections(), [
    {
      surface: "card style",
      id: "loon.cute",
      field: "row label",
      value: "Cute → card",
      rule: "mark",
      reason: `it contains "→"; ${MARK_RULE}`,
    },
  ]);
});

// ---------------------------------------------------------------------------------------------
// Derivation can never produce a rejected value (N8)
// ---------------------------------------------------------------------------------------------

test("a derived row label always conforms: marks become word breaks, long titles are clamped", () => {
  const derived = [
    sectionRowLabelText({ title: "BASH CARD → STATUS" }),
    sectionRowLabelText({ title: "MUSIC PLAYER NOW PLAYING TODAY" }),
    sectionRowLabelText({ title: "···" }),
    cardStyleRowLabelText({ label: "Cute → card | frame" }),
    cardStyleRowLabelText({ label: "a very long style label with many words" }),
    cardStyleRowLabelText({ label: "···" }),
  ];

  for (const name of derived) {
    assert.equal(rowNameProblem(name), undefined, `${JSON.stringify(name)} must conform`);
  }
  assert.deepEqual(derived, [
    "bash card status",
    "music player now",
    "section",
    "cute card frame",
    "a very long",
    "card style",
  ]);
});

test("a collision suffix keeps a derived name inside the word limit", () => {
  const labels = sectionRowLabels([
    section("loon.one", { title: "MUSIC PLAYER NOW PLAYING" }),
    section("loon.two", { title: "MUSIC PLAYER NOW PLAYING AGAIN" }),
  ]);

  assert.deepEqual(
    labels.map((entry) => [entry.label, entry.collision]),
    [
      ["music player now", undefined],
      ["music player 2", "music player now"],
    ],
    "the ordinal replaces the base's last word instead of growing the name",
  );
  for (const entry of labels) {
    assert.equal(rowNameProblem(entry.label), undefined, `${entry.label} must conform`);
  }
});

test("PRESERVE: a conforming provider row renders exactly as before", () => {
  registerRows({
    id: "loon.banner-source",
    category: "Cards",
    rows: () => toggle("Loon banner source", "Loon banner source", ["activity", "output"]),
  });
  const host = menuHost();

  host.buildMenu();

  assert.deepEqual(host.toggleLines(), ["Loon banner source ● activity ○ output"]);
  assert.equal(
    host.rendered().includes("Loon banner source"),
    true,
    "the row label is carried through unchanged",
  );
  assert.deepEqual(getRowNameRejections(), [], "a conforming row records nothing");
});

// ---------------------------------------------------------------------------------------------
// A tool design's line (N7, N9)
// ---------------------------------------------------------------------------------------------
//
// A design is declared per TOOL name, so its line's name is derived from that name, led by the noun
// the host's own Cards lines use (`Card style`, `Card content`, so `Card bash`) — never from the
// plugin's module path and never from the design's id. A design's `label` is a VALUE on the line,
// not a row name, so the shape rule applies to the line and the tool name is what satisfies it. The
// worked example used to contribute a `Bash rendering` provider row; it contributes a design now,
// and this fixture pins the naming rule the bus owns.

test("a design's line is named from its tool, and no id reaches a row", () => {
  registerToolDesign({
    tool: "bash",
    id: "loon.bash-heading",
    label: "bash heading",
    preview: () => ({ title: "Cards · bash heading", sample: "bash ls -la" }),
    apply: (lines) => [...lines],
  });
  installToolDesignRows();
  const host = menuHost();

  host.buildMenu();

  assert.ok(
    host.toggleLines().includes("Card bash ● default ○ bash heading"),
    `the design's line is \`Card <tool>\`: ${host.toggleLines().join(" | ")}`,
  );
  for (const line of host.toggleLines()) {
    const setting = line.split(" ")[0] ?? "";
    assert.equal(rowNameProblem(setting), undefined, `${setting} must conform`);
  }

  const visible = [...host.rendered(), ...host.toggleLines()].join("\n");
  assert.equal(/loon\./u.test(visible), false, "the registration id never reaches a row");
  assert.equal(/bash-card\./u.test(visible), false, "no dotted id reaches a row");
  assert.equal(visible.includes("Bash design →"), false, "no arrow form survives");
  assert.deepEqual(getRowNameRejections(), [], "the derived line name is accepted");
});
