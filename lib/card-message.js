'use strict';
// card-message: ONE `Card message` line on the shell API's own `Cards` page, with the values
// `default` and `chat`, and the reader both message cards and the identity prompt ask.
//
// A DESIGN LINE, LIKE `Card file` (D1). The line is a shell API tool-design line (`message`, the row
// `Card message`) carrying ONE design, `chat`; the shell API adds the reserved `default` itself, owns
// the row, the preview and the stored choice, and repaints on a change. A user prompt and an
// assistant answer are no tool, so the design names ONE coverage-only tool nobody ever calls
// (`odd-worktree.message-card`, the way `read`/`write` are declared on the `Card tool` line for
// coverage alone): the shell API answers for it, and the two cards ask it per paint through
// `api.resolveToolDesignSelection`. `apply` paints nothing: the cards draw themselves.
//
// NOTHING SELECTED ON A FIRST RUN. S8: the line reads `native` (the row's own `default`) until the
// human picks `chat`; this module writes no selection at all. The line used to be an Off/On row kept in
// this package's own `card-message` document (`{ schema: 1, on: <boolean> }`), and that retired
// document is no longer read or mapped onto the line: whatever it once said, an untouched line stays
// `default`. A choice the human makes on the line is the shell API's to store and to keep.
//
// READ LIVE, NEVER CACHED, FAIL CLOSED. `cardMessageOn()` asks the shell API inside each card's own
// paint: only an explicit `design` answer naming this package's design draws a card. No published
// shell API, one without the reader, a throwing one, `native`, `missing`, `not-covered` and another
// plugin's design all hand the host's own rows back — a frame nobody asked for is the one outcome
// the gate must never produce.
//
// Pure over the injected shell API and the published object the gate reads; nothing here touches
// the host.

const { shellApi } = require('./file-card-resolver.js');

// The shell API line (row `Card message`: the shell API names a row `Card <line>`), its one design and the
// coverage-only tool the line names. The id is stable across loads, so a reload replaces the design.
const LINE = 'message';
const DESIGN_ID = 'odd-worktree.chat';
const DESIGN_LABEL = 'chat';
const DESIGN_PLUGIN_NAME = 'Odd worktree';
const COVERAGE_TOOL = 'odd-worktree.message-card';
const PREVIEW = Object.freeze({
  title: `Cards · Card ${LINE}`,
  sample: '✿ Jona · 21:53 your prompt  ✿ Gentleman · 21:54 (3 turns · 42s) the final answer, not thinking or aborted runs',
});

/** The design this line carries. `apply` paints nothing: the prompt and answer cards draw themselves. */
function chatDesign() {
  return {
    line: LINE,
    tools: [COVERAGE_TOOL],
    id: DESIGN_ID,
    name: DESIGN_PLUGIN_NAME,
    label: DESIGN_LABEL,
    description: 'draws your prompt and the assistant\'s final answer as cards',
    preview: () => ({ ...PREVIEW }),
    apply: (lines) => lines,
  };
}

// The registration this process made: a second call is the same design, never two.
let designDisposer = null;

/**
 * Register the `chat` design on a shell API that can take a tool design and answer the per-paint
 * reader, and hand back the idempotent disposer, or `null` when it is absent, too old for either, or
 * refuses the registration. Nothing is selected on the first run (S8): the line stays `native`, the
 * row's own `default`, until the human picks `chat`. Never throws.
 */
function registerCardMessageDesign(api) {
  if (api === null || typeof api !== 'object') return null;
  if (typeof api.registerToolDesign !== 'function' || typeof api.resolveToolDesignSelection !== 'function') return null;
  if (designDisposer !== null) return designDisposer;
  let registered;
  try {
    registered = api.registerToolDesign(chatDesign());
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
 * Whether the message cards and the identity block are on right now: the `Card message` line says
 * `chat`. Asked per paint and never cached; FAIL-CLOSED (see the header). Never throws.
 */
function cardMessageOn() {
  const api = shellApi();
  if (api === undefined || typeof api.resolveToolDesignSelection !== 'function') return false;
  try {
    const answer = api.resolveToolDesignSelection(COVERAGE_TOOL);
    if (answer === null || typeof answer !== 'object' || answer.kind !== 'design') return false;
    const design = answer.design !== null && typeof answer.design === 'object' ? answer.design : {};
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
