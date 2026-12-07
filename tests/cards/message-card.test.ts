'use strict';
// The three advisory message cards: `gentle-pi.exploration-budget` and
// `gentle-pi.verifier-settle-reminder` are sent by Gentle Shell with no renderer registered
// for either, and `odd-worktree.skill-trigger` is sent by this package the same way, so Pi
// draws its default box and no card style ever reaches them. This package paints all three on
// its own card substrate (`lib/cards/shell-card.ts`) through the shell API's message-design surface,
// in whichever style the host has chosen and always in full.
//
// Every design FOLLOWS the `Card tool` line this package's tool design is selected on, so the
// human picks `activity` once and these paint with it — live, per pass, with no switch of their
// own. Every case below goes through the public surface: `registerMessageCards` (the wire), the
// designs it registers, and the rows `apply` answers for a width. The text seam and the themes
// are the fakes `tools/jobs-card.test.js` uses; the shell API is the published object a
// process-wide slot holds.
const assert = require('node:assert/strict');
const { after, afterEach, beforeEach, test } = require('node:test');

const { MESSAGE_TYPES, shellApiTakesFollows, registerMessageCards } = require('../../lib/cards/message-card.ts');
const { BASH_DESIGN_ID, TOOLS_LINE, toolsActivityDesign } = require('../../lib/bash/bash-design.ts');
const { CARD_CONTENT, CARD_CONTENT_SLOT } = require('../../lib/cards/card-content.ts');
const { CARD_STYLE, CARD_STYLE_SLOT } = require('../../lib/cards/card-style.ts');

const ANSI = /\x1b\[[0-9;]*m/g;
const stripAnsi = (value) => value.replace(ANSI, '');
const chars = (value) => [...stripAnsi(value)];

const metrics = {
  visibleWidth: (value) => chars(value).length,
  truncateToWidth(value, width, ellipsis = '') {
    if (width <= 0) return '';
    if (this.visibleWidth(value) <= width) return value;
    const tail = ellipsis ?? '';
    return chars(value).slice(0, Math.max(0, width - [...tail].length)).join('') + tail;
  },
  wrapTextWithAnsi(value, width) {
    const text = stripAnsi(value);
    if (width <= 0) return [text];
    return text.split('\n').flatMap((line) => {
      const lines = [];
      let current = '';
      for (const word of line.split(' ')) {
        const candidate = current === '' ? word : `${current} ${word}`;
        if ([...candidate].length <= width) { current = candidate; continue; }
        if (current !== '') { lines.push(current); current = ''; }
        const rest = [...word];
        while (rest.length > width) lines.push(rest.splice(0, width).join(''));
        current = rest.join('');
      }
      lines.push(current);
      return lines;
    });
  },
};

const plainTheme = { fg: (_role, value) => value };
const taggedTheme = { fg: (role, value) => `<${role}>${value}</${role}>` };
const bandTheme = { fg: (_role, value) => value, bg: (_role, value) => `\x1b[48;5;240m${value}\x1b[49m` };
const unpaint = (value) => stripAnsi(value).replace(/<\/?[a-zA-Z][a-zA-Z0-9]*>/g, '');

const SHELL_API_SLOT = Symbol.for('odd-worktree/shell-api/v1');
const EXPLORATION = 'gentle-pi.exploration-budget';
const VERIFIER = 'gentle-pi.verifier-settle-reminder';
const SKILL = 'odd-worktree.skill-trigger';
const ACTIVITY = 'odd-worktree.bash-activity';
const OTHER_DESIGN = 'acme.tools';

beforeEach(() => {
  globalThis[CARD_STYLE_SLOT] = CARD_STYLE.NEON;
  delete globalThis[CARD_CONTENT_SLOT];
  delete globalThis[SHELL_API_SLOT];
});
afterEach(() => { delete globalThis[SHELL_API_SLOT]; });
after(() => {
  delete globalThis[CARD_STYLE_SLOT];
  delete globalThis[CARD_CONTENT_SLOT];
  delete globalThis[SHELL_API_SLOT];
});

/** A follow the shell API validates: `{ line, id }`, both non-empty, never the reserved `native`. */
const validFollow = (follow) => follow !== null
  && typeof follow === 'object'
  && typeof follow.line === 'string' && follow.line.trim() !== ''
  && typeof follow.id === 'string' && follow.id.trim() !== ''
  && follow.id.trim() !== 'native';

/**
 * The published shell API object (shell API 0.12.0's shape, and the older one it replaced).
 * `validatesFollows` is the 0.12.0 discipline — a registration whose `follows` is malformed is
 * refused whole; without it, the object is a pre-0.12.0 shell API that ignores the unknown field.
 * `toolLine` is the `Card tool` line's live value: `undefined` means the line does not exist.
 */
function publishShellApi(options: any = {}) {
  const settings: any = options !== null && typeof options === 'object' ? options : {};
  const state = {
    designs: [],
    calls: [],
    disposed: 0,
    applies: 0,
    resolutions: 0,
    toolLine: settings.toolLine,
    version: settings.version,
  };
  const api: any = {
    schema: 'odd-worktree/shell-api',
    version: 1,
    registerToolDesign: () => () => {},
    resolveToolDesignSelection: () => ({ kind: 'native' }),
    registerMessageDesign(registrations) {
      const list = Array.isArray(registrations) ? registrations : [registrations];
      state.calls.push(list);
      if (settings.validatesFollows === true) {
        for (const design of list) {
          if (design.follows !== undefined && !validFollow(design.follows)) throw new Error('odd-worktree: invalid message design: follows must be `{ line, id }`');
        }
      }
      const disposers = list.map((design) => {
        state.designs.push(design);
        return () => {
          state.disposed += 1;
          state.designs = state.designs.filter((kept) => kept !== design);
        };
      });
      return () => { for (const dispose of disposers) dispose(); };
    },
  };
  if (settings.version !== undefined) api.VERSION = settings.version;
  globalThis[SHELL_API_SLOT] = api;
  return state;
}

/** The module's own report, plus the shell API it registered on. */
function registered(options = {}) {
  const shellApi = publishShellApi({ version: '0.12.1', toolLine: ACTIVITY, validatesFollows: true, ...options });
  const outcome = registerMessageCards({ metrics, theme: plainTheme });
  return { ...outcome, shellApi };
}

const designFor = (outcome, customType) => outcome.designs.find((design) => design.customType === customType);

/**
 * The shell API's own follow rule (`docs/contract.md` §15, "Following a tool design's switch"): a
 * design is selected exactly while the tool line it follows answers its id, resolved LIVE, and
 * with no design selected the message keeps the host's own output, byte for byte.
 */
function selectedDesign(state, customType) {
  state.resolutions += 1;
  const design = state.designs.find((candidate) => candidate.customType === customType);
  if (design === undefined || design.follows === undefined) return undefined;
  if (state.toolLine === undefined) return undefined;
  return state.toolLine === design.follows.id ? design : undefined;
}

/** One pass of the message's component, exactly as the shell API runs it. */
function renderMessage(state, customType, lines, width = 70) {
  const design = selectedDesign(state, customType);
  if (design === undefined) return lines;
  state.applies += 1;
  return design.apply([...lines], { width, customType, theme: plainTheme, render: { expanded: false, outputPad: 1, message: {} } });
}

/** The plain body the shell API hands a design for a host-less type: `[customType]`, a blank row, the text. */
const plainBody = (customType, text) => [`[${customType}]`, '', ...text.split('\n')];

/** The rows one design paints for a message, through the context Pi hands a message renderer. */
function cards(outcome, customType, text, context = {}, width = 70) {
  const design = designFor(outcome, customType);
  assert.notEqual(design, undefined, `${customType} is registered`);
  return design.apply(plainBody(customType, text), { width, customType, theme: plainTheme, render: { expanded: false, outputPad: 1, message: {} }, ...context });
}

function assertFramed(rows, width) {
  for (const row of rows) assert.equal(metrics.visibleWidth(unpaint(row)), width, `"${unpaint(row)}" is not ${width} wide`);
}

/** The body text of a neon card: each drawn row stripped of the frame, joined and squeezed. */
const bodyText = (rows) => rows
  .map(unpaint)
  .filter((row) => row.startsWith('│'))
  .map((row) => row.replace(/^│ ?/u, '').replace(/ *│$/u, ''))
  .join(' ')
  .replace(/\s+/gu, ' ');

/** The exact top rule of a neon card: the frame, the heading and the fill that closes it. */
function headOf(heading, width) {
  return `╭─ ${heading} ${'─'.repeat(width - metrics.visibleWidth(heading) - 5)}╮`;
}

const STARTED = [
  'Exploration budget: 1,234 tracked lookups and 56,789 UTF-8 text bytes (an approximate evidence budget).',
  'Ongoing discovery needs one configured explorer, even if read-only or initially small.',
  'This is runtime context for the original task, not a new user request.',
].join('\n');
const VERIFIER_TEXT = 'Verification reminder: your final message declares `Risk: item 3`, but no independent verifier was launched for this prompt. Now launch `gentle-ai-verify` with the `Risk: item 3` line in its `task`.';
const SKILL_TEXT = 'Read and follow the skills `chained-pr`, `branch-pr`: `/s/chained-pr/SKILL.md`, `/s/branch-pr/SKILL.md`';
const EXPLORATION_HEADING = '⌕ Exploration budget · 1,234 tracked lookups · 56,789 text bytes';
const VERIFIER_HEADING = '⚑ Verifier reminder · Risk: item 3';
const SKILL_HEADING = '✦ Skill trigger';

// ---- the wire, and the one switch ----

test('every advisory message registers on the message-design surface, one design per custom type', () => {
  const outcome = registered();
  assert.equal(outcome.registered, true);
  assert.equal(outcome.shellApi.calls.length, 1, 'one all-or-nothing registration');
  assert.equal(outcome.shellApi.designs.length, 3);
  assert.deepEqual(outcome.shellApi.designs.map((design) => design.customType), [EXPLORATION, VERIFIER, SKILL]);
  for (const design of outcome.shellApi.designs) {
    assert.equal(design.line, undefined, 'an ungrouped design, not a line');
    assert.equal(design.types, undefined);
    assert.equal(typeof design.id, 'string');
    assert.ok(design.id.length > 0);
    assert.equal(typeof design.label, 'string');
    assert.ok(design.label.length > 0);
    assert.ok(design.label !== 'default' && design.label !== 'native', 'a reserved label is refused by the shell API');
    assert.equal(typeof design.apply, 'function');
  }
  assert.equal(new Set(outcome.shellApi.designs.map((design) => design.id)).size, 3, 'one id per design');
  assert.deepEqual([...MESSAGE_TYPES], [EXPLORATION, VERIFIER, SKILL]);
});

test('each design FOLLOWS the line and the design id this package already registers its tool design on', () => {
  const outcome = registered();
  const toolDesign = toolsActivityDesign({ scopes: false });
  for (const design of outcome.shellApi.designs) {
    assert.deepEqual(design.follows, { line: TOOLS_LINE, id: BASH_DESIGN_ID }, design.customType);
    assert.equal(design.follows.line, toolDesign.line, 'the follow names the line the bash design registers on');
    assert.equal(design.follows.id, toolDesign.id, 'and the id that line answers with');
  }
  // A card that follows contributes no value of its own: the menu gains no `Message …` row.
  assert.deepEqual(outcome.shellApi.designs.map((design) => design.follows.id), [ACTIVITY, ACTIVITY, ACTIVITY]);
  assert.notEqual(outcome.shellApi.designs[0].follows, outcome.shellApi.designs[1].follows, 'one follow object per design');
  assert.notEqual(outcome.shellApi.designs[1].follows, outcome.shellApi.designs[2].follows, 'every design owns its follow');
});

test('while Card tool answers activity the message is the card', () => {
  const wire = registered({ toolLine: ACTIVITY });
  const rows = renderMessage(wire.shellApi, EXPLORATION, plainBody(EXPLORATION, STARTED));
  assert.equal(unpaint(rows[0]), headOf(EXPLORATION_HEADING, 70));
  assert.equal(wire.shellApi.applies, 1);
});

test('the line answering native, another design or nothing hands the message back byte-identical', () => {
  for (const [name, toolLine] of [
    ['the host\'s own value', 'native'],
    ['another plugin\'s design', OTHER_DESIGN],
    ['a value naming a design that is gone', 'odd-worktree.bash-activity-gone'],
    ['a line that does not exist', undefined],
  ]) {
    const wire = registered({ toolLine });
    assert.equal(wire.registered, true, `${name}: the designs are registered whatever the line says`);
    assert.equal(wire.shellApi.designs.length, 3);
    for (const [customType, text] of [[EXPLORATION, STARTED], [VERIFIER, VERIFIER_TEXT], [SKILL, SKILL_TEXT]]) {
      const input = plainBody(customType, text);
      const rows = renderMessage(wire.shellApi, customType, input);
      assert.deepEqual(rows, input, `${name}: ${customType} keeps the host's rows, bytes included`);
      assert.equal(wire.shellApi.applies, 0, `${name}: ${customType} never reaches the card`);
    }
  }
});

test('a live flip repaints the message and turns it off again, with no re-registration', () => {
  const wire = registered({ toolLine: 'native' });
  assert.equal(wire.registered, true, 'the shell API decides per pass, so the designs are always registered');
  const input = plainBody(EXPLORATION, STARTED);
  assert.deepEqual(renderMessage(wire.shellApi, EXPLORATION, input), input, 'off');
  wire.shellApi.toolLine = ACTIVITY;
  const on = renderMessage(wire.shellApi, EXPLORATION, input);
  assert.equal(unpaint(on[0]), headOf(EXPLORATION_HEADING, 70), 'flipped on');
  assert.ok(on.length > 1 + STARTED.split('\n').length - 1, 'the body is there');
  wire.shellApi.toolLine = 'native';
  assert.deepEqual(renderMessage(wire.shellApi, EXPLORATION, input), input, 'flipped off again');
  wire.shellApi.toolLine = ACTIVITY;
  assert.deepEqual(renderMessage(wire.shellApi, EXPLORATION, input), on, 'and back on, unchanged');
  assert.equal(wire.shellApi.calls.length, 1, 'one registration for all of it');
  assert.ok(wire.shellApi.resolutions >= 4, 'the follow was read on every pass');
});

/**
 * One MOUNTED message component: the rows the shell API answers for this message, read again on
 * every paint. Mounted once, like the component Pi builds for a custom message — nothing here
 * is rebuilt between the flips below, which is exactly the claim (S5).
 */
function mountMessage(state, customType, lines, width = 70) {
  const hostRows = [...lines];
  return {
    render() {
      return renderMessage(state, customType, hostRows, width);
    },
  };
}

test('a mounted message card repaints when Card tool flips, in both directions', () => {
  // S5: the message designs are FOLLOWED per pass by the shell API, so a mounted message
  // (Pi builds one per message and never asks its renderer again) repaints when the line
  // moves — the one claim this card has to make good on, and the reason it owns no switch.
  const wire = registered({ toolLine: ACTIVITY });
  const input = plainBody(EXPLORATION, STARTED);
  const mounted = mountMessage(wire.shellApi, EXPLORATION, input);
  const on = mounted.render();
  assert.equal(unpaint(on[0]), headOf(EXPLORATION_HEADING, 70), 'the card is drawn while the line says activity');
  wire.shellApi.toolLine = 'native';
  assert.deepEqual(mounted.render(), input, 'flipped off, the very same component draws Pi\'s own rows, byte for byte');
  wire.shellApi.toolLine = ACTIVITY;
  assert.deepEqual(mounted.render(), on, 'flipped back on, the card is drawn again, unchanged');
  assert.equal(wire.shellApi.calls.length, 1, 'no re-registration: one design, asked again on every pass');
  assert.equal(wire.shellApi.resolutions, 3, 'the follow was read on each of the three passes');
});

test('registration needs no store, so no seed is written for a switch that already exists', () => {
  // The fake publishes no `createStore`: a module that seeded anything would have to throw here.
  const outcome = registered();
  assert.equal(outcome.registered, true);
  assert.equal(globalThis[SHELL_API_SLOT].createStore, undefined);
});

// ---- the older shell API: never a switch of our own ----

test('a shell API that cannot express the follow gets NO registration, never a Message switch of its own', () => {
  for (const [name, version] of [
    ['the release before it', '0.11.0'],
    ['a much older one', '0.7.0'],
    ['the release that has follows but not the order', '0.12.0'],
    ['the cutoff with a prerelease suffix', '0.12.1-rc.1'],
    ['the cutoff with a build suffix', '0.12.1+build.7'],
  ]) {
    const shellApi = publishShellApi({ version, toolLine: ACTIVITY, validatesFollows: false });
    assert.deepEqual(registerMessageCards({ metrics, theme: plainTheme }), { registered: false, designs: [], dispose: undefined }, name);
    assert.equal(shellApi.calls.length, 0, `${name}: nothing reached the shell API`);
  }
});

test('a release that cannot be read registers nothing at all: no probe, no api call, no store read', () => {
  for (const [name, version] of [['no release member', undefined], ['a release that cannot be read', 'v0.12'], ['the release before the floor', '0.12.0'], ['a prerelease of the floor', '0.12.1-rc.1'], ['a build suffix on the floor', '0.12.1+build.7'], ['a prerelease above the floor', '0.12.2-rc.1'], ['a build suffix above the floor', '0.12.2+build.7'], ['trailing text after the numbers', '0.12.2garbage'], ['four parts', '1.0.0.0'], ['empty', '']]) {
    for (const validatesFollows of [false, true]) {
      const shellApi = publishShellApi({ version, toolLine: ACTIVITY, validatesFollows });
      assert.deepEqual(registerMessageCards({ metrics, theme: plainTheme }), { registered: false, designs: [], dispose: undefined }, name);
      // The api is never asked: a probe cannot tell a refused follow from an unrelated refusal, and a
      // shell API that ignores the field would take the real designs as a `Message <type>` switch.
      assert.equal(shellApi.calls.length, 0, `${name}: nothing reaches the shell API`);
      assert.deepEqual(shellApi.designs, [], `${name}: nothing of ours can become a switch`);
    }
  }
});

test('a width too narrow for one body row hands the rows straight back', () => {
  const outcome = registered();
  for (const customType of MESSAGE_TYPES) {
    const design = designFor(outcome, customType);
    const lines = plainBody(customType, 'Exploration budget: 3 tracked lookups.');
    for (const width of [1, 4, 5]) {
      const context = { width, customType, theme: plainTheme, render: { expanded: false, outputPad: 1, message: {} } };
      assert.deepEqual(design.apply(lines, context), lines, `${customType} at width ${width}`);
    }
    const painted = design.apply(lines, { width: 40, customType, theme: plainTheme, render: { expanded: false, outputPad: 1, message: {} } });
    assert.notDeepEqual(painted, lines, `${customType}: a usable width still paints`);
  }
});

test('a later release registers, and a shell API with no message-design surface registers nothing', () => {
  for (const version of ['0.12.1', '0.12.2', '0.13.0', '1.0.0']) {
    assert.equal(registered({ version }).registered, true, version);
  }
  // The capability itself, asked of two shell APIs: the release string decides, and nothing is asked of
  // the shell API when it cannot be read as at least 0.12.1 (fail closed, never a probe).
  assert.equal(shellApiTakesFollows({ VERSION: '0.12.1' }), true);
  assert.equal(shellApiTakesFollows({ VERSION: '0.12.0' }), false, 'the follow exists there, but a stale message id could veto it');
  assert.equal(shellApiTakesFollows({ VERSION: '0.11.9' }), false);
  assert.equal(shellApiTakesFollows({ VERSION: '0.12.1-rc.1' }), false);
  assert.equal(shellApiTakesFollows({ VERSION: '0.12.2-rc.1' }), false, 'a suffix above the floor is unreadable, not newer');
  assert.equal(shellApiTakesFollows({ VERSION: '0.12.2garbage' }), false, 'trailing text is unreadable');
  assert.equal(shellApiTakesFollows({ VERSION: '1.0.0.0' }), false, 'four parts are unreadable');
  assert.equal(shellApiTakesFollows({ VERSION: '0.12' }), false, 'a two-part release below the floor is still below it');
  assert.equal(shellApiTakesFollows({}), false, 'an unreadable release is not asked and not used');
  const bare = publishShellApi({ version: '0.12.1' });
  delete globalThis[SHELL_API_SLOT].registerMessageDesign;
  assert.deepEqual(registerMessageCards({ metrics, theme: plainTheme }), { registered: false, designs: [], dispose: undefined });
  assert.equal(bare.calls.length, 0);
  delete globalThis[SHELL_API_SLOT];
  assert.deepEqual(registerMessageCards({ metrics, theme: plainTheme }), { registered: false, designs: [], dispose: undefined }, 'no shell API');
});

test('a refused registration is a no-registration, never a throw', () => {
  const shellApi = publishShellApi({ version: '0.12.1', toolLine: ACTIVITY, validatesFollows: true });
  const api = globalThis[SHELL_API_SLOT];
  api.registerMessageDesign = () => { shellApi.calls.push('refused'); throw new Error('refused'); };
  assert.deepEqual(registerMessageCards({ metrics, theme: plainTheme }), { registered: false, designs: [], dispose: undefined });
  assert.equal(shellApi.calls.length, 1);
});

// ---- the heading (S5) ----

test('the exploration alert heads with its own mark, its name and the numbers the message states', () => {
  const rows = cards(registered(), EXPLORATION, STARTED);
  assert.equal(rows[0], headOf(EXPLORATION_HEADING, 70));
});

test('the verifier alert heads with its own mark, its name and the risk item the message states', () => {
  const rows = cards(registered(), VERIFIER, VERIFIER_TEXT);
  assert.equal(rows[0], headOf(VERIFIER_HEADING, 70));
});

test('a message that states no numbers is headed by its name alone, with no invented detail', () => {
  const outcome = registered();
  const bare = 'Exploration budget: this request used its lookups.';
  assert.equal(cards(outcome, EXPLORATION, bare)[0], headOf('⌕ Exploration budget', 70));
  assert.equal(cards(outcome, VERIFIER, 'Verification reminder: launch the verifier.')[0], headOf('⚑ Verifier reminder', 70));
});

test('the skill trigger is headed "Skill trigger" alone: never the custom type, never a detail', () => {
  // The message's own custom type is an identity, not a title: the card heads with the name a
  // person reads, and it states no number, so the heading ends there.
  const rows = cards(registered(), SKILL, SKILL_TEXT).map(unpaint);
  assert.equal(rows[0], headOf(SKILL_HEADING, 70));
  assert.doesNotMatch(rows[0], /odd-worktree/u, 'the custom type is not the title');
  assert.doesNotMatch(rows[0], /·/u, 'no separator without a detail');
  assert.ok(bodyText(rows).includes(SKILL_TEXT), 'the body is the reminder itself');
});

test('the marks are this package\'s own: ⌕ for the budget, ⚑ for the reminder, ✦ for the skill trigger', () => {
  const outcome = registered();
  assert.match(unpaint(cards(outcome, EXPLORATION, STARTED)[0]), /^╭─ ⌕ Exploration budget/u);
  assert.match(unpaint(cards(outcome, VERIFIER, VERIFIER_TEXT)[0]), /^╭─ ⚑ Verifier reminder/u);
  assert.match(unpaint(cards(outcome, SKILL, SKILL_TEXT)[0]), /^╭─ ✦ Skill trigger/u);
});

// ---- the body (S2) ----

test('every row of the message is drawn at every content level, and the shell API\'s own decorations are dropped', () => {
  const outcome = registered();
  for (const level of [CARD_CONTENT.DEFAULT, CARD_CONTENT.MINIMAL]) {
    globalThis[CARD_CONTENT_SLOT] = level;
    for (const [customType, text] of [[EXPLORATION, STARTED], [VERIFIER, VERIFIER_TEXT], [SKILL, SKILL_TEXT]]) {
      const rows = cards(outcome, customType, text, { content: level, keyHint: () => 'ctrl+o to expand' });
      const joined = rows.map(unpaint).join('\n');
      const body = bodyText(rows);
      assert.doesNotMatch(joined, new RegExp(`\\[${customType.replace(/\./gu, '\\.')}\\]`, 'u'), `${customType} at ${level}: no label row`);
      assert.match(body, /^Exploration budget: 1,234 tracked lookups|^Verification reminder: your final message|^Read and follow the skills/u, `${customType} at ${level}: the body starts straight away`);
      for (const line of text.split('\n')) {
        assert.ok(body.includes(line.replace(/\s+/gu, ' ')), `${customType} at ${level}: "${line}" is drawn`);
      }
      assert.doesNotMatch(joined, /to expand|to collapse|ctrl\+o/u, `${customType} at ${level}: no expand hint, even though the host offers one`);
    }
  }
  delete globalThis[CARD_CONTENT_SLOT];
});

test('a long message is never capped: a twelve-row body draws twelve rows at minimal', () => {
  const outcome = registered();
  globalThis[CARD_CONTENT_SLOT] = CARD_CONTENT.MINIMAL;
  const body = Array.from({ length: 12 }, (_unused, index) => `row ${index + 1} of the advisory message`);
  const rows = cards(outcome, VERIFIER, body.join('\n'), {}).map(unpaint);
  for (const line of body) assert.ok(rows.some((row) => row.includes(line)), `"${line}" is drawn`);
  assert.equal(rows.length, 1 + body.length + 1, 'the heading, every body row and the closing rule');
  delete globalThis[CARD_CONTENT_SLOT];
});

test('a body wider than the card is wrapped, never cut: the last words are still drawn', () => {
  const outcome = registered();
  const rows = cards(outcome, EXPLORATION, STARTED, {}, 40);
  const body = bodyText(rows);
  assert.ok(body.includes('initially small.'), 'the tail of the second row survives');
  assert.ok(body.includes('not a new user request.'), 'the tail of the third row survives');
  assertFramed(rows, 40);
});

test('expanding the host card changes nothing: there is nothing behind the card to reveal', () => {
  const outcome = registered();
  const collapsed = cards(outcome, EXPLORATION, STARTED);
  const expanded = cards(outcome, EXPLORATION, STARTED, { render: { expanded: true, outputPad: 1, message: {} } });
  assert.deepEqual(expanded, collapsed);
});

test('the rows the design is handed come back unchanged', () => {
  const input = plainBody(EXPLORATION, STARTED);
  const copy = [...input];
  designFor(registered(), EXPLORATION).apply(input, { width: 70, customType: EXPLORATION, theme: plainTheme, render: { expanded: false, outputPad: 1, message: {} } });
  assert.deepEqual(input, copy);
});

// ---- the style (S3) ----

test('the style is read from the host on every paint, never from the context', () => {
  const outcome = registered();
  globalThis[CARD_STYLE_SLOT] = CARD_STYLE.FLOAT;
  const float = cards(outcome, EXPLORATION, STARTED, { cardStyle: { kind: 'native' }, theme: bandTheme }).map(unpaint);
  assert.match(float[0], /^\s*▎/u, 'the host says float, so the rail is drawn');
  assert.doesNotMatch(float.join('\n'), /[╭╮╰╯]/u);
  globalThis[CARD_STYLE_SLOT] = CARD_STYLE.NEON;
  const neon = cards(outcome, EXPLORATION, STARTED, { cardStyle: { kind: 'native' }, theme: bandTheme }).map(unpaint);
  assert.match(neon[0], /^╭/u, 'the same design, flipped back, repaints the frame');
  assert.doesNotMatch(neon.join('\n'), /▎/u);
});

test('a mid-session flip repaints a card already on screen, in both directions', () => {
  const outcome = registered();
  const seen = [CARD_STYLE.NEON, CARD_STYLE.FLOAT, CARD_STYLE.NEON].map((style) => {
    globalThis[CARD_STYLE_SLOT] = style;
    return cards(outcome, VERIFIER, VERIFIER_TEXT, { theme: bandTheme }).map(unpaint)[0];
  });
  assert.match(seen[0], /^╭/u);
  assert.match(seen[1], /^\s*▎/u);
  assert.match(seen[2], /^╭/u);
});

// ---- the palette (S5) ----

test('every advisory card is informational and wears the accent on the frame and the name', () => {
  const outcome = registered();
  const budget = designFor(outcome, EXPLORATION).apply(plainBody(EXPLORATION, STARTED), { width: 70, customType: EXPLORATION, theme: taggedTheme, render: { expanded: false, outputPad: 1, message: {} } });
  // Both cards name ONE theme role for the frame and the name, so an informational card is never the
  // theme's plain border with no colour of its own: `accent` for the budget.
  assert.ok(budget[0].includes('<accent>⌕</accent>'), budget[0]);
  assert.ok(budget[0].includes('<accent>╭'), 'the frame wears the identity role, not the plain border');
  assert.ok(budget[0].includes('<muted>'), 'the detail stays the muted subtitle');
  const reminder = designFor(outcome, VERIFIER).apply(plainBody(VERIFIER, VERIFIER_TEXT), { width: 70, customType: VERIFIER, theme: taggedTheme, render: { expanded: false, outputPad: 1, message: {} } });
  // A reminder is not an alert: it wears the same accent, never the amber a warning tone owns the
  // whole box with.
  assert.ok(reminder[0].includes('<accent>⚑</accent>'), reminder[0]);
  assert.ok(reminder[0].includes('<accent>╭'), 'the frame wears the identity role');
  assert.ok(!reminder[0].includes('<warning>'), 'nothing on a reminder card is painted as a warning');
  const skill = designFor(outcome, SKILL).apply(plainBody(SKILL, SKILL_TEXT), { width: 70, customType: SKILL, theme: taggedTheme, render: { expanded: false, outputPad: 1, message: {} } });
  // The skill reminder is instructional, not an alert: the same accent, no warning tone.
  assert.ok(skill[0].includes('<accent>✦</accent>'), skill[0]);
  assert.ok(skill[0].includes('<accent>╭'), 'the frame wears the identity role');
  assert.ok(!skill.join('\n').includes('<warning>'), 'nothing on a skill reminder is painted as a warning');
});

test('the whole closed box wears the identity role: the sides and the closing rule too', () => {
  const outcome = registered();
  // The card names ONE role for its box (`accent`, S5), and the substrate paints the box — the top
  // rule, every body row's two sides and the closing rule — in that role. Only the top rule wearing
  // it leaves the frame brighter at the heading and dimmer around the body, which reads as a colour
  // that stops halfway down the card.
  const budget = designFor(outcome, EXPLORATION).apply(plainBody(EXPLORATION, STARTED), { width: 70, customType: EXPLORATION, theme: taggedTheme, render: { expanded: false, outputPad: 1, message: {} } });
  assert.ok(budget.length >= 4, 'a heading, at least one body row and the closing rule');
  for (const row of budget) {
    assert.ok(!row.includes('<border>'), `no cell of the frame falls back to the plain border: ${row}`);
  }
  assert.ok(budget[0].includes('<accent>╭'), budget[0]);
  assert.ok(budget[0].includes('<accent>╮'), budget[0]);
  for (const row of budget.slice(1, -1)) {
    assert.ok(row.startsWith('<accent>│</accent>'), `the left side wears the identity role: ${row}`);
    assert.ok(row.endsWith('<accent>│</accent>'), `the right side wears the identity role: ${row}`);
  }
  assert.ok(budget[budget.length - 1].startsWith('<accent>╰'), 'the closing rule wears the identity role');
  assert.ok(budget[budget.length - 1].endsWith('╯</accent>'), budget[budget.length - 1]);
  // The same rule in float, where the box is two rails and no corner: nothing may fall back either.
  globalThis[CARD_STYLE_SLOT] = CARD_STYLE.FLOAT;
  const float = designFor(outcome, VERIFIER).apply(plainBody(VERIFIER, VERIFIER_TEXT), { width: 70, customType: VERIFIER, theme: { fg: taggedTheme.fg, bg: bandTheme.bg }, render: { expanded: false, outputPad: 1, message: {} } });
  for (const row of float) assert.ok(!row.includes('<border>'), `no float rail falls back to the plain border: ${row}`);
  assert.ok(float[0].includes('<accent>▎'), 'the float heading band wears the identity role');
  assert.ok(float[float.length - 1].includes('<accent>▎'), 'so does the closing row');
  assert.ok(!float.join('\n').includes('<warning>'), 'a reminder is still no warning');
});

test('every row fits the width the host asked for, at narrow and wide terminals, in both styles', () => {
  const outcome = registered();
  for (const style of [CARD_STYLE.NEON, CARD_STYLE.FLOAT]) {
    globalThis[CARD_STYLE_SLOT] = style;
    for (const width of [24, 40, 70, 120]) {
      for (const [customType, text] of [[EXPLORATION, STARTED], [VERIFIER, VERIFIER_TEXT], [SKILL, SKILL_TEXT]]) {
        const design = designFor(outcome, customType);
        const rows = design.apply(plainBody(customType, text), { width, customType, theme: bandTheme, render: { expanded: false, outputPad: 1, message: {} } });
        assertFramed(rows, width);
        assert.ok(rows.length > 2, `${customType} at ${width}/${style} draws a body`);
        for (const row of rows) assert.equal(typeof row, 'string');
      }
    }
  }
});

// ---- the fallbacks (S4) ----

const PI_BOX = Object.freeze(['╭ Pi\'s own box ╮', '│ the body │', '╰──────────╯']);

test('a design that cannot measure hands the message back to Pi, because only the shell API knows its box', () => {
  const outcome = registered();
  assert.notEqual(designFor(outcome, EXPLORATION), undefined);
  // The shell API's own rule (docs/contract.md §15): a throwing design loses only its own output.
  const drawThrough = (design) => {
    try {
      return design.apply(plainBody(EXPLORATION, STARTED), { width: 70, customType: EXPLORATION, theme: plainTheme, render: { message: {} } });
    } catch {
      return PI_BOX;
    }
  };
  // Registered WITHOUT a measurement seam: the card cannot measure, so it throws instead of
  // answering rows wider than the terminal, and the shell API draws Pi's box.
  const noSeam = registerMessageCards({ theme: plainTheme });
  assert.equal(noSeam.registered, true, 'a host without a seam still registers the design');
  assert.equal(drawThrough(designFor(noSeam, EXPLORATION)), PI_BOX, 'no metrics seam');
  // A seam that is asked per paint and answers nothing usable is the same no.
  const lateSeam = registerMessageCards({ metrics: () => undefined, theme: plainTheme });
  assert.equal(drawThrough(designFor(lateSeam, EXPLORATION)), PI_BOX, 'a seam that answers nothing');
  // The seam arriving later draws the card, with no re-registration.
  let seam;
  const arriving = registerMessageCards({ metrics: () => seam, theme: plainTheme });
  assert.equal(drawThrough(designFor(arriving, EXPLORATION)), PI_BOX, 'still nothing to measure');
  seam = metrics;
  assert.match(drawThrough(designFor(arriving, EXPLORATION))[0], /^╭─ ⌕ Exploration budget/u, 'the seam is read on every paint');
});

test('a hostile message or context is never turned into rows that break the frame', () => {
  const outcome = registered();
  const design = designFor(outcome, EXPLORATION);
  const context = { width: 70, customType: EXPLORATION, theme: plainTheme, render: { message: {} } };
  // Not an array, no rows at all, and members that are not rows: the card still draws, and every
  // row it answers is a string.
  for (const lines of ['garbage', undefined, [], [null, 42, {}, 'the message']]) {
    const rows = design.apply(lines, context);
    assert.ok(Array.isArray(rows));
    for (const row of rows) assert.equal(typeof row, 'string');
  }
  assert.ok(design.apply([null, 42, {}, 'the message'], context).some((row) => unpaint(row).includes('the message')));
  // A theme that throws repaints nothing rather than breaking the render loop.
  const throwing = { fg: () => { throw new Error('boom'); }, bg: () => { throw new Error('boom'); } };
  assert.throws(() => design.apply(plainBody(EXPLORATION, STARTED), { ...context, theme: throwing }));
});
