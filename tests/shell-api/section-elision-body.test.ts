/**
 * The rail body a section paints once its own list outgrows the rows it draws — the reported defect.
 *
 * The user's words, verbatim:
 *
 * > como ves sale que hay 5 ODD pero no se ve ninguno y esta desplegado, no me habia pasado antes,
 * > nose si es un bug por la extension o que fueran muchos odd en la sesion u otro bug de pintado.
 * > porque em sali y reanude sesio y se agu saliendo 5 ODD pero si verse ninguno en la sidebar,
 * > asi que no fue algo temportal o puntual
 *
 * What was measured, and what this file pins: the `ODD` section's fifth row — the inert `N more`
 * line — carried `onClick: null`, and a section row's `onClick` is a function or an ABSENT key,
 * never `null` (`./section-panel.ts`'s `checkSectionRow`, `docs/shell-api/contract.md` §"rows"). One
 * bad row fails the WHOLE body (`readBody` → `checkSectionRows`), so from five ODDs up the section
 * painted its heading and its count and not one row — and it stayed that way across folds, repaints
 * and session resumes, because every frame re-read the same rejected body. Four ODDs or fewer paint
 * no elision row, which is why it never happened before the list grew.
 *
 * The assertion is the effect a human sees: the contribution the host slices into a card carries the
 * body rows, and the renderer records no failure. It deliberately does NOT assert the row's internal
 * shape — a future inert row that omits the key another way must keep passing.
 *
 * What is REAL here: this package's own `createOddRailSection` (`lib/odd/odd-rail-section.ts`), the shell
 * API's `registerSection`, and the section renderer the host calls every frame
 * (`buildSectionContribution`). Only the theme and the seam's data are modelled.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { registerSection, resetSectionsForTests } from "../../lib/shell-api/bus.ts";
import { resetSectionPanelForTests } from "../../lib/shell-api/section-panel.ts";
import {
  buildSectionContribution,
  getSectionFailures,
  resetSectionFailuresForTests,
} from "../../lib/shell-api/sidebar-render.ts";
import { RAIL_PARTS } from "../../lib/shell-api/types.ts";
import type { SectionContext, SidebarSection } from "../../lib/shell-api/types.ts";

/**
 * `lib/odd/odd-rail-section.ts` is CommonJS (`module.exports`), so it is reached here the way the
 * package's own ES modules reach a CJS one, typed with the members this suite drives.
 */
interface OddRailSectionModule {
  createOddRailSection: (options: { load: () => Promise<unknown[]> }) => {
    refresh: () => Promise<unknown>;
    section: SidebarSection;
  };
}

const { createOddRailSection } = createRequire(import.meta.url)(
  "../../lib/odd/odd-rail-section.ts",
) as OddRailSectionModule;

/** The width the host hands the rail, and the part the `ODD` section is placed after (S1). */
const RAIL_WIDTH = 50;
const AGENTS_RAIL = { part: "agents" as const, painted: RAIL_PARTS };
/** Every ANSI run dropped: what the host measures and what a human reads. */
const stripAnsi = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, "");

/** The smallest theme the renderer accepts: roles and bold, no colour. */
const theme = { fg: (_role: string, text: string) => text, bold: (text: string) => text };

/**
 * One frame of the `ODD` card over `count` documents, exactly as the host asks for it: the section
 * registered through the public API, its one read settled, and the contribution built at rail width.
 */
async function buildOddCard(count: number): Promise<{
  rows: string[];
  groups: Array<{ start: number; end: number }>;
  failures: string[];
}> {
  resetSectionsForTests();
  resetSectionFailuresForTests();
  resetSectionPanelForTests();

  const items = Array.from({ length: count }, (_, index) => ({
    name: `odd-${index + 1}`,
    docPath: `/repo/odd/tasks/odd-${index + 1}.md`,
    checkoutRoot: "/repo",
    checkoutName: "main",
    mtimeMs: 5000 - index,
  }));
  const handle = createOddRailSection({ load: async () => items });
  await handle.refresh();
  // `defaultVisible` is off for this card, which is the host's own choice per session and not what
  // this test is about: the registered section is the same one, shown.
  registerSection({ ...handle.section, defaultVisible: true });

  const configHome = process.env.GENTLE_PI_CONFIG_HOME ?? "";
  const ctx: SectionContext = { theme, configHome };
  const built = buildSectionContribution(RAIL_WIDTH, ctx, AGENTS_RAIL);
  assert.ok(built?.after !== undefined, "the card is placed after AGENTS, so it contributes rows");
  return {
    rows: built.after.lines.map(stripAnsi),
    groups: built.after.groups,
    failures: getSectionFailures().map((entry) => `${entry.phase}: ${entry.message}`),
  };
}

test("four ODDs paint four body rows and no elision row (unchanged behaviour)", async () => {
  const card = await buildOddCard(4);
  assert.deepEqual(card.failures, [], "nothing about this card is rejected");
  assert.equal(card.rows.length, 5, "one heading and four rows");
  assert.ok(card.rows[0]?.includes("4 odd"), "the heading carries the count");
  for (const name of ["odd-1", "odd-2", "odd-3", "odd-4"]) {
    assert.equal(card.rows.some((row) => row.includes(name)), true, `${name} is painted`);
  }
  assert.deepEqual(card.groups, [{ start: 0, end: 5 }], "one card covers the heading and every row");
});

test("five ODDs paint four rows plus the elision row, and the body is never dropped as a whole", async () => {
  const card = await buildOddCard(5);
  assert.deepEqual(
    card.failures,
    [],
    "no row of the body is rejected: one rejected row used to cost every row",
  );
  assert.equal(card.rows.length, 6, "one heading, four rows and the elision row");
  assert.ok(card.rows[0]?.includes("5 odd"), "the heading still carries the total, not what is drawn");
  for (const name of ["odd-1", "odd-2", "odd-3", "odd-4"]) {
    assert.equal(card.rows.some((row) => row.includes(name)), true, `${name} is painted`);
  }
  assert.equal(card.rows[5]?.includes("1 more"), true, "the fifth body row counts what is left out");
  assert.deepEqual(
    card.groups,
    [{ start: 0, end: 6 }],
    "one card covers the heading and every body row: the host slices exactly this range",
  );
});

test("a card keeps its whole body at the widest list, not just its heading", async () => {
  const card = await buildOddCard(32);
  assert.deepEqual(card.failures, []);
  assert.equal(card.rows.length, 6, "however many ODDs there are, the body stays five rows");
  assert.equal(card.rows[5]?.includes("28 more"), true, "N is the total beyond the four");
  assert.deepEqual(card.groups, [{ start: 0, end: 6 }]);
});
