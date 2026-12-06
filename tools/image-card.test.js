'use strict';
// image-generation S3, and the card half of S4: `image_generate` drawn on this package's own card
// substrate (`lib/shell-card.js`).
//
// The tool ships no renderer of its own, so Pi draws its plain default box and the conversation's
// card style never reaches it — the job the jobs card solved for `bash_background`, `monitor`,
// `job_stop` and `job_list`. While the shell API's `Card tool` line answers with this package's
// activity design for the tool, the call and its answer are drawn here; every other answer hands
// the row back to what Pi draws for a tool with a definition and no renderer, reproduced below
// from the host's own source and independently of this package's implementation.
//
// The card reads only what the tool already prints: its answer's first line
// (`image_generate · codex:gpt-6-astra · medium · image/png · N bytes`), the `saved: <path>` line
// under it and the prompt the call carried. The model and its thinking level head the card; the
// prompt and the saved path with the image size are its body.
//
// Every case goes through the public surface: the pure reader (`imageAnswer`), the resolver
// `createImageCardResolver` hands back, and the rows a component draws for a width. Nothing reads
// module-internal state, a settings document, a network or a terminal.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { after, afterEach, beforeEach, test } = require('node:test');

const {
  IMAGE_MARK,
  IMAGE_TITLE_ROLE,
  IMAGE_TOOL,
  imageAnswer,
} = require('../lib/image-generation/card.js');
const { createImageCardResolver, registerImageCard } = require('../lib/image-generation/card-resolver.js');
const { applyBashActivityHeading, toolsActivityDesign } = require('../lib/bash-design.js');
const { CARD_CONTENT, CARD_CONTENT_SLOT } = require('../lib/card-content.js');
const { CARD_STYLE, CARD_STYLE_SLOT } = require('../lib/card-style.js');

// ---- the injected text seam (fakes: plain ASCII, each character one column) ----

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
        if ([...candidate].length <= width) {
          current = candidate;
          continue;
        }
        if (current !== '') {
          lines.push(current);
          current = '';
        }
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

// The host's own palette, as far as a test can see it: every role is named and bold is its own tag,
// so the rows this package hands back can be compared with the host's drawing byte for byte.
const hostTheme = {
  fg: (role, value) => `<${role}>${value}</${role}>`,
  bg: (role, value) => `<${role}>${value}</${role}>`,
  bold: (value) => `<bold>${value}</bold>`,
};

/** The text a cell draws, with the ANSI a real theme paints and the tags the fake theme wraps removed. */
const unpaint = (value) => stripAnsi(value).replace(/<\/?[a-zA-Z][a-zA-Z0-9]*>/g, '');
/** The heading as the reader reads it: the mark, the title and the detail, without the frame. */
const label = (rows) => unpaint(rows[0]).replace(/^╭─ /, '').replace(/ ─*╮$/, '');
/** The visible content of one body row, without the neon frame. */
const bodyText = (row) => unpaint(row).replace(/^│ /, '').replace(/ +│$/, '');
/** The body rows of a card, frame and closing rule left out. */
const bodyRows = (rows) => rows.slice(0, -1).map(bodyText);

/** Every row the card draws must be exactly the width the host asked for. */
function assertFramed(rows, width) {
  for (const row of rows) assert.equal(metrics.visibleWidth(unpaint(row)), width, `"${unpaint(row)}" is not ${width} wide`);
}

// ---- the switch: the shell API's `Card tool` line ----

const SHELL_API_SLOT = Symbol.for('odd-worktree/shell-api/v1');
const ACTIVITY_DESIGN_ID = 'odd-worktree.bash-activity';
const ACTIVITY = Object.freeze({ kind: 'design', design: { id: ACTIVITY_DESIGN_ID } });

function publishShellApi(selection, asked = []) {
  globalThis[SHELL_API_SLOT] = {
    schema: 'odd-worktree/shell-api',
    version: 1,
    VERSION: '0.12.1',
    registerToolDesign: () => () => {},
    resolveToolDesignSelection(tool) {
      asked.push(tool);
      return typeof selection === 'function' ? selection(tool) : selection;
    },
  };
  return asked;
}

beforeEach(() => {
  globalThis[CARD_STYLE_SLOT] = CARD_STYLE.NEON;
  delete globalThis[CARD_CONTENT_SLOT];
  publishShellApi(ACTIVITY);
});
afterEach(() => {
  delete globalThis[SHELL_API_SLOT];
});
after(() => {
  delete globalThis[CARD_STYLE_SLOT];
  delete globalThis[CARD_CONTENT_SLOT];
  delete globalThis[SHELL_API_SLOT];
});

// ---- what the tool prints ----

const PROMPT = 'a red fox head logo, flat vector';
const SAVED = '/home/jona/.pi/agent/generated-images/s-1/img-8f3a.png';
const DESTINATION = 'The original is saved at that path and is never overwritten. It lives in Pi\'s generated-images directory, in this session\'s own folder; pass `saveDir` to save it somewhere else.';

// A subscription answer, with the thinking level the selected model runs at (S4).
const CODEX = [
  'image_generate · codex:gpt-6-astra · medium · image/png · 1536000 bytes',
  `saved: ${SAVED}`,
  DESTINATION,
].join('\n');
// A model with no thinking level: the summary line carries no effort at all.
const NO_THINKING = [
  'image_generate · codex:gpt-image-1 · image/png · 987 bytes',
  `saved: ${SAVED}`,
].join('\n');
// What a local model reports: the seed it used rides the answer too.
const LOCAL = [
  'image_generate · local:sd-tiny · image/png · 4096 bytes',
  `saved: ${SAVED}`,
  'seed: 12345 — the same prompt, size and seed reproduce this image.',
].join('\n');
// A refusal: the tool states one fixed sentence and no image at all.
const REFUSAL = 'image_generate has no image provider configured: connect one in /image-generation.';


// ---- driving one row the way the host does ----

/** What the chain resolved for the tool: `image_generate` ships no renderer, so nothing does. */
const PI_DEFAULT = Object.freeze({ marker: 'pi default' });

function cardFor(options = {}) {
  const registered = [];
  const cards = createImageCardResolver({
    metrics,
    theme: plainTheme,
    registerToolRenderer: (resolver) => registered.push(resolver),
    ...options,
  });
  assert.equal(cards.registered, true, 'the probe accepted the resolver');
  assert.equal(registered.length, 1, 'exactly one resolver reached the host hook');
  return registered[0];
}

const slots = (resolver) => resolver(IMAGE_TOOL, () => PI_DEFAULT);

function callSlot(resolver) {
  const slot = slots(resolver);
  assert.equal(typeof slot.renderCall, 'function', 'the card draws the call');
  return slot.renderCall;
}

function resultSlot(resolver) {
  const slot = slots(resolver);
  assert.equal(typeof slot.renderResult, 'function', 'the card draws the result');
  return slot.renderResult;
}

const args = (extra = {}) => ({ prompt: PROMPT, ...extra });

/** The call half, painted with the state cell the host shares with the result half. */
function callRows(resolver, callArgs, theme = plainTheme, width = 100, context = {}) {
  return callSlot(resolver)(callArgs, theme, { args: callArgs, isPartial: false, state: {}, ...context }).render(width);
}

/**
 * One settled pass, in the order the host runs it: the result component is BUILT when its update
 * arrives (`updateDisplay`), and only then does the pass render the call and the result — which is
 * what lets the answer hand the model to the heading above it.
 */
function paintBoth(resolver, callArgs, text, { expanded = false, isPartial = false, durationMs, width = 100, theme = plainTheme } = {}) {
  const state = {};
  const result = { content: [{ type: 'text', text }], details: {} };
  const call = callSlot(resolver)(callArgs, theme, { args: callArgs, isPartial, expanded, state, durationMs });
  const settled = resultSlot(resolver)(result, { isPartial, expanded }, theme, { args: callArgs, isPartial, expanded, state, durationMs });
  return { call, result: settled, callRows: call.render(width), resultRows: settled.render(width) };
}

// ---- Pi's own drawing, for a tool with a definition and no renderer ----
//
// Reproduced from the host's source and independently of this package: `contentBox` is
// `new Box(1, 1, bgFn)` with the `outputPad` columns of horizontal padding and `addChild`s
// `createCallFallback()` — `formatToolCallWithArgs(toolName, args, theme, expanded)` — and, once the
// result exists, `createResultFallback()`; `Box.render` draws one painted blank row above, the
// children padded to the full width, and one blank below.

/** `formatToolCallWithArgs`: the bold name, then `key=value` pairs — or one `key: value` row each. */
function piCallText(tool, callArgs, expanded) {
  const header = hostTheme.fg('toolTitle', hostTheme.bold(tool));
  if (callArgs === null || callArgs === undefined) return header;
  const entries = typeof callArgs === 'object' && !Array.isArray(callArgs) ? Object.entries(callArgs) : [['args', callArgs]];
  if (entries.length === 0) return header;
  if (expanded) {
    const lines = entries.map(([key, value]) => {
      const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? String(value);
      return `  ${key}: ${text.replace(/\t/g, '   ').replace(/\r/g, '').split('\n').join('\n    ')}`;
    });
    return `${header}\n${hostTheme.fg('muted', lines.join('\n'))}`;
  }
  const pairs = entries.map(([key, value]) => `${key}=${JSON.stringify(value) ?? String(value)}`).join(' ');
  const preview = pairs.length > 100 ? `${pairs.slice(0, 97)}...` : pairs;
  return `${header} ${hostTheme.fg('muted', preview)}`;
}

/** `createResultFallback`: the result's text parts, ten rows collapsed, and the host's expand hint. */
function piResultText(result, context) {
  const output = result.content.filter((part) => part.type === 'text').map((part) => part.text || '').join('\n');
  if (output === '') return undefined;
  const lines = output.split('\n');
  const shown = context.expanded === true ? lines : lines.slice(0, 10);
  const remaining = lines.length - shown.length;
  const text = shown.map((line) => hostTheme.fg('toolOutput', line)).join('\n');
  if (remaining <= 0) return text;
  return `${text}${hostTheme.fg('muted', `\n... (${remaining} more lines,`)} ${context.keyHint('app.tools.expand', 'to expand')}${hostTheme.fg('muted', ')')}`;
}

/** `Text(text, 0, 0).render(width)`: tabs are three spaces, wrapped, every row padded to the width. */
function piTextRows(text, width) {
  if (text.trim() === '') return [];
  return metrics.wrapTextWithAnsi(text.replace(/\t/g, '   '), Math.max(1, width))
    .map((row) => row + ' '.repeat(Math.max(0, width - metrics.visibleWidth(row))));
}

/** The host's box around the given children, exactly as `Box.render` draws it for this state. */
function piBox(childTexts, width, context) {
  const pad = context.outputPad ?? 1;
  const role = context.isPartial !== false ? 'toolPendingBg' : context.isError === true ? 'toolErrorBg' : 'toolSuccessBg';
  const contentWidth = Math.max(1, width - pad * 2);
  const rows = childTexts.flatMap((text) => piTextRows(text, contentWidth));
  if (rows.length === 0) return [];
  const painted = (line) => hostTheme.bg(role, line + ' '.repeat(Math.max(0, width - metrics.visibleWidth(line))));
  return [painted(''), ...rows.map((row) => painted(' '.repeat(pad) + row)), painted('')];
}

/** The key hint the host paints into a fallback result, the same seam the cards read. */
const keyHint = (_id, text) => `[${text}]`;
const SETTLED = Object.freeze({ isPartial: false, expanded: false, outputPad: 1, keyHint });

/** What Pi draws for one settled row: the call's fallback and the result's, in one box. */
function piSettledRows(callArgs, text, context, width) {
  const children = [piCallText(IMAGE_TOOL, callArgs, context.expanded === true)];
  const fallback = piResultText({ content: [{ type: 'text', text }], details: {} }, context);
  if (fallback !== undefined) children.push(fallback);
  return piBox(children, width, context);
}

/** One pass of Pi's own component: the result half is built first, then both halves render. */
function piPass(resolver, callArgs, text, context, width) {
  const state = {};
  const options = { isPartial: context.isPartial === true, expanded: context.expanded === true };
  const result = resultSlot(resolver)({ content: [{ type: 'text', text }], details: {} }, options, hostTheme, { args: callArgs, state, ...context });
  const call = callSlot(resolver)(callArgs, hostTheme, { args: callArgs, state, ...context });
  return [...call.render(width), ...result.render(width)];
}

// ---- S4: the answer's own line is the only thing the card reads for the model ----

test('S4: the answer\'s summary line is parsed, and a model with no thinking level states none', () => {
  assert.deepEqual(imageAnswer(CODEX), {
    model: 'codex:gpt-6-astra',
    thinking: 'medium',
    mimeType: 'image/png',
    bytes: '1536000',
    path: SAVED,
    notes: [DESTINATION],
  });
  const plain = imageAnswer(NO_THINKING);
  assert.equal(plain.model, 'codex:gpt-image-1', 'the model is stated');
  assert.equal(Object.hasOwn(plain, 'thinking'), false, 'and a model without a thinking level carries no thinking field at all');
  assert.deepEqual(plain.notes, [], 'the answer states nothing after the saved path');
  // A local answer keeps the note it prints, and states no thinking level either.
  assert.deepEqual(imageAnswer(LOCAL), {
    model: 'local:sd-tiny',
    mimeType: 'image/png',
    bytes: '4096',
    path: SAVED,
    notes: ['seed: 12345 — the same prompt, size and seed reproduce this image.'],
  });

  // Anything that is not the tool's own summary line is no answer at all: the card draws the
  // host's rows instead of inventing a model.
  for (const value of [
    REFUSAL,
    '',
    'image_generate · codex:gpt-6-astra · image/png',
    'image_generate · codex:gpt-6-astra · medium · image/png',
    'image_generate · codex:gpt-6-astra · medium · image/png · many bytes',
    'image_generate · codex:gpt-6-astra · medium · text/plain · 12 bytes',
    `saved: ${SAVED}`,
    'image_generate · a · b · c · image/png · 12 bytes',
    { content: 'nope' },
    42,
    undefined,
  ]) {
    assert.equal(imageAnswer(value), undefined, String(value));
  }
  // The saved line is what carries the path: without it there is no answer to draw.
  assert.equal(imageAnswer('image_generate · codex:gpt-6-astra · medium · image/png · 12 bytes'), undefined);
});

// ---- S3, S4: the heading ----

test('S3, S4: the heading is the tool name, then the model with the thinking level beside it', () => {
  const heading = (text) => label(paintBoth(cardFor(), args(), text).callRows);
  assert.equal(heading(CODEX), `${IMAGE_MARK} image_generate · codex:gpt-6-astra · medium`, 'one heading: the tool, then the model and its thinking level');
  assert.equal(heading(NO_THINKING), `${IMAGE_MARK} image_generate · codex:gpt-image-1`, 'a model with no thinking level shows no thinking field');
  assert.doesNotMatch(heading(NO_THINKING), / · medium/, 'and nothing is invented for it');
  assert.equal(heading(LOCAL), `${IMAGE_MARK} image_generate · local:sd-tiny`, 'the same for a local model');

  // The mark, the title and the box wear the identity's role — never a colour written down here.
  const painted = paintBoth(cardFor(), args(), CODEX, { theme: taggedTheme }).callRows;
  assert.equal(IMAGE_MARK, '▣');
  assert.equal(IMAGE_TITLE_ROLE, 'syntaxType');
  assert.ok(painted[0].includes(`<${IMAGE_TITLE_ROLE}>${IMAGE_MARK}</${IMAGE_TITLE_ROLE}>`), 'the mark wears the identity role');
  assert.ok(painted[0].includes('<muted>'), 'the model is the muted detail');
  assert.equal(unpaint(painted[0]).includes(String.fromCharCode(27)), false, 'and no cell carries an escape of its own');

  // Before the answer exists the model is not known, and the card does not guess one.
  assert.equal(label(callRows(cardFor(), args())), `${IMAGE_MARK} image_generate`, 'the call states what it knows: the tool it runs');
});

// ---- S3: the body ----

test('S3: the body states the prompt the call asked for and the saved path with the image size', () => {
  const both = paintBoth(cardFor(), args(), CODEX, { width: 100 });
  assert.deepEqual(both.callRows.slice(1).map(bodyText), [PROMPT], 'the call states the prompt it asked for');
  assert.deepEqual(bodyRows(both.resultRows), [`saved: ${SAVED} · 1536000 bytes`], 'the answer states the saved path with the image size');
  assert.match(both.resultRows.at(-1), /^╰/, 'and the result closes the frame the call opened');
  assert.equal(both.callRows.some((row) => row.startsWith('╰')), false, 'the call never closes it');
  assertFramed(both.callRows, 100);
  assertFramed(both.resultRows, 100);

  // The prompt is drawn once: the answer's own note waits for the reader to expand the card.
  assert.doesNotMatch(bodyRows(both.resultRows).join('\n'), /It lives in Pi's generated-images directory/, 'the note is not the collapsed body');

  // A call whose prompt is empty is still a card: the heading states the tool and nothing else.
  assert.deepEqual(callRows(cardFor(), {}).map(bodyText).slice(0, -1), [], 'no prompt, no invented body row');
});

test('S3: expanding draws the whole prompt and the whole answer the tool printed', () => {
  const both = paintBoth(cardFor(), args({ saveDir: '/tmp/gen' }), CODEX, { expanded: true, width: 100 });
  assert.deepEqual(both.callRows.slice(1).map(bodyText), [PROMPT], 'the call keeps its prompt');
  assert.deepEqual(bodyRows(both.resultRows), [`saved: ${SAVED} · 1536000 bytes`, ...metrics.wrapTextWithAnsi(DESTINATION, 96)], 'expanded, the answer states everything it printed');
  assertFramed([...both.callRows, ...both.resultRows], 100);
});

test('S3: the card honors the card content level the other cards honor', () => {
  globalThis[CARD_CONTENT_SLOT] = CARD_CONTENT.MINIMAL;
  try {
    const quiet = paintBoth(cardFor(), args(), CODEX, { width: 80 });
    assert.deepEqual(quiet.callRows.slice(1).map(bodyText), [], 'the minimized call draws the heading alone');
    assert.deepEqual(bodyRows(quiet.resultRows), [], 'and the minimized answer draws no body');
    assert.match(quiet.resultRows.at(-1), /^╰/, 'the frame still closes');
    // Expanding is the reader's own ask, so the rows arrive at either level.
    const expanded = paintBoth(cardFor(), args(), CODEX, { expanded: true, width: 80 });
    assert.deepEqual(expanded.callRows.slice(1).map(bodyText), [PROMPT], 'expanded, the prompt is back');
    assert.match(bodyRows(expanded.resultRows)[0], /^saved: /, 'and so is the answer');
  } finally {
    delete globalThis[CARD_CONTENT_SLOT];
  }
  // Back at the default level the same components draw the body again.
  const restored = paintBoth(cardFor(), args(), CODEX, { width: 80 });
  assert.deepEqual(restored.callRows.slice(1).map(bodyText), [PROMPT]);
});

// ---- S3: the frame, the state and the two styles ----

test('S3: a running call is the warning tone, closes its frame, and the answer closes the settled one', () => {
  const running = callRows(cardFor(), args(), taggedTheme, 60, { isPartial: true });
  assert.match(running[0], /^<warning>╭<\/warning>/, 'pending is the warning tone');
  assert.deepEqual(running.slice(1, -1).map(bodyText), [PROMPT, 'running…'], 'the prompt it asked for, and that it is running');
  assert.match(running.at(-1), /^<warning>╰/, 'a call with no answer yet closes its own frame');
  assertFramed(running, 60);

  // A streamed answer is not finished: the closing rule belongs to the final one.
  const partial = paintBoth(cardFor(), args(), CODEX, { isPartial: true, width: 100 });
  assert.equal(partial.resultRows.some((row) => /^╰/.test(unpaint(row))), false, 'a streamed result does not close the frame yet');
  assert.deepEqual(partial.resultRows.map(bodyText), [`saved: ${SAVED} · 1536000 bytes`], 'and it already states what it has');

  const settled = paintBoth(cardFor(), args(), CODEX, { width: 60, durationMs: 1200 });
  assert.match(settled.resultRows.at(-1), / 1\.2s ╯$/u, 'the elapsed time rides the closing rule');
  assert.equal(settled.callRows.some((row) => row.startsWith('╰')), false, 'the call never closes the frame the result owns');
});

test('S3: one card in both styles, and every row fits the width the host asked for', () => {
  for (const style of [CARD_STYLE.NEON, CARD_STYLE.FLOAT]) {
    globalThis[CARD_STYLE_SLOT] = style;
    for (const width of [0, 1, 2, 3, 5, 9, 12, 24, 40, 70, 120]) {
      const drawn = [
        ...callRows(cardFor(), args(), bandTheme, width),
        ...callRows(cardFor(), args(), bandTheme, width, { isPartial: true }),
        ...paintBoth(cardFor(), args(), CODEX, { width }).resultRows,
        ...paintBoth(cardFor(), args(), CODEX, { width, expanded: true }).resultRows,
      ];
      for (const row of drawn) assert.ok(metrics.visibleWidth(unpaint(row)) <= width, `${style} ${width}: "${unpaint(row)}" overflows`);
      if (width >= 24) assertFramed(drawn, width);
    }
  }
  globalThis[CARD_STYLE_SLOT] = CARD_STYLE.NEON;
  const neon = paintBoth(cardFor(), args(), CODEX, { width: 100, theme: bandTheme });
  globalThis[CARD_STYLE_SLOT] = CARD_STYLE.FLOAT;
  const float = paintBoth(cardFor(), args(), CODEX, { width: 100, theme: bandTheme });
  globalThis[CARD_STYLE_SLOT] = CARD_STYLE.NEON;
  // The same text in both styles: only the chrome differs.
  const text = (rows) => rows.map((row) => unpaint(row).replace(/[╭╮╰╯─│▎]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | ');
  assert.equal(text(float.callRows), text(neon.callRows), 'one heading, two chromes');
  assert.equal(text(float.resultRows), text(neon.resultRows), 'one body, two chromes');
  assert.equal(float.callRows.some((row) => /[╭╮╰╯]/.test(row)), false, 'float draws no box');
  assert.ok(float.callRows.every((row) => row.includes('\x1b[48;5;240m')), 'the float card paints the tone band');
});

// ---- S3: the switch, read on every paint ----

test('S3: every answer but activity draws what Pi draws for a tool with no renderer, byte for byte', () => {
  const ANSWERS = [
    ['no shell API published', undefined],
    ['the shell API\'s native answer', { kind: 'native' }],
    ['a tool the line does not cover', { kind: 'not-covered' }],
    ['a design that has left the line', { kind: 'missing' }],
    ['another plugin\'s design', { kind: 'design', design: { id: 'acme.tools' } }],
    ['an answer nothing can read', 'garbage'],
  ];
  for (const [name, answer] of ANSWERS) {
    if (answer === undefined) delete globalThis[SHELL_API_SLOT];
    else publishShellApi(() => answer);
    try {
      assert.deepEqual(
        piPass(cardFor(), args(), CODEX, SETTLED, 90),
        piSettledRows(args(), CODEX, SETTLED, 90),
        `${name}: the host's own rows, byte for byte`,
      );
    } finally {
      publishShellApi(ACTIVITY);
    }
  }
  // A shell API too old to carry the reader, and one whose reader throws, are no answer either.
  globalThis[SHELL_API_SLOT] = { schema: 'odd-worktree/shell-api', version: 1, VERSION: '0.6.0', registerToolDesign: () => () => {} };
  assert.deepEqual(piPass(cardFor(), args(), CODEX, SETTLED, 90), piSettledRows(args(), CODEX, SETTLED, 90), 'a shell API older than the reader');
  publishShellApi(() => {
    throw new Error('shell API exploded');
  });
  assert.deepEqual(piPass(cardFor(), args(), CODEX, SETTLED, 90), piSettledRows(args(), CODEX, SETTLED, 90), 'a reader that throws');
  publishShellApi(ACTIVITY);
});

test('S3: a result the card cannot parse hands both halves back to Pi\'s own rows', () => {
  const both = piPass(cardFor(), args(), REFUSAL, SETTLED, 90);
  assert.deepEqual(both, piSettledRows(args(), REFUSAL, SETTLED, 90), 'a refusal is drawn exactly as Pi draws it');
  assert.doesNotMatch(unpaint(both.join('\n')), /▣/, 'and none of the card\'s chrome reaches it');
  // A failed result is the same answer: the host's own rows, and nothing of the card.
  const failed = { ...SETTLED, isError: true };
  const state = {};
  const failedResult = { content: [{ type: 'text', text: REFUSAL }], details: {}, isError: true };
  const result = resultSlot(cardFor())(failedResult, { isPartial: false }, hostTheme, { args: args(), state, ...failed });
  const call = callSlot(cardFor())(args(), hostTheme, { args: args(), state, ...failed });
  assert.deepEqual([...call.render(90), ...result.render(90)], piSettledRows(args(), REFUSAL, failed, 90), 'a failed call is Pi\'s own row too');
});

test('S3: a mounted card repaints when the line flips, in both directions', () => {
  const asked = [];
  publishShellApi(ACTIVITY, asked);
  const resolver = cardFor();
  const state = {};
  // ONE card, mounted: the components the host built before any of this changed.
  const call = callSlot(resolver)(args(), hostTheme, { args: args(), state, isPartial: false, ...SETTLED });
  const result = resultSlot(resolver)({ content: [{ type: 'text', text: CODEX }], details: {} }, { isPartial: false }, hostTheme, { args: args(), state, isPartial: false });
  const on = { call: call.render(90), result: result.render(90) };
  assert.match(unpaint(on.call[0]), /▣ image_generate · codex:gpt-6-astra · medium/, 'the card is drawn while the line says activity');
  // The line is turned off, and the SAME mounted components are repainted.
  publishShellApi(() => ({ kind: 'native' }));
  assert.deepEqual([...call.render(90), ...result.render(90)], piSettledRows(args(), CODEX, SETTLED, 90), 'flipped off, the rows are the host\'s own');
  // And back on, from the same two components.
  publishShellApi(ACTIVITY, asked);
  assert.deepEqual(call.render(90), on.call, 'flipped back on, the card is drawn again, unchanged');
  assert.deepEqual(result.render(90), on.result, 'the result half too');
  // The question is asked per paint and on this package's own tool, never cached at build time.
  assert.ok(asked.every((tool) => tool === IMAGE_TOOL), 'every question names image_generate');
});

// ---- what it claims, and what it must hand back ----

test('S3: no other tool is ever claimed, and the tool itself frames itself', () => {
  const resolver = cardFor();
  for (const tool of ['bash', 'read', 'write', 'edit', 'grep', 'find', 'ls', 'codegraph', 'explore_code', 'bash_background', 'job_list', 'worktree_create', 'image_generate_all', undefined, 42]) {
    assert.equal(resolver(tool, () => PI_DEFAULT), PI_DEFAULT, `${String(tool)} is the host's own row`);
  }
  assert.equal(resolver('read', () => undefined), undefined, 'an unrelated tool whose chain resolved nothing stays nothing');
  for (const slot of [slots(cardFor()), cardFor()(IMAGE_TOOL, () => undefined)]) {
    assert.equal(slot.renderShell, 'self', 'the card frames itself, so the host must not box it too');
    assert.equal(typeof slot.renderCall, 'function');
    assert.equal(typeof slot.renderResult, 'function');
  }
});

test('S3: registerImageCard hands one resolver to the host hook, and a host without the hook loses nothing', () => {
  const handed = [];
  const outcome = registerImageCard({ registerToolRenderer: (resolver) => handed.push(resolver) }, { metrics });
  assert.equal(outcome.registered, true);
  assert.equal(handed.length, 1);
  assert.deepEqual(registerImageCard({}, { metrics }), { registered: false, resolver: undefined });
  assert.deepEqual(registerImageCard(undefined, { metrics }), { registered: false, resolver: undefined });
  const hostile = registerImageCard({ registerToolRenderer: () => { throw new Error('no such hook'); } }, { metrics });
  assert.equal(hostile.registered, false, 'a hook that throws is no hook');
  // The measurement seam is the one requirement, and the factory says which one is missing.
  assert.throws(() => createImageCardResolver({ registerToolRenderer: () => {} }), /metrics/);
  assert.throws(() => createImageCardResolver({ metrics: { ...metrics, wrapTextWithAnsi: undefined }, registerToolRenderer: () => {} }), /wrapTextWithAnsi/);
  // A metrics seam resolved late (the host's TUI package is loaded inside the hook) is read per paint.
  const late = createImageCardResolver({ metrics: () => metrics, theme: plainTheme, registerToolRenderer: () => {} });
  assert.match(unpaint(late.resolver(IMAGE_TOOL, () => undefined).renderCall(args(), plainTheme, { args: args(), isPartial: false }).render(60)[0]), /▣ image_generate/);
  // A host that cannot measure keeps its own drawing: a card measured against nothing is worse.
  const blind = createImageCardResolver({ metrics: () => undefined, theme: plainTheme, registerToolRenderer: () => {} });
  assert.equal(blind.registered, true);
});

test('S3: the `Card tool` line declares image_generate, and the activity design paints nothing for it', () => {
  // The shell API derives coverage from the line's own `tools`, so a tool missing there is a card
  // nobody could ever switch on.
  for (const scopes of [true, false]) {
    const design = toolsActivityDesign({ scopes });
    assert.ok(design.tools.includes(IMAGE_TOOL), `image_generate (scopes: ${scopes})`);
    assert.equal(design.tools.at(-(scopes ? 2 : 1)), IMAGE_TOOL, 'declared last, after the CodeGraph tools');
  }
  // The line is a claim, not a drawing: the design's own rows for an image call come back byte for byte.
  const rows = ['\x1b[2m ▣ image_generate prompt="a red fox" \x1b[22m', ' saved: /tmp/gen/img.png '];
  for (const part of ['call', 'result']) {
    assert.deepEqual(
      applyBashActivityHeading(rows, { width: 60, tool: IMAGE_TOOL, theme: plainTheme, part, render: { args: args(), isPartial: false } }),
      rows,
      `${part} is returned exactly as drawn`,
    );
  }
});

test('S3: a hostile theme, call or result draws nothing instead of breaking the transcript', () => {
  const hostileTheme = {
    fg() {
      throw new Error('Unknown theme color');
    },
  };
  const resolver = cardFor();
  assert.deepEqual(callSlot(resolver)(args(), hostileTheme, { args: args(), isPartial: false }).render(60), [], 'a card that cannot be painted draws no rows');
  assert.doesNotThrow(() => resultSlot(resolver)({ content: [{ type: 'text', text: CODEX }], details: {} }, { isPartial: false }, hostileTheme, { args: args(), state: {} }).render(60));
  for (const value of [undefined, null, 42, {}, [], { prompt: 42 }, { prompt: null }]) {
    assert.doesNotThrow(() => callSlot(resolver)(value, plainTheme, { args: value, isPartial: false }).render(60), String(value));
    assert.doesNotThrow(() => resultSlot(resolver)(value, {}, plainTheme, { args: value }).render(60), String(value));
  }
  // A chain whose next() throws is no chain: the card still draws its own rows.
  assert.doesNotThrow(() => resolver(IMAGE_TOOL, () => {
    throw new Error('chain exploded');
  }).renderCall(args(), plainTheme, { args: args(), isPartial: false }).render(60));
});

test('S3: the modules carry no colour, no escape and no host package', () => {
  for (const file of ['card.js', 'card-resolver.js']) {
    const source = readFileSync(join(__dirname, '..', 'lib', 'image-generation', file), 'utf8');
    assert.doesNotMatch(source, /@earendil-works/, `${file} requires no host package`);
    assert.doesNotMatch(source, /\\u001b|\\x1b|String\.fromCharCode\(27\)/, `${file} writes no escape sequence down`);
    assert.doesNotMatch(source, /#[0-9a-fA-F]{6}\b/, `${file} writes no hexadecimal colour`);
    assert.doesNotMatch(source, /require\(['"](?!\.\.?\/|node:)/, `${file} imports only its own modules and Node builtins`);
    // The card only draws: it registers no tool, runs nothing and adds no command.
    assert.doesNotMatch(source, /registerTool\(|\.execute\b|registerCommand\(/, `${file} registers and runs nothing`);
  }
  // The card never reads a settings document or a file: it draws what the call and its answer state.
  for (const file of ['card.js', 'card-resolver.js']) {
    const source = readFileSync(join(__dirname, '..', 'lib', 'image-generation', file), 'utf8');
    assert.doesNotMatch(source, /node:fs|node:path|node:os|settings\.js/, `${file} reads nothing of the user's`);
  }
});
