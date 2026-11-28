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
// FIRST RUN, ONCE. The line used to be an Off/On row kept in this package's own `card-message`
// document (`{ schema: 1, on: <boolean> }`, On unless exactly `false`). The first registration that
// finds no choice on the line carries it over — `on: false` becomes `default` (stored `native`),
// anything else, and no document at all, becomes `chat`, because the cards were drawn by default.
// A choice already on the line is never touched, and the old document is read and left in place.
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

const OWN_STORE = 'odd-worktree';
// The retired Off/On document: read once by the first-run carry-over, never written again.
const LEGACY_CARD_MESSAGE_KEY = 'card-message';
// The shell API line (row `Card message`: the shell API names a row `Card <line>`), its one design and the
// coverage-only tool the line names. The id is stable across loads, so a reload replaces the design.
const LINE = 'message';
const DESIGN_ID = 'odd-worktree.chat';
const DESIGN_LABEL = 'chat';
const DESIGN_PLUGIN_NAME = 'Odd worktree';
const COVERAGE_TOOL = 'odd-worktree.message-card';
// The shell API keeps ONE persisted value per line, in its own store, under the reserved `$lines` key
// of the `selections` document (the same one `lib/diff-design.js` and `lib/bash-design.js` write).
const SHELL_STORE = 'bridge-tool-designs';
const SHELL_SELECTION_KEY = 'selections';
const SHELL_LINES_KEY = '$lines';
const NATIVE = 'native';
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

/**
 * Whether the user's old Off/On switch was explicitly Off. Anything else — On, no document, a
 * malformed one, a store that cannot answer — is the old default, On. Never throws.
 */
function legacySwitchWasOff(api) {
  try {
    const stored = api.createStore(OWN_STORE).get(LEGACY_CARD_MESSAGE_KEY, undefined);
    return stored !== null && typeof stored === 'object' && !Array.isArray(stored) && stored.on === false;
  } catch {
    return false;
  }
}

/**
 * Select the line's first value ONCE, on the first load that finds none: `chat`, or `default` (stored
 * `native`) for a user whose old switch was Off. A choice already stored on the line, `default`
 * included, is never touched. Returns whether it wrote. Never throws: the design is cosmetic.
 */
function seedMessageSelection(api) {
  try {
    if (api === null || typeof api !== 'object' || typeof api.createStore !== 'function') return false;
    const store = api.createStore(SHELL_STORE);
    const stored = store.get(SHELL_SELECTION_KEY, {});
    if (stored === null || typeof stored !== 'object' || Array.isArray(stored)) return false;
    const lines = stored[SHELL_LINES_KEY];
    if (lines !== undefined && (lines === null || typeof lines !== 'object' || Array.isArray(lines))) return false;
    if (lines !== undefined && typeof lines[LINE] === 'string') return false;
    store.set(SHELL_SELECTION_KEY, {
      ...stored,
      [SHELL_LINES_KEY]: { ...(lines ?? {}), [LINE]: legacySwitchWasOff(api) ? NATIVE : DESIGN_ID },
    });
    return true;
  } catch {
    return false;
  }
}

// The registration this process made: a second call is the same design, never two.
let designDisposer = null;

/**
 * Register the `chat` design on a shell API that can take a tool design and answer the per-paint
 * reader, and hand back the idempotent disposer, or `null` when it is absent, too old for either, or
 * refuses the registration. The seed runs AFTER an accepted registration, so a refusal never leaves a
 * value naming a design nobody registered. Never throws.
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
  seedMessageSelection(api);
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
  seedMessageSelection,
};
