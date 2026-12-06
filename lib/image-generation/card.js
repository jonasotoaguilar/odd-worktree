'use strict';
// image-generation S3, and the card half of S4: `image_generate` drawn on this package's card
// substrate (`lib/shell-card.js`), in whichever style the shell has chosen.
//
// The tool ships no renderer of its own, so Pi draws its plain default box and the conversation's
// card style (neon or float) never reaches it. This module is the drawing half;
// `lib/image-generation/card-resolver.js` decides WHEN it is used — only while the shell API's
// `Card tool` line answers `activity` for the tool being drawn. It is shaped like the jobs card
// (`lib/jobs-card.js`), which draws the four job tools for the same reason, and shares its helpers
// (tone, expand hint, theme fallback, result text, the bounded body preview), so the cards read as
// one family.
//
// What the card states is what the call and its answer already say:
//   * the HEADING is the tool's name, and — once the answer exists — the model it sent with the
//     thinking level that model runs at (`codex:gpt-6-astra · medium`, S4). The model is chosen by
//     `/image-generation`, never by the call, so it is only known from the answer's own summary line
//     (`image_generate · codex:gpt-6-astra · medium · image/png · N bytes`); the answer hands it to
//     the heading through the one `context.state` cell the host shares between the two slots, the
//     same cell `markCardResult` writes. A model with no thinking level states none.
//   * the BODY is the prompt the call asked for, and the `saved:` path the answer printed with the
//     image size beside it — bounded collapsed, whole once the reader expands the card, and withheld
//     at the `minimal` card content level, exactly as the other cards of this package are.
//
// What the card never decides:
//   * COLOUR. Every cell is a theme role handed to the injected `theme.fg`; no palette and no raw
//     escape sequence is written here, and the frame keeps the TONE's role whenever the tone owns the
//     box, so a running call is never painted in an identity colour.
//   * MEASUREMENT. The substrate clips, wraps and pads plain text and paints it afterwards.
//   * STATE. The tone follows the host's own flags (`isPartial`, `isError`), the expanded view is the
//     host's own `expanded`, the elapsed time its own `durationMs`.
//   * THE TOOL. Nothing is registered, executed or shadowed here: the arguments and the answer are
//     only read. No settings document is opened — the card has no model of its own to consult.
//
// Rendering never throws: a theme, an argument or an answer that fails hands the row back to Pi's
// own drawing (`lib/file-card.js` reproduces it) instead of breaking the session's transcript.

const {
  CARD_TONE,
  cardAwaitingResult,
  cardBodyRows,
  cardBottom,
  cardElapsed,
  cardInnerWidth,
  cardRunningLine,
  cardTopLine,
  cardTopRows,
  floatRows,
  markCardResult,
} = require('../shell-card.js');
const {
  PREVIEW_ROWS,
  cardTone,
  component,
  expandHint,
  fileResultRows,
  hostFallbackRows,
  optionFlag,
  resultText,
  themeFor,
} = require('../file-card.js');
// Text as a card draws it: terminal sequences gone, however the model or the tool wrote it.
const { cardText } = require('../codegraph-card-preview.js');

/** The one tool this card owns: the image tool, registered by `lib/image-generation/tool.js`. */
const IMAGE_TOOL = 'image_generate';
/** The identity the heading and the closed box wear. */
const IMAGE_MARK = '▣';
const IMAGE_TITLE_ROLE = 'syntaxType';
// The one separator between the parts of the answer's summary line (and of the heading detail).
const SEPARATOR = ' · ';
const SAVED_PREFIX = 'saved: ';
const BYTES_SUFFIX = ' bytes';
// What the answer's summary line is made of: `image_generate · <model>[ · <thinking>] · image/<fmt> · N bytes`.
const MIME_PATTERN = /^image\/[a-z0-9][a-z0-9.+-]*$/iu;
const BYTES_PATTERN = /^\d+ bytes$/u;
/**
 * The cell the result half writes and the call half reads: the model a call sent is only known from
 * the answer, and the answer arrives after the call was already drawn. `context.state` is the host's
 * own cell shared by the two slots — the very object `markCardResult` writes — and the host builds
 * the result component before it renders the pass, so the heading above carries the model on the
 * same frame the answer first appears.
 */
const ANSWER_MARK = Symbol.for('gentle-pi.image-card-answer');

const asObject = (value) => (value !== null && typeof value === 'object' ? value : {});

/**
 * The answer an `image_generate` result states, read from the text the tool prints, or `undefined`
 * when it states none this card can draw (a refusal, an answer that was cut, anything else).
 *
 * `<tool> · <model>[ · <thinking>] · image/<fmt> · N bytes` is the summary line — the model, then the
 * thinking level only when the model has one, then the MIME and the byte count — and
 * `saved: <path>` is the line under it. Every further line the tool printed is kept in `notes`.
 */
function imageAnswer(value) {
  try {
    if (typeof value !== 'string' || value.length === 0) return undefined;
    const lines = cardText(value).replace(/\r\n/gu, '\n').split('\n').map((line) => line.trimEnd());
    const first = lines.findIndex((line) => line.trim() !== '');
    if (first === -1) return undefined;
    const parts = lines[first].trim().split(SEPARATOR);
    if (parts.length < 4 || parts[0] !== IMAGE_TOOL) return undefined;
    const mime = parts.findIndex((part) => MIME_PATTERN.test(part));
    // The MIME and the byte count close the line, and at least a model stands in front of them.
    if (mime < 2 || mime !== parts.length - 2) return undefined;
    if (!BYTES_PATTERN.test(parts[mime + 1])) return undefined;
    const named = parts.slice(1, mime);
    if (named.length > 2 || named[0].length === 0) return undefined;
    const thinking = named.length === 2 ? named[1] : '';
    // Without its `saved:` line the answer states no file, so it is not an answer this card draws.
    const saved = lines.findIndex((line, index) => index > first && line.startsWith(SAVED_PREFIX));
    if (saved === -1) return undefined;
    const path = lines[saved].slice(SAVED_PREFIX.length).trim();
    if (path.length === 0) return undefined;
    return {
      model: named[0],
      ...(thinking.length === 0 ? {} : { thinking }),
      mimeType: parts[mime],
      bytes: parts[mime + 1].slice(0, -BYTES_SUFFIX.length),
      path,
      notes: lines.slice(saved + 1).map((line) => line.trim()).filter((line) => line.length > 0),
    };
  } catch {
    return undefined;
  }
}

/** The model with its thinking level beside it, and the model alone when it has none (S4). */
function imageModelText(answer) {
  const value = asObject(answer);
  const model = typeof value.model === 'string' ? value.model : '';
  const thinking = typeof value.thinking === 'string' && value.thinking.length > 0 ? value.thinking : '';
  if (model.length === 0) return '';
  return thinking.length === 0 ? model : `${model}${SEPARATOR}${thinking}`;
}

/** The prompt the call asked for, as one plain block: sequences gone, no blank rows around it. */
function imagePrompt(args) {
  const prompt = asObject(args).prompt;
  if (typeof prompt !== 'string') return '';
  const lines = cardText(prompt).replace(/\r\n/gu, '\n').split('\n').map((line) => line.trimEnd());
  while (lines.length > 0 && lines[0].trim() === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  return lines.join('\n');
}

/** The answer's own row: the saved path with the image size the summary line stated. */
function imageSavedRow(answer) {
  return `${SAVED_PREFIX}${answer.path}${SEPARATOR}${answer.bytes}${BYTES_SUFFIX}`;
}

/** What the answer half states: the saved row collapsed, and every line the tool printed once expanded. */
function imageAnswerBody(answer, expanded) {
  return expanded === true ? [imageSavedRow(answer), ...answer.notes].join('\n') : imageSavedRow(answer);
}

/** The cell shared by the two slots, always an object to read from. */
function sharedAnswer(state) {
  return asObject(asObject(state)[ANSWER_MARK]);
}

/**
 * Hands the model the answer named to the call half (S4). A result this card cannot read is recorded
 * as such, so the heading above never keeps a card frame around rows the host will draw itself.
 */
function rememberAnswer(state, answer) {
  if (state === null || typeof state !== 'object') return;
  if (answer === undefined) {
    state[ANSWER_MARK] = Object.freeze({ unreadable: true });
    return;
  }
  state[ANSWER_MARK] = Object.freeze({
    model: answer.model,
    ...(answer.thinking === undefined ? {} : { thinking: answer.thinking }),
  });
}

// ---- the drawing ----

/**
 * The body rows of either half: the caller's PLAIN text, bounded collapsed, whole expanded and
 * withheld at the `minimal` level (`fileResultRows`, the reader every card of this package shares).
 */
function bodyRows(text, expanded, content, tone, paint, inner, metrics) {
  if (text === '') return [];
  const rows = fileResultRows({ text, expanded: expanded === true, failed: false, content, width: cardInnerWidth(inner), theme: paint });
  if (rows.length === 0) return [];
  const role = rows[0].role;
  return cardBodyRows(rows.map((row) => row.text), tone, paint, inner, expanded === true ? { expanded: true, role } : { previewRows: PREVIEW_ROWS, role }, metrics);
}

/**
 * The call half: the tool's name and — once the answer is known — the model with its thinking level,
 * over the prompt the call asked for. Plain rows for one width, rebuilt on every frame.
 */
function imageCallCardRows(args, shared, context, paint, metrics, width, content) {
  const ctx = asObject(context);
  const model = shared.unreadable === true ? '' : imageModelText(shared);
  const expanded = ctx.expanded === true;
  const pending = ctx.isPartial !== false;
  const failed = ctx.isError === true;
  const tone = cardTone(failed, pending);
  // A running or failed call offers no expand affordance: nothing settled is behind it.
  const hint = pending || failed ? undefined : expandHint(ctx, expanded);
  const card = {
    glyph: IMAGE_MARK,
    title: IMAGE_TOOL,
    ...(model.length === 0 ? {} : { subtitle: model }),
    labelBold: true,
    tone,
    titleRole: IMAGE_TITLE_ROLE,
    railRole: IMAGE_TITLE_ROLE,
  };
  const prompt = imagePrompt(args);
  return floatRows(tone, paint, width, (inner) => {
    const head = expanded
      ? cardTopRows(card, paint, inner, hint, metrics)
      : [cardTopLine(card, paint, inner, hint, undefined, metrics)];
    const body = [
      ...bodyRows(prompt, expanded, content, tone, paint, inner, metrics),
      ...(pending && !failed ? [cardRunningLine(tone, paint, inner, metrics)] : []),
    ];
    // The result that follows owns the closing rule; a call still waiting for it closes its own
    // frame, so a running row never floats outside one.
    const bottom = cardAwaitingResult(ctx) ? cardBottom(tone, paint, inner, undefined, metrics) : undefined;
    return { head, body, bottom };
  }, card.railRole);
}

/**
 * The answer half: the saved path with the image size, and the rest of the answer once expanded,
 * continuing the frame the call opened.
 */
function imageResultCardRows(answer, partial, expanded, context, paint, metrics, width, content) {
  const ctx = asObject(context);
  // A failed answer never reaches this row: the slot hands it to the host's own drawing instead, so
  // the only two states here are still streaming and settled.
  const tone = partial ? CARD_TONE.WARNING : CARD_TONE.INFO;
  return floatRows(tone, paint, width, (inner) => {
    const body = bodyRows(imageAnswerBody(answer, expanded), expanded, content, tone, paint, inner, metrics);
    // A streamed result is not finished: the closing rule (and the time on it) belongs to the final
    // one, which the host renders when the call settles.
    const bottom = partial ? undefined : cardBottom(tone, paint, inner, cardElapsed(ctx.durationMs), metrics);
    // The call above owns the heading, so the float style still sets this body off from it with its
    // separator row, and the result continues the same box.
    return { body, bottom, afterHeading: true };
  }, IMAGE_TITLE_ROLE);
}

/**
 * The rows Pi's own drawing states for one half while the line says anything but `activity`, or for
 * an answer this card cannot read: the host's fallback text inside the host's own box, reproduced by
 * `lib/file-card.js` because Pi builds those rows inside its own component and publishes neither.
 */
function hostRows(slot, seams, shell, context, paint, width, input) {
  return hostFallbackRows({ slot, tool: IMAGE_TOOL, ...input, width, context, paint, seams, shell });
}

/**
 * The call slot. The switch, the seams and the measurement are all read INSIDE the component's
 * build, which the host runs on every frame: a card already on screen repaints when the shell API's
 * `Card tool` line changes, and while it says anything but `activity` the component draws what Pi
 * draws for a tool with no renderer at all.
 */
function imageCallSlot(seams, shell) {
  return (args, theme, context) => {
    try {
      const ctx = asObject(context);
      const callArgs = args === undefined ? ctx.args : args;
      const paint = themeFor(theme, seams.theme);
      return component((width) => {
        const metrics = seams.metrics();
        const shared = sharedAnswer(ctx.state);
        if (metrics === undefined || !seams.enabled() || shared.unreadable === true) {
          return hostRows('call', seams, shell, ctx, paint, width, { args: callArgs });
        }
        return imageCallCardRows(callArgs, shared, ctx, paint, metrics, width, seams.content());
      });
    } catch {
      return { render: () => [], invalidate() {} };
    }
  };
}

/**
 * The answer slot: the saved path with the image size, and the whole answer once expanded. The
 * switch is read in here too, for the reason the call slot states, and off it draws the host's own
 * result fallback.
 */
function imageResultSlot(seams, shell) {
  return (result, options, theme, context) => {
    try {
      const ctx = asObject(context);
      const paint = themeFor(theme, seams.theme);
      const failed = asObject(result).isError === true || optionFlag(options, ctx, 'isError');
      const partial = optionFlag(options, ctx, 'isPartial');
      const expanded = optionFlag(options, ctx, 'expanded');
      // The state the host's own box is painted in, decided once per render exactly as the host
      // decides its own background: still streaming, then failed, then success.
      const boxContext = { ...ctx, isPartial: partial, isError: failed, expanded };
      // S4: the answer is the only place the model is stated, so it is handed to the call half
      // BEFORE the host renders either of them — the host builds this component when the update
      // arrives and renders the pass afterwards.
      const answer = failed ? undefined : imageAnswer(resultText(result));
      rememberAnswer(ctx.state, answer);
      markCardResult(ctx.state);
      return component((width) => {
        const metrics = seams.metrics();
        if (metrics === undefined || !seams.enabled() || answer === undefined) {
          // The box's closing blank belongs to the result, which follows the call above it.
          return hostRows('result', seams, shell, boxContext, paint, width, { result });
        }
        return imageResultCardRows(answer, partial, expanded, ctx, paint, metrics, width, seams.content());
      });
    } catch {
      return { render: () => [], invalidate() {} };
    }
  };
}

module.exports = {
  IMAGE_MARK,
  IMAGE_TITLE_ROLE,
  IMAGE_TOOL,
  imageAnswer,
  imageCallSlot,
  imageResultSlot,
};
