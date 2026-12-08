'use strict';
// The platform profiles a composed video targets.
//
// One profile is one SHAPE: the pixel size it is cut for, the frame rate a plan starts from, the
// encoder the renderer uses for it, and the duration cap the platform imposes on that shape where
// it imposes one. The values are DATA and frozen: a later phase reads the same numbers this one
// encoded, instead of inventing its own.
//
// The timeline artifact is the authority for the cut it declares, so `compose/video.ts` matches a
// timeline to a profile by its size and takes the ENCODER settings from it (codec, pixel format,
// crf). A size no profile declares is refused rather than encoded with numbers nobody declared.

const { WorkspaceError } = require('../errors.ts');

// One shape a composed video targets: the pixel size, the frame rate a plan starts from, the encoder
// this package renders it with, and the platform's own duration cap where it imposes one.
type Profile = Readonly<{
  aspect: string;
  width: number;
  height: number;
  fps: number;
  codec: string;
  pixFmt: string;
  crf: number;
  maxDurationSeconds: number | null;
}>;

// crf is the constant-rate-factor the profile is encoded at: the small-screen shapes carry a
// higher crf because they are delivered at a lower bitrate, the wide cinematic frame a lower one
// because it has the most detail to preserve. A max duration is the platform's own cap on that
// shape; `null` means this package declares none.
const PROFILE_LIST: readonly Profile[] = [
  {
    aspect: '16:9',
    width: 1920,
    height: 1080,
    fps: 30,
    codec: 'libx264',
    pixFmt: 'yuv420p',
    crf: 20,
    maxDurationSeconds: null,
  },
  {
    aspect: '9:16',
    width: 1080,
    height: 1920,
    fps: 30,
    codec: 'libx264',
    pixFmt: 'yuv420p',
    crf: 22,
    maxDurationSeconds: 180,
  },
  {
    aspect: '1:1',
    width: 1080,
    height: 1080,
    fps: 30,
    codec: 'libx264',
    pixFmt: 'yuv420p',
    crf: 22,
    maxDurationSeconds: 60,
  },
  {
    aspect: '21:9',
    width: 2560,
    height: 1080,
    fps: 30,
    codec: 'libx264',
    pixFmt: 'yuv420p',
    crf: 18,
    maxDurationSeconds: null,
  },
];

const PROFILES: Readonly<Record<string, Profile>> = Object.freeze(
  Object.fromEntries(PROFILE_LIST.map((profile) => [profile.aspect, Object.freeze(profile)])),
);

const PROFILE_ASPECTS = Object.freeze(PROFILE_LIST.map((profile) => profile.aspect));

const ASPECT_UNKNOWN = `The platform must be one of ${PROFILE_ASPECTS.join(', ')}.`;

const SIZE_UNKNOWN = `The timeline size must be one of ${PROFILE_LIST.map(
  (profile) => `${profile.width}x${profile.height}`,
).join(', ')}.`;

// One profile by its shape name, or the fixed sentence naming the shapes there are.
function profileFor(aspect: string): Profile {
  const found = Object.prototype.hasOwnProperty.call(PROFILES, aspect) ? PROFILES[aspect] : undefined;
  if (!found) throw new WorkspaceError('profile_unknown', ASPECT_UNKNOWN);
  return found;
}

// One profile by the pixel size a timeline declares. A size no profile declares is refused: the
// encoder settings a render uses are always the ones a profile states.
function profileForSize(width: number, height: number): Profile {
  const found = PROFILE_LIST.find((profile) => profile.width === width && profile.height === height);
  if (!found) throw new WorkspaceError('profile_size_unknown', SIZE_UNKNOWN);
  return PROFILES[found.aspect];
}

module.exports = {
  PROFILE_ASPECTS,
  PROFILES,
  profileFor,
  profileForSize,
};
