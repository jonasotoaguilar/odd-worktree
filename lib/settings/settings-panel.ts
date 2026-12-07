'use strict';
// The package's OWN settings panel: one in-TUI view over the rows the package's providers contribute,
// so every customize page it registers can be drawn with or without a host.
//
// A pure view. Rows go in through `rows()` ONCE, when the panel mounts; `render(width)` turns the
// active page into lines, `handleInput(data)` moves and applies, and `done(null)` closes. Applying a
// value is the host's own path: the focused row's `action(inline)` runs, exactly once, and the next
// frame reads `choice.current()` again — this module never writes a store, a document or a file, and
// it registers nothing.
//
// Two row shapes, the host's: a TOGGLE line is the consecutive run of rows sharing `choice.setting`
// (the `●`/`○` marks and the `›` cursor live on its values), and a BUTTON line is one row that carries
// `action` and no `choice`. `visible()` is honoured here because this view IS a renderer: absent means
// visible, and a throw fails closed. `preview()` is drawn for the focused line; a preview that throws
// loses its own picture and nothing else.
//
// `options.rows` may throw: an unreadable row source draws an empty panel rather than failing the
// command that mounted it.
//
// The row shape read here is `lib/shell-api/types.ts`'s `CustomizeRow`; it is imported as a type only,
// so loading this module loads nothing else.

import type { CustomizeRow, InlineHelpers, RowPreview } from "../shell-api/types.ts";

/** The host's category for a row that names none. */
const DEFAULT_CATEGORY = "Settings";

/** The row budget a panel clamps the host's offer to, like the other panels. */
const PANEL_HEIGHT_MAX = 40;

/** What the default budget is when the host offers none. */
const PANEL_ROWS_DEFAULT = 24;

/** Top rule, title, page strip, key legend, bottom rule. */
const FRAME_ROWS = 5;

const PANEL_TITLE = "odd-worktree settings";
const NO_PAGES_LINE = "no pages";
const ENLARGE_LINE = "odd-worktree settings — enlarge the terminal";
const LEGEND = "↑↓ row · ←→ value · enter apply · tab page · esc close";

/** The raw bytes that answer each key when the host hands over no `matchesKey`; one per key `handleInput` answers. */
const KEY_BYTES: Readonly<Record<string, readonly string[]>> = {
  escape: ["\x1b"],
  "ctrl+c": ["\x03"],
  enter: ["\r", "\n"],
  tab: ["\t"],
  "shift+tab": ["\x1b[Z"],
  up: ["\x1b[A"],
  down: ["\x1b[B"],
  right: ["\x1b[C"],
  left: ["\x1b[D"],
};

interface PanelHelpers {
  visibleWidth?: (text: string) => number;
  truncateToWidth?: (text: string, width: number, ellipsis: string) => string;
  matchesKey?: (data: unknown, name: string) => boolean;
}

interface SettingsPanelOptions {
  /** Every row the panel may draw; called once, when the panel mounts. */
  rows?: () => readonly CustomizeRow[];
  helpers?: PanelHelpers;
  /** The host's own TUI object: the row budget and a repaint are all this panel asks of it. */
  hostTui?: { terminal?: { rows?: number }; requestRender?: () => void };
  /** The host's inline bag, handed to an action untouched. */
  inline?: Partial<InlineHelpers>;
  done?: (value: null) => void;
}

/** One value-bearing line: a toggle's whole run of values, or a button's one row. */
interface LineView {
  setting?: string;
  label: string;
  values: CustomizeRow[];
  button?: CustomizeRow;
}

interface PageView {
  category: string;
  lines: LineView[];
}

interface SettingsPanelState {
  page: number;
  line: number;
  value: number;
  message: string;
  closed: boolean;
}

function stripAnsi(text: string): string {
  return String(text)
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b_[^\x07\x1b]*\x07/g, "");
}

function measure(helpers: PanelHelpers | null, text: string): number {
  try {
    if (helpers !== null && typeof helpers.visibleWidth === "function") {
      const size = Number(helpers.visibleWidth(text));
      if (Number.isFinite(size)) return size;
    }
  } catch {
    // Fall through to the ANSI-stripped codepoint count.
  }
  return [...stripAnsi(text)].length;
}

function fit(helpers: PanelHelpers | null, text: string, width: number): string {
  const clean = String(text).split("\n")[0] ?? "";
  if (measure(helpers, clean) <= width) return clean;
  try {
    if (helpers !== null && typeof helpers.truncateToWidth === "function") {
      const cut = helpers.truncateToWidth(clean, width, "…");
      if (typeof cut === "string") return cut;
    }
  } catch {
    // Fall through to the plain slice.
  }
  const chars = [...stripAnsi(clean)];
  return chars.length > width ? `${chars.slice(0, Math.max(0, width - 1)).join("")}…` : clean;
}

function pad(helpers: PanelHelpers | null, text: string, width: number): string {
  const clipped = fit(helpers, text, width);
  return clipped + " ".repeat(Math.max(0, width - measure(helpers, clipped)));
}

/** The window of rows around the cursor, so the focused line is always on screen. */
function windowOf(count: number, index: number, size: number): { start: number; size: number } {
  if (size <= 0) return { start: 0, size: 0 };
  const width = Math.min(count, size);
  const centered = index - Math.floor(width / 2);
  return { start: Math.min(Math.max(0, centered), Math.max(0, count - width)), size: width };
}

function labelText(row: CustomizeRow): string {
  const label = row.label;
  if (typeof label === "string") return label;
  if (typeof label === "function") {
    try {
      return String(label());
    } catch {
      return "";
    }
  }
  return "";
}

function isVisible(row: CustomizeRow): boolean {
  if (row.visible === undefined) return true;
  try {
    return row.visible();
  } catch {
    return false;
  }
}

function isCurrent(row: CustomizeRow): boolean {
  try {
    return row.choice?.current() === true;
  } catch {
    return false;
  }
}

function oneLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.split("\n")[0]?.trim() ?? "";
}

function isPromiseLike(value: unknown): value is Promise<void> {
  return typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";
}

/** Group the rows into pages by category, coalescing each toggle's values into one line. */
function pagesOf(rows: readonly CustomizeRow[]): PageView[] {
  const byCategory = new Map<string, PageView>();
  const pages: PageView[] = [];
  for (const row of rows) {
    if (!isVisible(row)) continue;
    const category = row.category ?? DEFAULT_CATEGORY;
    let page = byCategory.get(category);
    if (page === undefined) {
      page = { category, lines: [] };
      byCategory.set(category, page);
      pages.push(page);
    }
    const setting = row.choice?.setting;
    const label = labelText(row);
    const previous = page.lines[page.lines.length - 1];
    if (setting !== undefined && previous !== undefined && previous.setting === setting && previous.values.length > 0) {
      previous.values.push(row);
      continue;
    }
    page.lines.push({
      setting,
      label: label === "" ? setting ?? "" : label,
      values: setting === undefined ? [] : [row],
      ...(setting === undefined ? { button: row } : {}),
    });
  }
  return pages.filter((page) => page.lines.length > 0);
}

const DEFAULT_INLINE: InlineHelpers = {
  input: async () => undefined,
  confirm: async () => true,
  capture: async () => undefined,
};

/**
 * The host package's measurement helpers, loaded once and only when none were injected. Loading them
 * is optional: a column count is all this panel needs from them, and a host package that is not there
 * leaves the ANSI-stripped codepoint count above as the measurement.
 */
function hostHelpers(): PanelHelpers {
  const found: PanelHelpers = {};
  try {
    const tui = require("@earendil-works/pi-tui") as Record<string, unknown>;
    if (typeof tui.visibleWidth === "function") found.visibleWidth = tui.visibleWidth as PanelHelpers["visibleWidth"];
    if (typeof tui.truncateToWidth === "function") found.truncateToWidth = tui.truncateToWidth as PanelHelpers["truncateToWidth"];
    if (typeof tui.matchesKey === "function") found.matchesKey = tui.matchesKey as PanelHelpers["matchesKey"];
  } catch {
    // The fallbacks are the whole measurement contract.
  }
  return found;
}

function createSettingsPanel(options: SettingsPanelOptions = {}): {
  render: (width: number) => string[];
  handleInput: (data: unknown) => void;
  invalidate: () => void;
  state: SettingsPanelState;
} {
  const opts: SettingsPanelOptions = options !== null && typeof options === "object" ? options : {};
  const helpers = opts.helpers ?? hostHelpers();
  const hostTui = opts.hostTui ?? null;
  const inline: InlineHelpers = { ...DEFAULT_INLINE, ...(opts.inline ?? {}) };
  const rawDone: (value: null) => void = typeof opts.done === "function" ? opts.done : () => {};

  let pages: PageView[] = [];
  try {
    const built = typeof opts.rows === "function" ? opts.rows() : [];
    pages = pagesOf(built);
  } catch {
    pages = [];
  }

  const state: SettingsPanelState = { page: 0, line: 0, value: 0, message: "", closed: false };

  function requestPaint(): void {
    try {
      if (hostTui !== null && typeof hostTui.requestRender === "function") hostTui.requestRender();
    } catch {
      // A repaint failure never breaks navigation.
    }
  }

  function currentPage(): PageView | undefined {
    return pages[state.page];
  }

  function currentLine(): LineView | undefined {
    return currentPage()?.lines[state.line];
  }

  /** The row the cursor stands on: the focused value of a toggle line, or the button line itself. */
  function focusedRow(): CustomizeRow | undefined {
    const line = currentLine();
    if (line === undefined) return undefined;
    if (line.values.length === 0) return line.button;
    return line.values[Math.min(state.value, line.values.length - 1)];
  }

  /** A line starts its cursor on the value that applies now, like the host's own menu. */
  function settleValue(): void {
    const line = currentLine();
    if (line === undefined) {
      state.value = 0;
      return;
    }
    const at = line.values.findIndex((row) => isCurrent(row));
    state.value = at < 0 ? 0 : at;
  }

  function availableRows(): number {
    try {
      const rows = opts.hostTui?.terminal?.rows;
      if (typeof rows === "number" && Number.isFinite(rows) && rows > 0) return Math.min(PANEL_HEIGHT_MAX, Math.floor(rows));
    } catch {
      // A hostile host object never breaks the panel.
    }
    return PANEL_ROWS_DEFAULT;
  }

  function keyIs(data: unknown, name: string): boolean {
    try {
      if (helpers !== null && typeof helpers.matchesKey === "function" && helpers.matchesKey(data, name)) return true;
    } catch {
      // A throwing matcher never matches; the raw bytes below decide.
    }
    if (typeof data === "string" && data.length > 0) {
      const raw = KEY_BYTES[name];
      if (raw !== undefined && raw.includes(data)) return true;
    }
    const text = typeof data === "string" ? data : "";
    return text.toLowerCase() === name;
  }

  function applyFocused(): void {
    const row = focusedRow();
    if (row === undefined) return;
    const action = row.action;
    if (typeof action !== "function") return;
    const name = labelText(row) || row.choice?.setting || "this row";
    let outcome: void | Promise<void>;
    try {
      outcome = action(inline);
    } catch (error) {
      state.message = `${name}: ${oneLine(error)}`;
      requestPaint();
      return;
    }
    // A landed action needs no announcement: the next frame reads `current()`, so the line shows the
    // value the action wrote.
    state.message = "";
    if (isPromiseLike(outcome)) {
      outcome.then(undefined, (error: unknown) => {
        state.message = `${name}: ${oneLine(error)}`;
        requestPaint();
      });
    }
    requestPaint();
  }

  function stepPage(delta: number): void {
    const next = Math.min(pages.length - 1, Math.max(0, state.page + delta));
    if (next === state.page) return;
    state.page = next;
    state.line = 0;
    settleValue();
    requestPaint();
  }

  function stepLine(delta: number): void {
    const count = currentPage()?.lines.length ?? 0;
    const next = Math.min(count - 1, Math.max(0, state.line + delta));
    if (next === state.line) return;
    state.line = next;
    settleValue();
    requestPaint();
  }

  /**
   * ←/→ moves the cursor inside the line and applies the value it lands on only when that row does not
   * defer to Enter (`choice.applyOnMove !== false`) — the host's own per-row rule, which every row the
   * shell API stages sets to defer.
   */
  function stepValue(delta: number): void {
    const line = currentLine();
    if (line === undefined || line.values.length < 2) return;
    const next = Math.min(line.values.length - 1, Math.max(0, state.value + delta));
    if (next === state.value) return;
    state.value = next;
    const row = line.values[next];
    if (row !== undefined && row.choice?.applyOnMove !== false) applyFocused();
    else requestPaint();
  }

  function close(): void {
    if (state.closed) return;
    state.closed = true;
    rawDone(null);
  }

  function handleInput(data: unknown): void {
    if (state.closed) return;
    if (keyIs(data, "escape") || keyIs(data, "ctrl+c")) {
      close();
      return;
    }
    if (keyIs(data, "tab")) {
      stepPage(1);
      return;
    }
    if (keyIs(data, "shift+tab")) {
      stepPage(-1);
      return;
    }
    if (keyIs(data, "up")) {
      stepLine(-1);
      return;
    }
    if (keyIs(data, "down")) {
      stepLine(1);
      return;
    }
    if (keyIs(data, "left")) {
      stepValue(-1);
      return;
    }
    if (keyIs(data, "right")) {
      stepValue(1);
      return;
    }
    if (keyIs(data, "enter")) applyFocused();
  }

  function rule(width: number): string {
    return "─".repeat(Math.max(0, width));
  }

  function pageStrip(): string {
    if (pages.length === 0) return "";
    return pages.map((page, index) => (index === state.page ? `[${page.category}]` : page.category)).join(" · ");
  }

  function lineText(line: LineView, focused: boolean): string {
    const marker = focused ? "❯ " : "  ";
    if (line.values.length === 0) return `${marker}${line.label}`;
    const chunks = line.values.map((row, index) => {
      const cursor = focused && index === state.value ? "›" : " ";
      return `${cursor}${isCurrent(row) ? "●" : "○"} ${row.choice?.value ?? ""}`;
    });
    return `${marker}${line.label}  ${chunks.join("  ")}`;
  }

  function detailText(): string {
    const row = focusedRow();
    if (row === undefined || typeof row.preview !== "function") return "";
    let preview: RowPreview;
    try {
      preview = row.preview();
    } catch {
      return "";
    }
    return `  ${preview.title} · ${preview.sample}`;
  }

  function bodyLines(room: number): string[] {
    const page = currentPage();
    if (page === undefined) return [NO_PAGES_LINE];
    const { start, size } = windowOf(page.lines.length, state.line, room);
    const lines: string[] = [];
    for (let offset = 0; offset < size; offset += 1) {
      const at = start + offset;
      const line = page.lines[at];
      if (line !== undefined) lines.push(lineText(line, at === state.line));
    }
    return lines;
  }

  function render(width: number): string[] {
    const w = Number.isFinite(width) ? Math.floor(width) : 0;
    if (w <= 0) return [];
    const height = availableRows();
    if (height <= 0) return [];
    const detail = detailText();
    const detailRows = detail === "" ? 0 : 1;
    const messageRows = state.message === "" ? 0 : 1;
    const room = height - FRAME_ROWS - detailRows - messageRows;
    if (room < 1) return [pad(helpers, ENLARGE_LINE, w)];

    const lines: string[] = [rule(w), PANEL_TITLE, pageStrip(), ...bodyLines(room)];
    if (detailRows === 1) lines.push(detail);
    if (messageRows === 1) lines.push(`error: ${state.message}`);
    lines.push(LEGEND, rule(w));
    return lines.map((line) => pad(helpers, line, w));
  }

  // Nothing is cached between frames: every line is derived from the rows and the cursor.
  function invalidate(): void {}

  settleValue();
  return { render, handleInput, invalidate, state };
}

module.exports = { createSettingsPanel };
