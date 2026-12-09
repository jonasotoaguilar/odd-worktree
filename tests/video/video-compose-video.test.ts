'use strict';
// T5 (S5, S6 — video-generation): the deterministic ffmpeg core of a composed video.
//
// Contract under test:
// - `compose/profiles.ts` declares the four platform shapes (16:9, 9:16, 1:1, 21:9) with the pixel
//   size, frame rate, encoder, crf and the duration cap each one carries, frozen, and refuses a
//   shape or a size it does not declare with one fixed sentence.
// - `compose/timeline.ts` owns the SEGMENT contract — id, kind, one-file-name `file`, duration,
//   `in_seconds`, `motion`, `transition_in` and segment-local `caption` — and answers the FIRST
//   failing field as one fixed sentence. It also owns the cut arithmetic every later phase reads:
//   `segmentLayout` (where each segment starts and ends once a crossfade is accounted for),
//   `timelineDuration` and `timelineCaptions` (the local caption times on the timeline's clock).
// - `compose/subtitles.ts` is pure: the same captions, style and size answer the same ASS bytes on
//   every run, escaped so no caption can become markup, ordered by start then end then as given.
//   The SRT writer is the same document in SubRip.
// - `compose/video.ts` answers the exact ffmpeg argv of one cut — still motion through `zoompan`,
//   scale and pad to the target frame, `xfade` for a crossfade and `concat` for a cut, the ASS
//   burn-in through the `ass` filter — carrying the determinism flags the spec makes mandatory
//   (`-threads 1`, `-fflags +bitexact`, `-flags:v +bitexact`, `-map_metadata -1`, one fixed
//   `-x264-params`, no wall-clock text) and no audio at all (`-an`).
// - `renderVideo` validates the timeline, refuses a missing asset, an asset behind a link that
//   leaves the assets directory and a host with no ffmpeg, and calls the INJECTED runner exactly
//   once with `(argv, { timeoutMs })`: a fixed array, never a shell string.
//
// No test reaches the network, a shell string or a real binary except the ONE integration test at
// the end, which renders a synthetic lavfi input twice with the real ffmpeg and requires identical
// SHA-256 output. It skips with a reason when ffmpeg is not on PATH.
//
// Every fixture lives in a scratch OS temp directory outside the worktree and is removed here.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { WorkspaceError } = require('../../lib/video-generation/errors.ts');
const profiles = require('../../lib/video-generation/compose/profiles.ts');
const timelineModule = require('../../lib/video-generation/compose/timeline.ts');
const subtitles = require('../../lib/video-generation/compose/subtitles.ts');
const video = require('../../lib/video-generation/compose/video.ts');

const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-compose-')));
  scratch.push(dir);
  return dir;
}

afterEach(() => {
  while (scratch.length > 0) {
    const dir = scratch.pop();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A directory the OS refuses to remove is the OS's own to clean.
    }
  }
});

/** The one sentence every refusal of this slice is stated by. */
function refuses(call, message, code) {
  assert.throws(call, (error) => {
    assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error && error.name}`);
    assert.equal(error.message, message);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

async function refusesAsync(call, message, code) {
  await assert.rejects(call, (error) => {
    assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error && error.name}`);
    assert.equal(error.message, message);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

const invalid = (field, expectation) =>
  `The timeline artifact is invalid: \`${field}\` must be ${expectation}.`;

/** A project root with the assets a composition reads. */
function fixture() {
  const base = scratchDir();
  const assetsDir = path.join(base, 'assets');
  const rendersDir = path.join(base, 'renders');
  fs.mkdirSync(assetsDir);
  fs.mkdirSync(rendersDir);
  return { base, assetsDir, rendersDir, output: path.join(rendersDir, 'cut.mp4') };
}

/** The three-segment cut the exact-argv test states: a still with motion, a clip, a still. */
function cutTimeline() {
  return {
    segments: [
      {
        id: 'intro',
        kind: 'image',
        file: 'intro.png',
        duration: 2.5,
        motion: { type: 'zoom_in', strength: 1.2 },
        caption: [{ text: 'Intro', start: 0, end: 2 }],
      },
      {
        id: 'clip',
        kind: 'video',
        file: 'clip.mp4',
        duration: 2,
        in_seconds: 1.5,
        transition_in: { type: 'crossfade', duration: 0.5 },
      },
      {
        id: 'outro',
        kind: 'image',
        file: 'outro.png',
        duration: 1.5,
        transition_in: { type: 'cut', duration: 0 },
      },
    ],
    width: 1920,
    height: 1080,
    fps: 30,
  };
}

describe('the platform profiles', () => {
  test('the four shapes are frozen and carry the encoder each one is rendered with', () => {
    assert.deepEqual(profiles.PROFILE_ASPECTS, ['16:9', '9:16', '1:1', '21:9']);
    assert.deepEqual(
      profiles.PROFILE_ASPECTS.map((aspect) => [profiles.PROFILES[aspect].width, profiles.PROFILES[aspect].height]),
      [
        [1920, 1080],
        [1080, 1920],
        [1080, 1080],
        [2560, 1080],
      ],
    );
    for (const aspect of profiles.PROFILE_ASPECTS) {
      const profile = profiles.PROFILES[aspect];
      assert.equal(Object.isFrozen(profile), true, `${aspect} is frozen`);
      assert.equal(Object.isFrozen(profiles.PROFILES), true, 'the table is frozen');
      assert.equal(profile.aspect, aspect);
      assert.equal(profile.codec, 'libx264');
      assert.equal(profile.pixFmt, 'yuv420p');
      assert.equal(profile.fps, 30);
      assert.equal(Number.isInteger(profile.crf), true);
      assert.ok(profile.maxDurationSeconds === null || profile.maxDurationSeconds > 0);
    }
    assert.deepEqual(
      profiles.PROFILE_ASPECTS.map((aspect) => profiles.PROFILES[aspect].maxDurationSeconds),
      [null, 180, 60, null],
      'a cap where the platform has one, null where none is declared',
    );
  });

  test('a shape is looked up by name or by the size a timeline declares', () => {
    assert.equal(profiles.profileFor('9:16'), profiles.PROFILES['9:16']);
    assert.equal(profiles.profileForSize(2560, 1080), profiles.PROFILES['21:9']);
    refuses(() => profiles.profileFor('4:3'), 'The platform must be one of 16:9, 9:16, 1:1, 21:9.', 'profile_unknown');
    refuses(
      () => profiles.profileForSize(1280, 720),
      'The timeline size must be one of 1920x1080, 1080x1920, 1080x1080, 2560x1080.',
      'profile_size_unknown',
    );
  });
});

describe('the segment contract', () => {
  test('a timeline of every declared field is accepted unchanged', () => {
    const timeline = cutTimeline();
    assert.equal(timelineModule.validateTimeline(timeline), timeline);
  });

  test('the first failing field of the timeline itself is the one the sentence names', () => {
    refuses(() => timelineModule.validateTimeline(null), 'The timeline must be a JSON object.', 'not_object');
    refuses(
      () => timelineModule.validateTimeline({ width: 1920, height: 1080, fps: 30 }),
      'The timeline artifact is missing the required field `segments`.',
      'missing_field',
    );
    refuses(
      () => timelineModule.validateTimeline({ segments: [], width: 1920, height: 1080, fps: 30 }),
      invalid('segments', 'a non-empty array'),
      'invalid_field',
    );
    refuses(
      () => timelineModule.validateTimeline({ segments: [{}], width: 1920, height: 1080 }),
      'The timeline artifact is missing the required field `fps`.',
      'missing_field',
    );
    refuses(
      () => timelineModule.validateTimeline({ segments: [{}], width: 0, height: 1080, fps: 30 }),
      invalid('width', 'a positive integer'),
      'invalid_field',
    );
    refuses(
      () => timelineModule.validateTimeline({ segments: [{}], width: 1920, height: 1080.5, fps: 30 }),
      invalid('height', 'a positive integer'),
      'invalid_field',
    );
    refuses(
      () => timelineModule.validateTimeline({ segments: [{}], width: 1920, height: 1080, fps: '30' }),
      invalid('fps', 'a positive integer'),
      'invalid_field',
    );
  });

  test('a segment field is refused by name, in declaration order', () => {
    const withSegment = (segment) =>
      timelineModule.validateTimeline({ segments: [segment], width: 1920, height: 1080, fps: 30 });

    refuses(() => withSegment('still'), invalid('segments[0]', 'an object'), 'invalid_field');
    refuses(() => withSegment({ kind: 'image', file: 'a.png', duration: 1 }), invalid('segments[0].id', 'a non-empty string'), 'invalid_field');
    refuses(() => withSegment({ id: 'a', kind: 'gif', file: 'a.png', duration: 1 }), invalid('segments[0].kind', 'one of `image`, `video`'), 'invalid_field');
    refuses(
      () => withSegment({ id: 'a', kind: 'image', file: 'a.png', duration: 0 }),
      invalid('segments[0].duration', 'a number of seconds greater than zero'),
      'invalid_field',
    );
    refuses(
      () => withSegment({ id: 'a', kind: 'image', file: 'a.png', duration: 1, motion: 'zoom' }),
      invalid('segments[0].motion', 'an object'),
      'invalid_field',
    );
    refuses(
      () => withSegment({ id: 'a', kind: 'image', file: 'a.png', duration: 1, motion: { type: 'spin' } }),
      invalid('segments[0].motion.type', 'one of `none`, `zoom_in`, `zoom_out`, `pan_left`, `pan_right`'),
      'invalid_field',
    );
    refuses(
      () => withSegment({ id: 'a', kind: 'image', file: 'a.png', duration: 1, motion: { type: 'zoom_in', strength: 5 } }),
      invalid('segments[0].motion.strength', 'a number greater than 1 and at most 2'),
      'invalid_field',
    );
  });

  test('the asset name is ONE file name inside the assets directory', () => {
    const withFile = (file) =>
      timelineModule.validateTimeline({
        segments: [{ id: 'a', kind: 'image', file, duration: 1 }],
        width: 1920,
        height: 1080,
        fps: 30,
      });

    for (const file of ['../escape.png', 'sub/dir.png', 'sub\\dir.png', '', ' a.png', '.', '..', 'a\u0000.png']) {
      refuses(() => withFile(file), invalid('segments[0].file', 'one file name inside the assets directory'), 'invalid_field');
    }
    assert.equal(timelineModule.isSegmentFile('intro.01.png'), true);
  });

  test('a video starts where it says and an image has no in-point', () => {
    const withSegment = (segment) =>
      timelineModule.validateTimeline({ segments: [segment], width: 1920, height: 1080, fps: 30 });

    refuses(
      () => withSegment({ id: 'a', kind: 'image', file: 'a.png', duration: 2, in_seconds: 1 }),
      invalid('segments[0].in_seconds', 'omitted for an image segment'),
      'invalid_field',
    );
    refuses(
      () => withSegment({ id: 'a', kind: 'video', file: 'a.mp4', duration: 2, in_seconds: -1 }),
      invalid('segments[0].in_seconds', 'a number of seconds greater than or equal to zero'),
      'invalid_field',
    );
  });

  test('a transition is a cut with no duration or a crossfade both joined segments can hold', () => {
    const withJunction = (first, second) =>
      timelineModule.validateTimeline({ segments: [first, second], width: 1920, height: 1080, fps: 30 });
    const image = (id, duration, transition_in?) => ({ id, kind: 'image', file: `${id}.png`, duration, transition_in });

    refuses(
      () => withJunction(image('a', 2), image('b', 2, { type: 'cut', duration: 1 })),
      invalid('segments[1].transition_in.duration', 'zero or omitted for a cut'),
      'invalid_field',
    );
    refuses(
      () => withJunction(image('a', 2), image('b', 2, { type: 'dissolve' })),
      invalid('segments[1].transition_in.type', 'one of `cut`, `crossfade`'),
      'invalid_field',
    );
    refuses(
      () => withJunction(image('a', 2), image('b', 2, { type: 'crossfade', duration: 0 })),
      invalid('segments[1].transition_in.duration', 'a number of seconds greater than zero'),
      'invalid_field',
    );
    refuses(
      () => withJunction(image('a', 2), image('b', 2, { type: 'crossfade', duration: 3 })),
      invalid('segments[1].transition_in.duration', 'no longer than either joined segment'),
      'invalid_field',
    );
  });

  test('a caption is segment-local and stays inside its segment', () => {
    const withCaptions = (caption) =>
      timelineModule.validateTimeline({
        segments: [{ id: 'a', kind: 'image', file: 'a.png', duration: 2, caption }],
        width: 1920,
        height: 1080,
        fps: 30,
      });

    refuses(() => withCaptions('hello'), invalid('segments[0].caption', 'an array of captions'), 'invalid_field');
    refuses(() => withCaptions(['hello']), invalid('segments[0].caption[0]', 'an object'), 'invalid_field');
    refuses(() => withCaptions([{ text: '', start: 0, end: 1 }]), invalid('segments[0].caption[0].text', 'a non-empty string'), 'invalid_field');
    refuses(
      () => withCaptions([{ text: 'a', start: -1, end: 1 }]),
      invalid('segments[0].caption[0].start', 'a number of seconds greater than or equal to zero'),
      'invalid_field',
    );
    refuses(
      () => withCaptions([{ text: 'a', start: 1, end: 1 }]),
      invalid('segments[0].caption[0].end', 'greater than `start`'),
      'invalid_field',
    );
    refuses(
      () => withCaptions([{ text: 'a', start: 1, end: 2.5 }]),
      invalid('segments[0].caption[0].end', 'within the segment duration'),
      'invalid_field',
    );
  });

  test('the cut arithmetic answers where each segment lands and how long the picture is', () => {
    const layout = timelineModule.segmentLayout(cutTimeline());
    assert.deepEqual(
      layout.map((entry) => [entry.id, entry.start, entry.end]),
      [
        ['intro', 0, 2.5],
        ['clip', 2, 4],
        ['outro', 4, 5.5],
      ],
      'a crossfade starts its segment before the previous one ends; a cut appends whole',
    );
    assert.equal(timelineModule.timelineDuration(cutTimeline()), 5.5);
    assert.deepEqual(
      timelineModule.segmentLayout({
        segments: [
          { id: 'a', kind: 'image', file: 'a.png', duration: 1 },
          { id: 'b', kind: 'image', file: 'b.png', duration: 1, transition_in: { type: 'crossfade', duration: 0.25 } },
        ],
        width: 1920,
        height: 1080,
        fps: 30,
      }).map((entry) => entry.start),
      [0, 0.75],
    );
  });

  test('a segment caption is lifted onto the timeline clock', () => {
    assert.deepEqual(timelineModule.timelineCaptions(cutTimeline()), [
      { text: 'Intro', start: 0, end: 2 },
    ]);
    assert.deepEqual(
      timelineModule.timelineCaptions({
        segments: [
          { id: 'a', kind: 'image', file: 'a.png', duration: 2, caption: [{ text: 'one', start: 0, end: 1 }] },
          {
            id: 'b',
            kind: 'image',
            file: 'b.png',
            duration: 2,
            transition_in: { type: 'crossfade', duration: 0.5 },
            caption: [{ text: 'two', start: 0.5, end: 1 }],
          },
        ],
        width: 1920,
        height: 1080,
        fps: 30,
      }),
      [
        { text: 'one', start: 0, end: 1 },
        { text: 'two', start: 2, end: 2.5 },
      ],
      'the second segment starts at 2s, where the fade began, and its caption follows it',
    );
  });
});

describe('the ASS document', () => {
  const ASS_HEADER = [
    '[Script Info]',
    '; odd-worktree video-generation',
    'ScriptType: v4.00+',
    'PlayResX: 1080',
    'PlayResY: 1920',
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,0,2,40,40,60,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const CAPTIONS = [
    { text: 'Second {braces} line', start: 2, end: 3.25 },
    { text: 'First\nbreak', start: 1, end: 2 },
    { text: 'Tie, with a comma', start: 2, end: 3.25 },
  ];

  test('the document is byte for byte the same for the same captions, style and size', () => {
    const written = subtitles.toAss(CAPTIONS, undefined, { width: 1080, height: 1920 });
    const expected = [
      ...ASS_HEADER,
      'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,First\\Nbreak',
      'Dialogue: 0,0:00:02.00,0:00:03.25,Default,,0,0,0,,Second \\{braces\\} line',
      'Dialogue: 0,0:00:02.00,0:00:03.25,Default,,0,0,0,,Tie, with a comma',
      '',
    ].join('\n');
    assert.equal(written, expected);
    assert.equal(subtitles.toAss(CAPTIONS, undefined, { width: 1080, height: 1920 }), expected, 'twice, the same');
  });

  test('a caption can never become markup, and the order is start, end, as given', () => {
    const written = subtitles.toAss(
      [{ text: '{[big]}crlf\r\nline', start: 0, end: 1 }],
      { fontName: 'DejaVu Sans', fontSize: 32, bold: true },
      { width: 640, height: 480 },
    );
    assert.match(written, /^PlayResX: 640$/m);
    assert.match(written, /^PlayResY: 480$/m);
    assert.match(
      written,
      /^Style: Default,DejaVu Sans,32,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,2,0,2,40,40,60,1$/m,
      'a style of the caller is written into the Style line and bold is ASS `-1`',
    );
    const dialogue = written.split('\n').find((line) => line.startsWith('Dialogue:'));
    assert.equal(
      dialogue,
      'Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,\\{[big]\\}crlf\\Nline',
      'braces are escaped and a line break is the ASS hard break',
    );
  });

  test('the size defaults to the profile frame and the empty list is an empty event table', () => {
    const written = subtitles.toAss([]);
    assert.match(written, /^PlayResX: 1920$/m);
    assert.match(written, /^PlayResY: 1080$/m);
    assert.equal(written.endsWith('[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n'), true);
  });

  test('the SRT writer is the same captions in SubRip', () => {
    assert.equal(
      subtitles.toSrt([
        { text: 'Second', start: 2.5, end: 4 },
        { text: 'First', start: 0, end: 1.5 },
      ]),
      '1\n00:00:00,000 --> 00:00:01,500\nFirst\n\n2\n00:00:02,500 --> 00:00:04,000\nSecond\n',
    );
    assert.equal(subtitles.toSrt([]), '');
    assert.equal(subtitles.assTime(3661.239), '1:01:01.24');
    assert.equal(subtitles.srtTime(3661.239), '01:01:01,239');
  });
});

describe('the ffmpeg argv of one cut', () => {
  const PAD = 'pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=black';
  const TAIL = 'trim=duration=2.5,setpts=PTS-STARTPTS,format=yuv420p,settb=AVTB';
  // Both resamples of a still are lanczos, not the kernel ffmpeg picks when no flag is given (T19).
  const FIT = 'scale=1920:1080:force_original_aspect_ratio=decrease:flags=lanczos';
  const UPSCALE = 'scale=3840:2160:flags=lanczos';

  /** The exact array, written out here so a change to it has to be a change to this test. */
  function expectedArgv({ assetsDir, output, subtitlesFile }: any) {
    const graph = [
      `[0:v]${FIT},${PAD},setsar=1,${UPSCALE},` +
        'zoompan=z=1+0.2*on/74:x=iw/2-(iw/zoom/2):y=ih/2-(ih/zoom/2):d=1:s=1920x1080:fps=30,' +
        TAIL +
        '[v0]',
      `[1:v]${FIT},${PAD},setsar=1,fps=30,` +
        'trim=duration=2,setpts=PTS-STARTPTS,format=yuv420p,settb=AVTB[v1]',
      `[2:v]${FIT},${PAD},setsar=1,fps=30,` +
        'trim=duration=1.5,setpts=PTS-STARTPTS,format=yuv420p,settb=AVTB[v2]',
      '[v0][v1]xfade=transition=fade:duration=0.5:offset=2[x1]',
      '[x1][v2]concat=n=2:v=1:a=0[x2]',
      subtitlesFile === undefined
        ? '[x2]format=yuv420p[vout]'
        : `[x2]ass=filename=${subtitlesFile},format=yuv420p[vout]`,
    ].join(';');

    return [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-y',
      '-threads',
      '1',
      '-fflags',
      '+bitexact',
      '-loop',
      '1',
      '-framerate',
      '30',
      '-t',
      '2.5',
      '-i',
      path.join(assetsDir, 'intro.png'),
      '-ss',
      '1.5',
      '-t',
      '2',
      '-i',
      path.join(assetsDir, 'clip.mp4'),
      '-loop',
      '1',
      '-framerate',
      '30',
      '-t',
      '1.5',
      '-i',
      path.join(assetsDir, 'outro.png'),
      '-filter_complex',
      graph,
      '-map',
      '[vout]',
      '-an',
      '-c:v',
      'libx264',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-x264-params',
      'keyint=60:min-keyint=60:scenecut=0:bframes=0:threads=1',
      '-flags:v',
      '+bitexact',
      '-map_metadata',
      '-1',
      '-f',
      'mp4',
      output,
    ];
  }

  test('the array is exactly the fixed one, with the determinism flags and no audio', () => {
    const { assetsDir, output } = fixture();
    const subtitlesFile = path.join(path.dirname(output), 'cut.ass');

    assert.deepEqual(video.buildArgv(cutTimeline(), { assetsDir, output, subtitlesFile }), expectedArgv({ assetsDir, output, subtitlesFile }));
    const argv = video.buildArgv(cutTimeline(), { assetsDir, output });
    assert.deepEqual(argv, expectedArgv({ assetsDir, output }));
    assert.equal(argv[0], '-hide_banner', 'the binary is the runner\'s first parameter, not an element of the array');
    assert.ok(argv.every((element) => typeof element === 'string'), 'an array of strings, never a shell string');
    for (const flag of [
      ['-threads', '1'],
      ['-fflags', '+bitexact'],
      ['-flags:v', '+bitexact'],
      ['-map_metadata', '-1'],
      ['-an'],
    ]) {
      const at = argv.indexOf(flag[0]);
      assert.notEqual(at, -1, `${flag[0]} is present`);
      if (flag.length > 1) assert.equal(argv[at + 1], flag[1]);
    }
    assert.equal(argv.includes('-x264-params'), true);
    assert.equal(argv.includes('-metadata'), false, 'nothing writes a wall clock or a host name');
  });

  test('building the array reads and writes nothing', () => {
    const { base, assetsDir, output } = fixture();
    const before = fs.readdirSync(base).sort();
    video.buildArgv(cutTimeline(), { assetsDir, output });
    video.buildArgv(cutTimeline(), { assetsDir, output });
    assert.deepEqual(fs.readdirSync(base).sort(), before);
  });

  test('a still without motion is scaled and padded only, a pan moves a constant zoom sideways', () => {
    const { assetsDir, output } = fixture();
    const timeline = {
      segments: [
        { id: 'a', kind: 'image', file: 'a.png', duration: 2 },
        { id: 'b', kind: 'image', file: 'b.png', duration: 2, motion: { type: 'pan_left' }, transition_in: { type: 'cut' } },
        { id: 'c', kind: 'image', file: 'c.png', duration: 2, motion: { type: 'zoom_out', strength: 1.4 }, transition_in: { type: 'cut' } },
      ],
      width: 1920,
      height: 1080,
      fps: 30,
    };
    const graph = video.buildArgv(timeline, { assetsDir, output })[video.buildArgv(timeline, { assetsDir, output }).indexOf('-filter_complex') + 1];

    assert.equal(graph.split(';')[0].endsWith('[v0]'), true);
    assert.equal(
      graph.split(';')[0],
      `[0:v]${FIT},${PAD},setsar=1,fps=30,` +
        'trim=duration=2,setpts=PTS-STARTPTS,format=yuv420p,settb=AVTB[v0]',
    );
    assert.match(graph, /zoompan=z=1\.15:x=\(iw-iw\/zoom\)\*\(1-on\/59\):y=\(ih-ih\/zoom\)\/2:d=1:s=1920x1080:fps=30/);
    assert.match(graph, /zoompan=z=1\.4-0\.4\*on\/59:x=iw\/2-\(iw\/zoom\/2\):y=ih\/2-\(ih\/zoom\/2\):d=1:s=1920x1080:fps=30/);
    assert.equal(graph.includes('xfade'), false, 'no crossfade was declared');
  });

  test('every scale of a still resamples with lanczos, so fine detail keeps its edges', () => {
    // MEASURED before the change (T19): an interface frame at the timeline's size upsampled by two
    // against the native frame at twice the size answers 43.02 dB PSNR and 0.998797 SSIM with
    // lanczos, 42.53 dB and 0.998769 with the kernel ffmpeg picks when no flag is given; a dense
    // UI frame answers 31.28 dB against 30.80 dB. The fit scale is a downscale for a still larger
    // than the frame: 50.97 dB against 49.50 dB.
    const { assetsDir, output } = fixture();
    const argv = video.buildArgv(cutTimeline(), { assetsDir, output });
    const graph = argv[argv.indexOf('-filter_complex') + 1];
    const scales = graph
      .split(';')
      .flatMap((chain) => [...chain.matchAll(/scale=[^,;\[]*/g)].map((match) => match[0]));
    assert.deepEqual(
      scales,
      [FIT, UPSCALE, FIT, FIT],
      'the fit scale of every segment, then the upscale that gives a moving still room to zoom, all lanczos',
    );
  });

  test('a subtitle path ffmpeg cannot carry, and one it can, are both stated exactly', () => {
    const { assetsDir, output } = fixture();
    const colonPath = path.join(path.dirname(output), 'a:b.ass');
    const graph = video.buildArgv(cutTimeline(), { assetsDir, output, subtitlesFile: colonPath })[
      video.buildArgv(cutTimeline(), { assetsDir, output, subtitlesFile: colonPath }).indexOf('-filter_complex') + 1
    ];
    assert.equal(graph.endsWith(`[x2]ass=filename=${colonPath.replace(':', '\\\\:')},format=yuv420p[vout]`), true);

    for (const subtitlesFile of [path.join(path.dirname(output), "quo'te.ass"), path.join(path.dirname(output), 'com,ma.ass')]) {
      refuses(
        () => video.buildArgv(cutTimeline(), { assetsDir, output, subtitlesFile }),
        'The subtitle file path must not contain a quote, a comma or a line break.',
        'subtitles_path_invalid',
      );
    }
  });

  test('a cut that cannot be built is refused before any child exists', () => {
    const { assetsDir, output } = fixture();
    refuses(() => video.buildArgv(cutTimeline(), { output }), 'The assets directory must be a path to an existing directory.', 'assets_invalid');
    refuses(() => video.buildArgv(cutTimeline(), { assetsDir }), 'The output must be a file path.', 'render_output_invalid');
    refuses(
      () => video.buildArgv({ ...cutTimeline(), width: 1280, height: 720 }, { assetsDir, output }),
      'The timeline size must be one of 1920x1080, 1080x1920, 1080x1080, 2560x1080.',
      'profile_size_unknown',
    );
    refuses(() => video.buildArgv(null, { assetsDir, output }), 'The timeline must be a JSON object.', 'not_object');
    refuses(
      () => video.buildArgv(cutTimeline(), { assetsDir, output, subtitlesFile: '   ' }),
      'The subtitle file must be a file path.',
      'subtitles_invalid',
    );
  });
});

describe('rendering one cut', () => {
  function withAssets(files = ['intro.png', 'clip.mp4', 'outro.png']) {
    const fixed = fixture();
    for (const file of files) fs.writeFileSync(path.join(fixed.assetsDir, file), Buffer.from(file));
    return fixed;
  }

  /** The seam every render goes through: the binary, the argv, and the options it was given. */
  function recorder(outcome?) {
    const calls = [];
    return {
      calls,
      run: async (bin, argv, options) => {
        calls.push({ bin, argv, options });
        if (outcome === 'throws') throw new Error('ffmpeg exited 1');
        if (outcome === 'status') return { status: 1, stdout: '', stderr: 'boom', error: null };
        if (outcome === 'silence') return undefined;
        return { status: 0, stdout: '', stderr: '', error: null };
      },
    };
  }

  /** The compose bundle's duration reader: seconds, the shape `audio.ts` reads a duration in. */
  const probeOf = (seconds) => async () => seconds;

  test('the injected runner is called once, with the binary, the fixed argv and the bound', async () => {
    const { assetsDir, output } = withAssets();
    const seam = recorder();
    const probed = [];
    const result = await video.renderVideo({
      timeline: cutTimeline(),
      assetsDir,
      output,
      run: seam.run,
      probe: async (file) => {
        probed.push(file);
        return { duration: 30 };
      },
    });

    assert.equal(seam.calls.length, 1, 'one child, one call');
    assert.deepEqual(probed, [path.join(assetsDir, 'clip.mp4')], 'only a video segment is probed');
    const subtitlesFile = path.join(path.dirname(output), 'cut.ass');
    assert.equal(seam.calls[0].bin, 'ffmpeg', 'the binary is the runner\'s first parameter');
    assert.deepEqual(seam.calls[0].argv, video.buildArgv(cutTimeline(), { assetsDir, output, subtitlesFile }));
    assert.deepEqual(seam.calls[0].options, { timeoutMs: video.RENDER_TIMEOUT_MS });
    assert.equal(video.RENDER_TIMEOUT_MS, 30 * 60 * 1000, 'the bound is thirty minutes');
    assert.deepEqual(result, { output, duration: 5.5, subtitlesFile });
    assert.equal(
      fs.readFileSync(subtitlesFile, 'utf8'),
      subtitles.toAss([{ text: 'Intro', start: 0, end: 2 }], subtitles.DEFAULT_STYLE, { width: 1920, height: 1080 }),
      'the burn-in is written from the timeline captions, byte for byte',
    );
  });

  test('a caller-supplied subtitle path is NOT burned in when the timeline has no captions (real ffmpeg cannot open a file nobody wrote)', async () => {
    const { base, assetsDir, output } = withAssets();
    const seam = recorder();
    const silent = cutTimeline();
    delete silent.segments[0].caption;
    const named = path.join(path.dirname(output), '.captions-x.ass');

    const result = await video.renderVideo({ timeline: silent, assetsDir, output, subtitlesFile: named, run: seam.run, probe: probeOf(30) });

    const graph = seam.calls[0].argv[seam.calls[0].argv.indexOf('-filter_complex') + 1];
    assert.equal(graph.includes('ass=filename'), false, 'the graph names no subtitle file');
    assert.equal(result.subtitlesFile, undefined);
    assert.equal(fs.existsSync(named), false);
    assert.deepEqual(fs.readdirSync(path.join(base, 'renders')), []);
  });

  test('a silent timeline burns in nothing and writes no subtitle file', async () => {
    const { base, assetsDir, output } = withAssets();
    const seam = recorder();
    const silent = cutTimeline();
    delete silent.segments[0].caption;

    const result = await video.renderVideo({ timeline: silent, assetsDir, output, run: seam.run, probe: probeOf(30) });

    assert.equal(result.subtitlesFile, undefined);
    assert.equal(seam.calls[0].argv.includes('ass='), false);
    assert.deepEqual(fs.readdirSync(base).sort(), ['assets', 'renders']);
    assert.deepEqual(fs.readdirSync(path.join(base, 'renders')), [], 'nothing but the child writes the picture');
  });

  test('a missing asset is refused by the workspace sentence and no child is started', async () => {
    const { assetsDir, output } = withAssets(['intro.png', 'outro.png']);
    const seam = recorder();

    await refusesAsync(
      () => video.renderVideo({ timeline: cutTimeline(), assetsDir, output, run: seam.run }),
      'That asset file does not exist.',
      'asset_missing',
    );
    assert.equal(seam.calls.length, 0);
  });

  test('an asset behind a link that leaves the assets directory is refused', async () => {
    const { base, assetsDir, output } = withAssets(['clip.mp4', 'outro.png']);
    const outside = path.join(base, 'outside.png');
    fs.writeFileSync(outside, 'elsewhere');
    fs.symlinkSync(outside, path.join(assetsDir, 'intro.png'));
    const seam = recorder();

    await refusesAsync(
      () => video.renderVideo({ timeline: cutTimeline(), assetsDir, output, run: seam.run }),
      'The asset path resolves outside the workspace assets directory.',
      'asset_outside',
    );
    assert.equal(seam.calls.length, 0);
  });

  test('a video segment that asks for more than its file holds, and a probe that cannot answer', async () => {
    const { assetsDir, output } = withAssets();
    const seam = recorder();

    await refusesAsync(
      () => video.renderVideo({ timeline: cutTimeline(), assetsDir, output, run: seam.run }),
      'A video segment needs a probe that reads the duration of its file.',
      'render_probe_invalid',
    );
    await refusesAsync(
      () => video.renderVideo({
        timeline: cutTimeline(),
        assetsDir,
        output,
        run: seam.run,
        probe: () => {
          throw new Error('no media');
        },
      }),
      'A video segment duration could not be read.',
      'media_probe_failed',
    );
    await refusesAsync(
      () => video.renderVideo({ timeline: cutTimeline(), assetsDir, output, run: seam.run, probe: async () => 'long' }),
      'A video segment duration could not be read.',
      'media_probe_failed',
    );
    await refusesAsync(
      () => video.renderVideo({ timeline: cutTimeline(), assetsDir, output, run: seam.run, probe: probeOf(3) }),
      'A video segment starts past the end of its file.',
      'segment_past_duration',
    );
    assert.equal(seam.calls.length, 0, 'no child was started by any of these');

    // 1.5s of in-point plus 2s of segment fits a 3.5s source exactly, and is not refused.
    await video.renderVideo({ timeline: cutTimeline(), assetsDir, output, run: seam.run, probe: probeOf(3.5) });
    assert.equal(seam.calls.length, 1);
  });

  test('an assets directory that is not there, a bad output and a missing runner are refused', async () => {
    const { base, assetsDir, output } = withAssets();
    const seam = recorder();

    await refusesAsync(
      () => video.renderVideo({ timeline: cutTimeline(), assetsDir: path.join(base, 'gone'), output, run: seam.run, probe: probeOf(30) }),
      'The assets directory must be a path to an existing directory.',
      'assets_invalid',
    );
    await refusesAsync(
      () => video.renderVideo({ timeline: cutTimeline(), assetsDir, output: '   ', run: seam.run, probe: probeOf(30) }),
      'The output must be a file path.',
      'render_output_invalid',
    );
    await refusesAsync(
      () => video.renderVideo({ timeline: cutTimeline(), assetsDir, output, probe: probeOf(30) }),
      'A render needs an injected runner to call ffmpeg.',
      'render_runner_invalid',
    );
    await refusesAsync(
      () => video.renderVideo({ timeline: cutTimeline(), assetsDir, output, run: seam.run, probe: 'fast' }),
      'A video segment needs a probe that reads the duration of its file.',
      'render_probe_invalid',
    );
    assert.equal(seam.calls.length, 0, 'no child was started by any of these');
  });

  test('a runner that fails is one sentence, and an invalid timeline never reaches it', async () => {
    const { assetsDir, output } = withAssets();

    for (const outcome of ['throws', 'status', 'silence']) {
      await refusesAsync(
        () => video.renderVideo({ timeline: cutTimeline(), assetsDir, output, run: recorder(outcome).run, probe: probeOf(30) }),
        'The render did not finish; ffmpeg reported a failure.',
        'render_run_failed',
      );
    }
    await refusesAsync(
      () => video.renderVideo({ timeline: {}, assetsDir, output, run: recorder().run, probe: probeOf(30) }),
      'The timeline artifact is missing the required field `segments`.',
      'missing_field',
    );
  });
});

// --- the one test that runs the real binary ------------------------------------------------

function ffmpegOnPath() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 30000 });
    return true;
  } catch {
    return false;
  }
}

describe('the real ffmpeg', () => {
  test('two renders of one timeline are the same bytes', (t) => {
    if (!ffmpegOnPath()) {
      t.skip('ffmpeg is not on PATH');
      return;
    }
    const { assetsDir, rendersDir } = fixture();
    // The two inputs are synthetic: nothing here reads the network or a stock file.
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=1',
      '-frames:v', '1', path.join(assetsDir, 'still.png'),
    ], { stdio: 'pipe', timeout: 60000 });
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'smptebars=size=640x360:rate=30:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(assetsDir, 'clip.mp4'),
    ], { stdio: 'pipe', timeout: 60000 });

    const timeline = {
      segments: [
        { id: 'still', kind: 'image', file: 'still.png', duration: 1.5, motion: { type: 'zoom_in', strength: 1.2 } },
        {
          id: 'clip',
          kind: 'video',
          file: 'clip.mp4',
          duration: 1.5,
          in_seconds: 0.5,
          transition_in: { type: 'crossfade', duration: 0.5 },
        },
      ],
      width: 1920,
      height: 1080,
      fps: 30,
    };
    const run = async (bin, argv, { timeoutMs }) => {
      try {
        execFileSync(bin, argv, { stdio: 'pipe', timeout: timeoutMs });
        return { status: 0, stdout: '', stderr: '', error: null };
      } catch (error) {
        return { status: 1, stdout: '', stderr: String(error.stderr ?? ''), error };
      }
    };
    const probe = async () => 30;
    const digest = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

    const first = path.join(rendersDir, 'first.mp4');
    const second = path.join(rendersDir, 'second.mp4');
    const one = video.renderVideo({ timeline, assetsDir, output: first, run, probe });
    return one
      .then(() => video.renderVideo({ timeline, assetsDir, output: second, run, probe }))
      .then(() => {
        assert.ok(fs.statSync(first).size > 0, 'the first render wrote a file');
        assert.equal(digest(first), digest(second), 'the same timeline and the same input bytes, the same output bytes');

        const info = JSON.parse(
          execFileSync(
            'ffprobe',
            ['-v', 'error', '-show_entries', 'format=duration:stream=width,height,nb_frames', '-of', 'json', first],
            { encoding: 'utf8', timeout: 60000 },
          ),
        );
        assert.equal(info.streams.length, 1, 'one stream: the picture, with no audio beside it');
        assert.deepEqual([info.streams[0].width, info.streams[0].height], [1920, 1080]);
        assert.equal(info.streams[0].nb_frames, '75', '1.5s + 1.5s less the 0.5s crossfade is 2.5s at 30fps');
      });
  });
});
