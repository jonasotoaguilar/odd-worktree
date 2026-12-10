/**
 * The rail map appears AFTER Pi mounts the shell API's widget (S1, S6).
 *
 * Pi hands a `tui` to an extension in exactly one place: the component factory passed to
 * `ctx.ui.setWidget` (`docs/extensions.md`). The shell API arms its rail interception from inside
 * that factory — and on a real pi 1.9.0 session the factory runs BEFORE gentle-shell's own rail
 * parts have published `terminal[STATE]`:
 *
 * | measured on pi 1.9.0, 140x45, gentle-shell 5.2.1              | observation |
 * | ------------------------------------------------------------- | ----------- |
 * | `sidebarState` at the moment the factory ran                   | absent      |
 * | `getSidebarDiagnostics().lastOutcome` after `session_start`    | `no-sidebar-state` |
 * | host map later in the same session                             | `agents`, `footer`, `jobs`, `header`, `statusbar` |
 * | calls on the widget component that factory returned            | `render(width)` during the first frames only (2 in 20 s) |
 *
 * So the first attempt legitimately finds no map, and the sections used to stay unwired for the
 * whole session: `interceptedMaps: 0` even though `GITHUB` and `ODD` were registered, visible in
 * the stored selection, and the rail was painting `AGENTS` / `INTEGRATIONS`.
 *
 * This file drives that order through the fake host and asserts the PAINTED rail — the framed
 * cards the layout draws, headers included — because "the section is registered" was true the
 * whole time and proves nothing.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { registerSection, resetBusForTests, resetSectionsForTests } from "../../lib/shell-api/bus.ts";
import shellApiExtension, { armSidebar } from "../../lib/shell-api/extension.ts";
import { resetRepaintForTests, setRepaintHost } from "../../lib/shell-api/repaint.ts";
import { resetSectionPanelForTests } from "../../lib/shell-api/section-panel.ts";
import { resetSectionPointerForTests } from "../../lib/shell-api/section-pointer.ts";
import {
  disableSidebarBackend,
  getSidebarDiagnostics,
  resetSidebarStateForTests,
} from "../../lib/shell-api/sidebar.ts";
import { resetSectionFailuresForTests } from "../../lib/shell-api/sidebar-render.ts";
import { resetStoreStateForTests } from "../../lib/shell-api/store.ts";
import { setSectionVisible } from "../../lib/shell-api/visibility.ts";
import type { SidebarSection } from "../../lib/shell-api/types.ts";
import {
  cardBody,
  cardTitles,
  fakeTui,
  registerNativeFooter,
  registerNativeRail,
  renderSidebar,
  resetSidebar,
  type Rail,
} from "./fake-sidebar.ts";

let configHome: string;
let previousConfigHome: string | undefined;

test.before(() => {
  configHome = mkdtempSync(join(tmpdir(), "gsb-late-rail-"));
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
  resetBusForTests();
  resetSectionsForTests();
  resetSidebar();
  resetSidebarStateForTests();
  resetSectionFailuresForTests();
  resetSectionPanelForTests();
  resetSectionPointerForTests();
  resetRepaintForTests();
  resetStoreStateForTests();
  disableSidebarBackend();
  setRepaintHost(undefined);
});

/** A native part the way the host registers one: one card, its first row the heading. */
function nativePart(title: string): Rail {
  const lines = [`▾ ${title}`, `${title} row`];
  return {
    render: () => [...lines],
    cardGroups: () => ({ groups: [{ start: 0, end: lines.length }] }),
    digest: () => `${title}:native`,
  };
}

/** The theme Pi hands a widget factory; only the roles the section header paints are needed. */
function fakeTheme(): { fg(role: string, text: string): string; bold(text: string): string } {
  return {
    fg: (_role, text) => text,
    bold: (text) => text,
  };
}

/** The two sections this package registers, with the ids, titles and placements it registers. */
const GITHUB: SidebarSection = {
  id: "odd-worktree.issues",
  title: "GITHUB",
  defaultVisible: false,
  placement: "end",
  lines: () => ["#1 open issue"],
};

const ODD: SidebarSection = {
  id: "odd-worktree.odd-rail",
  title: "ODD",
  defaultVisible: false,
  placement: { after: "agents" },
  lines: () => ["T3 the rail paints"],
};

/**
 * Pi's own lifecycle for `ctx.ui.setWidget`: the factory runs when the TUI mounts the widget (which,
 * measured, happens before the host's rail map exists) and the component it returns is rendered on
 * its own schedule, not once per retry. `frame()` is one of those frames, followed by the layout
 * painting the rail; a test that never calls it proves the wiring does not depend on one.
 */
function mountShellApiWidget(): { frame(width?: number): string[] } {
  const mounted: Array<{ render(width: number): string[] }> = [];
  const ui = {
    setWidget(_key: string, factory: (tui: unknown, theme?: unknown) => unknown): void {
      mounted.push(factory(fakeTui(), fakeTheme()) as { render(width: number): string[] });
    },
  };
  armSidebar(ui);
  return {
    frame(width = 40): string[] {
      for (const widget of mounted) widget.render(width);
      return renderSidebar(width);
    },
  };
}

/** What the user's stored selection says: both sections are ON (`bridge-sections.json`). */
function selectBothSections(): void {
  registerSection(GITHUB);
  registerSection(ODD);
  setSectionVisible(GITHUB.id, true);
  setSectionVisible(ODD.id, true);
}

/** The host's own parts, registered after the widget was mounted. */
function hostPaintsItsParts(): void {
  registerNativeRail("agents", nativePart("AGENTS"));
  registerNativeFooter(nativePart("FOOTER"));
}

// ---------------------------------------------------------------------------------------------
// S1 — the host publishes its rail map after the factory ran.
// ---------------------------------------------------------------------------------------------

test("GITHUB and ODD paint when the host publishes its rail map after Pi mounted the widget", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  selectBothSections();
  // Pi mounts the widget FIRST: at this point the host has published no `terminal[STATE]`.
  mountShellApiWidget();
  assert.equal(getSidebarDiagnostics().interceptedMaps, 0, "nothing to intercept yet");
  assert.equal(getSidebarDiagnostics().lastOutcome, "no-sidebar-state", "the cause is recorded");

  // The host's own parts register afterwards, which is when the map appears.
  hostPaintsItsParts();
  assert.deepEqual(cardTitles(), ["AGENTS", "FOOTER"], "not wired, so nothing of ours is painted");

  // The retry the factory left behind is what notices the map.
  t.mock.timers.tick(200);

  const rows = renderSidebar();
  assert.deepEqual(cardTitles(), ["AGENTS", "ODD", "FOOTER", "GITHUB"], "the painted rail");
  assert.ok(
    rows.some((row) => row.includes("ODD")),
    `the ODD card is framed in the rail:\n${rows.join("\n")}`,
  );
  assert.ok(
    rows.some((row) => row.includes("GITHUB")),
    `the GITHUB card is framed in the rail:\n${rows.join("\n")}`,
  );
  assert.deepEqual(cardBody("GITHUB"), ["#1 open issue"], "and its rows are the section's own");
  assert.deepEqual(cardBody("ODD"), ["T3 the rail paints"]);
  assert.equal(getSidebarDiagnostics().interceptedMaps, 1, "one rail map, wired late instead of never");
});

test("the late wiring needs no frame: the widget's render is not a reliable trigger", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  selectBothSections();
  mountShellApiWidget();
  hostPaintsItsParts();

  // No `frame()` call at all — measured, this widget is rendered only during the first frames,
  // while the host map arrives after them.
  t.mock.timers.tick(200);

  assert.deepEqual(cardTitles(), ["AGENTS", "ODD", "FOOTER", "GITHUB"]);
});

test("the retry stops once the rail is wired", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  selectBothSections();
  mountShellApiWidget();
  hostPaintsItsParts();

  t.mock.timers.tick(200);
  assert.equal(getSidebarDiagnostics().lastOutcome, "intercepted");

  // Another 50 ticks: a retry that kept running would attempt again and record `already-intercepted`.
  t.mock.timers.tick(5000);
  assert.equal(getSidebarDiagnostics().lastOutcome, "intercepted", "wired once, never re-attempted");
  assert.deepEqual(cardTitles(), ["AGENTS", "ODD", "FOOTER", "GITHUB"], "and nothing double-wrapped");
});

// ---------------------------------------------------------------------------------------------
// PRESERVE — the order the host used before still wires on the first attempt, with no retry.
// ---------------------------------------------------------------------------------------------

test("a rail map that already exists is wired when the factory runs, as before", () => {
  selectBothSections();
  hostPaintsItsParts();

  mountShellApiWidget();

  assert.equal(getSidebarDiagnostics().interceptedMaps, 1);
  assert.equal(getSidebarDiagnostics().lastOutcome, "intercepted", "first attempt, no retry needed");
  assert.deepEqual(cardTitles(), ["AGENTS", "ODD", "FOOTER", "GITHUB"], "painted without any frame");
});

// ---------------------------------------------------------------------------------------------
// A retry belongs to the session that armed it: shutdown and a re-arm both end it.
// ---------------------------------------------------------------------------------------------

/** A tui whose every property read is counted, so a retry still holding it is visible. */
function countedTui(): { tui: ReturnType<typeof fakeTui>; reads: () => number } {
  let reads = 0;
  const tui = new Proxy(fakeTui(), {
    get(target, key, receiver) {
      reads += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  return { tui, reads: () => reads };
}

function mountWith(tui: unknown): void {
  armSidebar({
    setWidget(_key: string, factory: (tui: unknown, theme?: unknown) => unknown): void {
      factory(tui, fakeTheme());
    },
  });
}

test("a session that shut down leaves no retry behind to wire a rail it no longer owns", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const handlers: Record<string, (event: unknown, ctx: unknown) => void> = {};
  shellApiExtension({
    on(event: string, handler: (event: unknown, ctx: unknown) => void): void {
      handlers[event] = handler;
    },
  } as never);
  const old = countedTui();
  mountWith(old.tui);
  assert.equal(getSidebarDiagnostics().lastOutcome, "no-sidebar-state");

  handlers.session_shutdown?.({}, {});
  const readsAtShutdown = old.reads();
  hostPaintsItsParts();
  t.mock.timers.tick(5000);

  assert.equal(old.reads(), readsAtShutdown, "the old session's tui is never read again");
  assert.equal(getSidebarDiagnostics().interceptedMaps, 0, "nothing was wired on behalf of a dead session");
  assert.equal(getSidebarDiagnostics().lastOutcome, "no-sidebar-state", "and the diagnostics were not rewritten");
});

test("arming again ends the previous session's retry before it can read its tui", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const old = countedTui();
  mountWith(old.tui);
  mountWith(fakeTui());
  const readsAtReplacement = old.reads();

  hostPaintsItsParts();
  t.mock.timers.tick(5000);

  assert.equal(old.reads(), readsAtReplacement, "the replaced session's tui is never read again");
  assert.equal(getSidebarDiagnostics().lastOutcome, "intercepted");
  assert.equal(getSidebarDiagnostics().interceptedMaps, 1);
});

test("a widget the session replaced cannot wire the rail from its own render", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const old = countedTui();
  const mounted: Array<{ render(width: number): string[] }> = [];
  armSidebar({
    setWidget(_key: string, factory: (tui: unknown, theme?: unknown) => unknown): void {
      mounted.push(factory(old.tui, fakeTheme()) as { render(width: number): string[] });
    },
  });
  mountWith(fakeTui());
  const readsAtReplacement = old.reads();

  hostPaintsItsParts();
  mounted[0]?.render(40);

  assert.equal(old.reads(), readsAtReplacement, "the replaced widget never reads its tui again");
});
