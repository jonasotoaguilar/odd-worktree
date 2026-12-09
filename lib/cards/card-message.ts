'use strict';
// card-message: ONE `Card message` line on the shell API's own `Cards` page, with the values
// `default` and `chat`, and the reader the user prompt card and the identity prompt ask.
//
// WHAT THE LINE DRAWS: the USER'S OWN INPUT, as a card, and nothing
// else. That one prompt card is the whole coverage of the line.
//
// A DESIGN LINE, LIKE `Card file`. The line is a shell API tool-design line (`message`, the row
// `Card message`) carrying ONE design, `chat`; the shell API adds the reserved `default` itself, owns
// the row, the preview and the stored choice, and repaints on a change. A user prompt is no tool, so
// the design names ONE coverage-only tool nobody ever calls (`odd-worktree.message-card`, the way
// `read`/`write` are declared on the `Card tool` line for coverage alone): the shell API answers for
// it, and the prompt card asks it per paint through `api.resolveToolDesignSelection`. `apply` paints
// nothing: the card draws itself.
//
// NOTHING SELECTED ON A FIRST RUN. The line reads `native` (the row's own `default`) until the
// human picks `chat`; this module writes no selection at all. A choice the human makes on the line is
// the shell API's to store and to keep.
//
// READ LIVE, NEVER CACHED, FAIL CLOSED. `cardMessageOn()` asks the shell API inside the prompt
// card's own paint: only an explicit `design` answer naming this package's design draws a card. No published
// shell API, one without the reader, a throwing one, `native`, `missing`, `not-covered` and another
// plugin's design all hand the host's own rows back — a frame nobody asked for is the one outcome
// the gate must never produce.
//
// Pure over the injected shell API and the published object the gate reads; nothing here touches
// the host.

const { shellApi } = require('../files/file-card-resolver.ts');

// The shell API line (row `Card message`: the shell API names a row `Card <line>`), its one design and the
// coverage-only tool the line names. The id is stable across loads, so a reload replaces the design.
const LINE = 'message';
const DESIGN_ID = 'odd-worktree.chat';
const DESIGN_LABEL = 'chat';
const DESIGN_PLUGIN_NAME = 'Odd worktree';
const COVERAGE_TOOL = 'odd-worktree.message-card';
const PREVIEW = Object.freeze({
  title: `Cards · Card ${LINE}`,
  sample: '✿ Jona · 21:53 your own prompt, drawn as a card',
});

/** The two members of the published shell API this line uses; every other member is unread here. */
interface CardMessageApi {
  registerToolDesign?: (design: unknown) => unknown;
  resolveToolDesignSelection?: (tool: string, args?: unknown) => ToolDesignAnswer | null | undefined;
}

/** One per-call answer of the shell API's reader: a design naming an id, or any other kind. */
interface ToolDesignAnswer {
  kind?: unknown;
  design?: { id?: string } | null;
}

/** The design this line carries. `apply` paints nothing: the prompt card draws itself. */
function chatDesign() {
  return {
    line: LINE,
    tools: [COVERAGE_TOOL],
    id: DESIGN_ID,
    name: DESIGN_PLUGIN_NAME,
    label: DESIGN_LABEL,
    description: 'draws your own prompt as a card',
    preview: () => ({ ...PREVIEW }),
    apply: (lines: string[], context: unknown) => lines,
  };
}

// The registration this process made: a second call is the same design, never two.
let designDisposer: (() => void) | null = null;

/**
 * Register the `chat` design on a shell API that can take a tool design and answer the per-paint
 * reader, and hand back the idempotent disposer, or `null` when it is absent, too old for either, or
 * refuses the registration. Nothing is selected on the first run: the line stays `native`, the
 * row's own `default`, until the human picks `chat`. Never throws.
 */
function registerCardMessageDesign(api?: unknown): (() => void) | null {
  if (api === null || typeof api !== 'object') return null;
  // The published object is validated member by member right below, which is the whole shape read here.
  const seams = api as CardMessageApi;
  if (typeof seams.registerToolDesign !== 'function' || typeof seams.resolveToolDesignSelection !== 'function') return null;
  if (designDisposer !== null) return designDisposer;
  let registered;
  try {
    registered = seams.registerToolDesign(chatDesign());
  } catch {
    return null;
  }
  const dispose = typeof registered === 'function' ? registered : () => {};
  let disposed = false;
  designDisposer = () => {
    if (disposed) return;
    disposed = true;
    designDisposer = null;
    try {
      dispose();
    } catch {
      // A failed removal leaves the design registered; it never breaks the host.
    }
  };
  return designDisposer;
}

/**
 * Whether the user prompt card and the identity block are on right now: the `Card message` line
 * says `chat`. Asked per paint and never cached; FAIL-CLOSED (see the header). Never throws.
 */
function cardMessageOn() {
  const api = shellApi();
  if (api === undefined || typeof api.resolveToolDesignSelection !== 'function') return false;
  try {
    const answer = api.resolveToolDesignSelection(COVERAGE_TOOL);
    if (answer === null || typeof answer !== 'object' || answer.kind !== 'design') return false;
    const design: { id?: string } = answer.design !== null && typeof answer.design === 'object' ? answer.design : {};
    return design.id === DESIGN_ID;
  } catch {
    return false;
  }
}

module.exports = {
  COVERAGE_TOOL,
  DESIGN_ID,
  LINE,
  cardMessageOn,
  registerCardMessageDesign,
};
