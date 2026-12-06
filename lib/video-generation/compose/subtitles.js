'use strict';
// T5 (S5, S6 — video-generation): the subtitle documents a cut is burned in with.
//
// Two writers, both PURE: the same captions, style and size answer the same bytes on every run,
// with no clock, no locale and no filesystem in the way. That is what the burn-in needs — the ASS
// file is an INPUT of the render, so a rerun of the same timeline has to produce the same file.
//
// A caption is `{ text, start, end }` in seconds on the timeline's own clock (`timelineCaptions`
// in `timeline.js` lifts a segment's local times there). The order a document is written in is
// fixed: by `start`, then by `end`, then by the order the caller gave, so two callers that list
// the same captions differently still get the same document.
//
// Text is escaped so no character of a caption can become ASS MARKUP: `{` and `}` open and close an
// override block, so both are escaped, and a line break becomes the ASS hard break `\N`. A
// backslash is written as it came, because a caption that spells `\N` deliberately asks for the
// same break.

// The style one burn-in uses when the caller declares none. Every field of the ASS `Style` line is
// stated, so the line never inherits a renderer default.
const DEFAULT_STYLE = Object.freeze({
  name: 'Default',
  fontName: 'Arial',
  fontSize: 48,
  primaryColour: '&H00FFFFFF',
  secondaryColour: '&H000000FF',
  outlineColour: '&H00000000',
  backColour: '&H80000000',
  bold: false,
  italic: false,
  underline: false,
  strikeOut: false,
  scaleX: 100,
  scaleY: 100,
  spacing: 0,
  angle: 0,
  borderStyle: 1,
  outline: 2,
  shadow: 0,
  alignment: 2,
  marginL: 40,
  marginR: 40,
  marginV: 60,
  encoding: 1,
});

const DEFAULT_SIZE = Object.freeze({ width: 1920, height: 1080 });

const STYLE_FORMAT =
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, ' +
  'Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, ' +
  'Shadow, Alignment, MarginL, MarginR, MarginV, Encoding';

const EVENT_FORMAT = 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text';

function styleOf(style) {
  return style !== null && typeof style === 'object' ? { ...DEFAULT_STYLE, ...style } : DEFAULT_STYLE;
}

function sizeOf(size) {
  if (size === null || typeof size !== 'object') return DEFAULT_SIZE;
  const width = Number.isInteger(size.width) && size.width > 0 ? size.width : DEFAULT_SIZE.width;
  const height = Number.isInteger(size.height) && size.height > 0 ? size.height : DEFAULT_SIZE.height;
  return { width, height };
}

// The order every document is written in, and no other: `start`, then `end`, then the caller's own
// order, which makes the sort total even when two captions share both times.
function ordered(captions) {
  const list = Array.isArray(captions) ? captions : [];
  return list
    .map((caption, index) => ({ caption, index }))
    .sort((left, right) => {
      const byStart = left.caption.start - right.caption.start;
      if (byStart !== 0) return byStart;
      const byEnd = left.caption.end - right.caption.end;
      if (byEnd !== 0) return byEnd;
      return left.index - right.index;
    })
    .map((entry) => entry.caption);
}

// No caption can start a block, break a line, or run the markup of a document written by hand.
function escapeText(text) {
  return String(text)
    .replace(/\r\n|\r|\n/g, '\\N')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}');
}

const pad2 = (value) => String(value).padStart(2, '0');

// `H:MM:SS.cc`: ASS times are centiseconds. A negative instant is written as zero, because no
// document can express one and a caption is placed on a clock that starts at zero.
function assTime(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) * 100));
  const centis = total % 100;
  const totalSeconds = (total - centis) / 100;
  const secs = totalSeconds % 60;
  const totalMinutes = (totalSeconds - secs) / 60;
  const mins = totalMinutes % 60;
  const hours = (totalMinutes - mins) / 60;
  return `${hours}:${pad2(mins)}:${pad2(secs)}.${pad2(centis)}`;
}

// `HH:MM:SS,mmm`: SRT times are milliseconds.
function srtTime(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) * 1000));
  const millis = total % 1000;
  const totalSeconds = (total - millis) / 1000;
  const secs = totalSeconds % 60;
  const totalMinutes = (totalSeconds - secs) / 60;
  const mins = totalMinutes % 60;
  const hours = (totalMinutes - mins) / 60;
  return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)},${String(millis).padStart(3, '0')}`;
}

function styleLine(style) {
  const flag = (value) => (value === true ? -1 : 0);
  return [
    'Style: ',
    style.name,
    `,${style.fontName}`,
    `,${style.fontSize}`,
    `,${style.primaryColour}`,
    `,${style.secondaryColour}`,
    `,${style.outlineColour}`,
    `,${style.backColour}`,
    `,${flag(style.bold)}`,
    `,${flag(style.italic)}`,
    `,${flag(style.underline)}`,
    `,${flag(style.strikeOut)}`,
    `,${style.scaleX}`,
    `,${style.scaleY}`,
    `,${style.spacing}`,
    `,${style.angle}`,
    `,${style.borderStyle}`,
    `,${style.outline}`,
    `,${style.shadow}`,
    `,${style.alignment}`,
    `,${style.marginL}`,
    `,${style.marginR}`,
    `,${style.marginV}`,
    `,${style.encoding}`,
  ].join('');
}

// One ASS document. The script resolution is the target frame's own size, so a burn-in at 1080p and
// the same burn-in at 4K place the same text at the same relative position.
function toAss(captions, style, size) {
  const resolvedStyle = styleOf(style);
  const resolvedSize = sizeOf(size);
  const lines = [
    '[Script Info]',
    '; odd-worktree video-generation',
    'ScriptType: v4.00+',
    `PlayResX: ${resolvedSize.width}`,
    `PlayResY: ${resolvedSize.height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    STYLE_FORMAT,
    styleLine(resolvedStyle),
    '',
    '[Events]',
    EVENT_FORMAT,
  ];
  for (const caption of ordered(captions)) {
    lines.push(
      `Dialogue: 0,${assTime(caption.start)},${assTime(caption.end)},${resolvedStyle.name},,0,0,0,,${escapeText(caption.text)}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

// The same captions as SubRip, which is what a player of the raw file reads. LF line endings and one
// blank line between entries: the fixed serialization a byte comparison can state.
function toSrt(captions) {
  const entries = ordered(captions).map(
    (caption, index) => `${index + 1}\n${srtTime(caption.start)} --> ${srtTime(caption.end)}\n${String(caption.text)}`,
  );
  return entries.length === 0 ? '' : `${entries.join('\n\n')}\n`;
}

module.exports = {
  DEFAULT_STYLE,
  assTime,
  srtTime,
  toAss,
  toSrt,
};
