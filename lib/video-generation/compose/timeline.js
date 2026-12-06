'use strict';
// T5 (S5, S6 — video-generation): THE timeline contract — the cut the compose phase reads.
//
// The T1 `timeline` artifact carries `{segments, width, height, fps}`. This module defines what a
// segment IS and refuses a timeline whose first failing field is not the shape a renderer can
// build, answering ONE fixed sentence that names that field instead of a path into a JSON blob:
//
//   {
//     id: 'intro',                          // a name a caption or a music cue can refer to
//     kind: 'image' | 'video',
//     file: 'intro.png',                    // ONE file name inside the workspace assets directory
//     duration: 2.5,                        // seconds on screen
//     in_seconds?: 1.5,                     // video only: where the clip starts
//     motion?: { type, strength? },          // none | zoom_in | zoom_out | pan_left | pan_right
//     transition_in?: { type, duration? },   // cut | crossfade, over the PREVIOUS segment's tail
//     caption?: [{ text, start, end }],      // segment-local seconds
//   }
//
// The cut arithmetic lives here too, so the picture, the burn-in and the later audio half read one
// implementation: `segmentLayout` answers where each segment starts and ends once crossfades are
// accounted for, `timelineDuration` answers the length of the composed picture, and
// `timelineCaptions` lifts segment-local caption times to the timeline's own clock.
//
// Which PLATFORM a size belongs to is not decided here: `profiles.js` owns that, and
// `compose/video.js` matches a timeline to a profile before it encodes anything.

const path = require('node:path');

const { WorkspaceError } = require('../errors.js');

const SEGMENT_KINDS = Object.freeze(['image', 'video']);
const MOTION_TYPES = Object.freeze(['none', 'zoom_in', 'zoom_out', 'pan_left', 'pan_right']);
const TRANSITION_TYPES = Object.freeze(['cut', 'crossfade']);

// The zoom a motion applies when the segment does not state one, and the range it must stay in:
// a `strength` of 1 is no motion, and past 2 the still is scaled until it is unusable.
const DEFAULT_MOTION_STRENGTH = 1.15;
const MAX_MOTION_STRENGTH = 2;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveInteger(value) {
  return isNumber(value) && Number.isInteger(value) && value > 0;
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

// ONE file name inside the assets directory: no separator of either kind, no `.` or `..`, no NUL,
// no surrounding whitespace. Every asset path the renderer builds therefore stays one level below
// the directory it was given, before any real-path check is reached.
function isSegmentFile(value) {
  if (typeof value !== 'string' || value === '' || value.trim() !== value) return false;
  if (value === '.' || value === '..') return false;
  if (value.includes('\u0000') || value.includes('/') || value.includes('\\')) return false;
  return path.basename(value) === value;
}

function holds(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key) && object[key] !== undefined;
}

// --- the fixed sentences, each naming the first failing field ------------------------------

function notObject() {
  return new WorkspaceError('not_object', 'The timeline must be a JSON object.');
}

function missingField(field) {
  return new WorkspaceError(
    'missing_field',
    `The timeline artifact is missing the required field \`${field}\`.`,
  );
}

function invalidField(field, expectation) {
  return new WorkspaceError(
    'invalid_field',
    `The timeline artifact is invalid: \`${field}\` must be ${expectation}.`,
  );
}

const listOf = (values) => values.map((value) => `\`${value}\``).join(', ');

// --- the segment ------------------------------------------------------------------------

function validateMotion(motion, at) {
  if (!isPlainObject(motion)) throw invalidField(`${at}.motion`, 'an object');
  if (!MOTION_TYPES.includes(motion.type)) {
    throw invalidField(`${at}.motion.type`, `one of ${listOf(MOTION_TYPES)}`);
  }
  if (motion.strength === undefined) return;
  if (!isNumber(motion.strength) || motion.strength <= 1 || motion.strength > MAX_MOTION_STRENGTH) {
    throw invalidField(`${at}.motion.strength`, `a number greater than 1 and at most ${MAX_MOTION_STRENGTH}`);
  }
}

// A transition is the junction BEFORE its own segment. A crossfade needs a real duration and can
// only overlap as much as the two segments it joins; a cut needs no duration at all.
function validateTransition(transition, at, segment, previous) {
  if (!isPlainObject(transition)) throw invalidField(`${at}.transition_in`, 'an object');
  if (!TRANSITION_TYPES.includes(transition.type)) {
    throw invalidField(`${at}.transition_in.type`, `one of ${listOf(TRANSITION_TYPES)}`);
  }
  const duration = transition.duration;
  if (transition.type === 'cut') {
    if (duration !== undefined && duration !== 0) {
      throw invalidField(`${at}.transition_in.duration`, 'zero or omitted for a cut');
    }
    return;
  }
  if (!isNumber(duration) || duration <= 0) {
    throw invalidField(`${at}.transition_in.duration`, 'a number of seconds greater than zero');
  }
  if (previous === undefined) return;
  if (duration > segment.duration || duration > previous.duration) {
    throw invalidField(`${at}.transition_in.duration`, 'no longer than either joined segment');
  }
}

function validateCaption(caption, at, segment) {
  if (!Array.isArray(caption)) throw invalidField(`${at}.caption`, 'an array of captions');
  caption.forEach((entry, index) => {
    const entryAt = `${at}.caption[${index}]`;
    if (!isPlainObject(entry)) throw invalidField(entryAt, 'an object');
    if (!isNonblankString(entry.text)) throw invalidField(`${entryAt}.text`, 'a non-empty string');
    if (!isNumber(entry.start) || entry.start < 0) {
      throw invalidField(`${entryAt}.start`, 'a number of seconds greater than or equal to zero');
    }
    if (!isNumber(entry.end) || entry.end <= 0) {
      throw invalidField(`${entryAt}.end`, 'a number of seconds greater than zero');
    }
    if (entry.end <= entry.start) throw invalidField(`${entryAt}.end`, 'greater than `start`');
    if (entry.end > segment.duration) {
      throw invalidField(`${entryAt}.end`, 'within the segment duration');
    }
  });
}

function validateSegment(segment, index, previous) {
  const at = `segments[${index}]`;
  if (!isPlainObject(segment)) throw invalidField(at, 'an object');
  if (!isNonblankString(segment.id)) throw invalidField(`${at}.id`, 'a non-empty string');
  if (!SEGMENT_KINDS.includes(segment.kind)) {
    throw invalidField(`${at}.kind`, `one of ${listOf(SEGMENT_KINDS)}`);
  }
  if (!isSegmentFile(segment.file)) {
    throw invalidField(`${at}.file`, 'one file name inside the assets directory');
  }
  if (!isNumber(segment.duration) || segment.duration <= 0) {
    throw invalidField(`${at}.duration`, 'a number of seconds greater than zero');
  }
  if (holds(segment, 'in_seconds')) {
    if (segment.kind !== 'video') throw invalidField(`${at}.in_seconds`, 'omitted for an image segment');
    if (!isNumber(segment.in_seconds) || segment.in_seconds < 0) {
      throw invalidField(`${at}.in_seconds`, 'a number of seconds greater than or equal to zero');
    }
  }
  if (holds(segment, 'motion')) validateMotion(segment.motion, at);
  if (holds(segment, 'transition_in')) validateTransition(segment.transition_in, at, segment, previous);
  if (holds(segment, 'caption')) validateCaption(segment.caption, at, segment);
}

// The first failing field, in declaration order, as one sentence. The timeline is answered
// unchanged when every field holds.
function validateTimeline(timeline) {
  if (!isPlainObject(timeline)) throw notObject();
  if (!holds(timeline, 'segments')) throw missingField('segments');
  if (!Array.isArray(timeline.segments) || timeline.segments.length === 0) {
    throw invalidField('segments', 'a non-empty array');
  }
  for (const key of ['width', 'height', 'fps']) {
    if (!holds(timeline, key)) throw missingField(key);
    if (!isPositiveInteger(timeline[key])) throw invalidField(key, 'a positive integer');
  }
  timeline.segments.forEach((segment, index) => {
    validateSegment(segment, index, timeline.segments[index - 1]);
  });
  return timeline;
}

// --- the cut arithmetic ------------------------------------------------------------------

// Where each segment starts and ends on the composed clock. A crossfade starts its segment
// `duration` seconds before the previous one ends, which is exactly the offset the renderer gives
// `xfade`, so the picture, the captions and the audio half all read one arithmetic.
function segmentLayout(timeline) {
  validateTimeline(timeline);
  let cursor = 0;
  return timeline.segments.map((segment, index) => {
    const transition = segment.transition_in;
    const overlap = index > 0 && transition && transition.type === 'crossfade' ? transition.duration : 0;
    const start = index === 0 ? 0 : cursor - overlap;
    const end = start + segment.duration;
    cursor = end;
    return Object.freeze({ index, id: segment.id, start, duration: segment.duration, end });
  });
}

// The length of the composed picture, in seconds.
function timelineDuration(timeline) {
  const layout = segmentLayout(timeline);
  return layout.length === 0 ? 0 : layout[layout.length - 1].end;
}

// Every caption of the timeline on the timeline's own clock, in segment order then as written, so
// a burn-in needs no knowledge of how the cut was assembled.
function timelineCaptions(timeline) {
  const captions = [];
  for (const entry of segmentLayout(timeline)) {
    const segment = timeline.segments[entry.index];
    for (const caption of segment.caption === undefined ? [] : segment.caption) {
      captions.push({ text: caption.text, start: entry.start + caption.start, end: entry.start + caption.end });
    }
  }
  return captions;
}

module.exports = {
  DEFAULT_MOTION_STRENGTH,
  MOTION_TYPES,
  SEGMENT_KINDS,
  TRANSITION_TYPES,
  isSegmentFile,
  segmentLayout,
  timelineCaptions,
  timelineDuration,
  validateTimeline,
};
