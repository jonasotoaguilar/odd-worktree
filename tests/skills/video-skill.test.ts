'use strict';
// T8 (S9, S13 — video-generation): the SHIPPED skill, `skills/video-generation/`, and its contract.
//
// What is under test, and why each check exists:
// - the frontmatter is the runtime contract Pi loads: `name`, ONE physical quoted `description` line
//   that opens with `Trigger: `, the licence and the author/version metadata;
// - the six sections appear in the fixed order the skill style guide fixes, and the body stays
//   inside the token budget that keeps the contract cheap to load (characters / 4 is the estimate);
// - PROGRESSIVE DISCLOSURE is the structural rule of this skill: `SKILL.md` is the contract only, and
//   one reference file per phase is loaded only when that phase runs. So the `## References` section
//   holds a PHASE TABLE that names every shipped reference file (and every kind workflow), each named
//   file exists on disk, and every phase reference stays inside its own token budget;
// - the engine's own knowledge is DEFERRED one level further: `references/hyperframes.md` is a short
//   pointer, `references/compose/` holds the files it routes to, and each of those is loaded only for
//   the need it answers. Every one of them has its own declared budget here, and every file a routing
//   table names is asserted to exist, so a route can never point at nothing;
// - the provider-specific knowledge of a phase is DEFERRED one level below its common file:
//   `script-voice.md` teaches how a script is written and routes to `voices/<option>.md` for the ONE
//   option the `tts` section is configured with, and `music-audio.md` does the same to `music/`. Each
//   provider file has its own budget, names its own topic and none of a sibling's, and every fact the
//   single file used to pin is still stated exactly once, in the file that now owns it;
// - no reference restates another's topic: a distinctive phrase of each topic appears in its own
//   file and in no other reference, so the split cannot degrade into copies of one summary;
// - the HyperFrames files carry the topics that make the engine usable — the pinned version, the
//   workspace, the steps, the finality of a refusal, the composition contract, the determinism bans,
//   the animatable allowlist, the CLI surface and the project file the CLI writes;
// - the design file carries real design decisions (four named palettes with hex values, a type scale
//   per frame shape, the contrast floor) rather than adjectives;
// - the ffmpeg file states the numbers OUR engine really uses, compared against `profiles.ts`,
//   `compose/video.ts` and `compose/audio.ts` themselves instead of being trusted as text;
// - the workflows cover only what these tools produce: a talking-head, avatar, lip-sync or faceswap
//   piece is not something this slice can make, so the word for it may not appear;
// - the preflight hard stop of S13 is machine-checkable: the FIRST execution step names `video_assets`
//   and `preflight`, and the Hard Rules say to stop and report the remedies verbatim;
// - every operation name and every quoted object key the skill uses exists in the REAL tool schema,
//   read from the two tool modules themselves, so the skill cannot promise an operation or a
//   parameter the tools do not declare; and no call example carries a provider or engine parameter,
//   because no operation takes one;
// - the `assets/` templates are documents the REAL validators accept, not illustrative JSON;
// - no retired narration cue name survives anywhere in the skill directory;
// - the skill's own prose names no other project: only `NOTICE.md` may name the project the
//   methodology was inspired by, and it already does;
// - the shipped size is REPORTED (words and estimated tokens per file, and the total), because the
//   whole point of the split is what a session actually pays for.
//
// The check over quoted names is deliberately narrow and stated as such: an identifier quoted with
// snake_case or an upper-case letter must be a name the schemas or the artifact/timeline/audio
// documents really declare, and every key of a quoted object literal must be one too. Free prose
// words are not scanned as parameter names, because a word is not a parameter. The browser and
// stylesheet vocabulary a composition is written in is listed once, below, so quoting it is not
// mistaken for promising a parameter.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createVideoAssetsTool } = require('../../lib/video-generation/assets-tool.ts');
const fileImport = require('../../lib/video-generation/file-import.ts');
const { createVideoComposeTool } = require('../../lib/video-generation/compose-tool.ts');
const { ARTIFACTS, validateArtifact } = require('../../lib/video-generation/artifacts.ts');
const {
  DEFAULT_MOTION_STRENGTH,
  MOTION_TYPES,
  SEGMENT_KINDS,
  TRANSITION_TYPES,
  validateTimeline,
} = require('../../lib/video-generation/compose/timeline.ts');
const { PROFILE_ASPECTS, PROFILES, profileForSize } = require('../../lib/video-generation/compose/profiles.ts');
const { buildMixArgv, muxAudio } = require('../../lib/video-generation/compose/audio.ts');
const { buildArgv } = require('../../lib/video-generation/compose/video.ts');
const hyperframes = require('../../lib/video-generation/compose/hyperframes.ts');
const { CATALOG } = require('../../lib/video-generation/piper/catalog.ts');
const { POOL } = require('../../lib/video-generation/wan/catalog.ts');
const generate = require('../../lib/video-generation/generate.ts');
const PUBLISH = require('../../lib/video-generation/publish.ts');
const { sectionIds, optionsOf } = require('../../lib/video-generation/sections.ts');

const ROOT = path.resolve(__dirname, '..', '..');
const SKILL_DIR = path.join(ROOT, 'skills', 'video-generation');
const SKILL_FILE = path.join(SKILL_DIR, 'SKILL.md');
const NOTICE_FILE = path.join(SKILL_DIR, 'NOTICE.md');
const REFERENCES_DIR = path.join(SKILL_DIR, 'references');
const WORKFLOWS_DIR = path.join(REFERENCES_DIR, 'workflows');
const HYPERFRAMES_DIR = path.join(REFERENCES_DIR, 'compose', 'hyperframes');
const ASSETS_DIR = path.join(SKILL_DIR, 'assets');

// The sections of the skill style guide, in their fixed order.
const SECTIONS = [
  'Activation Contract',
  'Hard Rules',
  'Decision Gates',
  'Execution Steps',
  'Output Contract',
  'References',
];

// The progressive-disclosure budgets. A token is estimated as four characters, which is the rule the
// style guide states; the hard maximum of the contract file is what a session pays before it knows
// which phase it is in, so it is the smallest of the three.
const HARD_MAX_TOKENS = Object.freeze({ skill: 700, reference: 1500, workflow: 400 });

// The floor every deferred file shares: a file thinner than this cannot be acted on, which is worse
// than not deferring at all.
const SUB_REFERENCE_FLOOR = 200;

// The shipped references, one per phase, and the kind workflows. Both lists are exact: a new file
// has to be added here, to the phase table and to the budget check, so nothing ships unmeasured.
const PHASE_REFERENCES = Object.freeze([
  'plan.md',
  'script-voice.md',
  'stock.md',
  'generate.md',
  'clip-craft.md',
  'music-audio.md',
  'compose.md',
  'hyperframes.md',
  'qc-review.md',
  'prompting.md',
  'publish.md',
]);
const WORKFLOW_FILES = Object.freeze(['explainer.md', 'short-social.md', 'product-demo.md', 'silent-broll.md']);

// The references a PHASE FILE routes to, instead of the phase table. `SKILL.md` is at its own budget
// and names the eleven phase files and no twelfth; the question of the person's own media is asked by
// a phase that already opened `stock.md` or a kind workflow, so the route lives there. Each entry
// declares the band it is held to and the shipped files that must name it, so a file reached this
// way is as reachable, and as measured, as one the table names: a route that points at nothing and a
// file nothing points at both fail.
const ROUTED_REFERENCES = Object.freeze({
  'own-media.md': Object.freeze({
    budget: Object.freeze({ min: 400, max: 800 }),
    from: Object.freeze(['stock.md', 'workflows/product-demo.md']),
  }),
});

// The provider files, one level below the TWO common files of a phase. `script-voice.md` is how a
// script is written and how any voice is asked to read it; `voices/` answers for ONE option of the
// `tts` section. `music-audio.md` and `music/` are the same pair for the `music` section. The split
// exists because a session must read the common file plus the file of the option the section is
// CONFIGURED with, and no other provider's file: so each provider file carries only its own option's
// facts, and a fact true of every option stays in the common file once.
const VOICE_COMMON = 'script-voice.md';
const MUSIC_COMMON = 'music-audio.md';
const VOICE_FILES = Object.freeze({
  piper: 'voices/piper.md',
  azure: 'voices/azure.md',
  elevenlabs: 'voices/elevenlabs.md',
  google: 'voices/google.md',
});
const MUSIC_FILES = Object.freeze({
  freesound: 'music/freesound.md',
  synth: 'music/synth.md',
});
const PROVIDER_REFERENCES = Object.freeze([...Object.values(VOICE_FILES), ...Object.values(MUSIC_FILES)]);

// A common file, and the option files it routes to. Both pairs are held to the same law.
const COMMON_FILES = Object.freeze([
  Object.freeze({ common: VOICE_COMMON, files: VOICE_FILES }),
  Object.freeze({ common: MUSIC_COMMON, files: MUSIC_FILES }),
]);

// The band every provider file is held to: deep enough to act on, and never wider than a phase
// reference, because a session pays for it in the same phase it pays for the common file.
const PROVIDER_BUDGET = Object.freeze({ min: SUB_REFERENCE_FLOOR, max: HARD_MAX_TOKENS.reference });

// The DEFERRED files, one level below the phase table, with the budget each one is held to. The
// range is the declared one: a file that grows past its ceiling is a file that stopped being one
// answer to one need.
const SUB_REFERENCES = Object.freeze({
  'compose/hyperframes/index.md': Object.freeze({ min: 200, max: 300 }),
  'compose/hyperframes/composition.md': Object.freeze({ min: 600, max: 1100 }),
  'compose/hyperframes/animation.md': Object.freeze({ min: 500, max: 900 }),
  'compose/hyperframes/cli.md': Object.freeze({ min: 500, max: 800 }),
  'compose/hyperframes/design.md': Object.freeze({ min: 400, max: 700 }),
  'compose/ffmpeg.md': Object.freeze({ min: 500, max: 900 }),
});

// The one file the phase table names for the engine, and the files it routes to. It is a POINTER:
// the pinned version, the finality of a refusal and the routes, and nothing that belongs in a file
// behind it. That is what its own narrow band is for.
const POINTER_REFERENCE = 'hyperframes.md';
const POINTER_BUDGET = Object.freeze({ min: 250, max: 350 });

// The files that hold the engine's own knowledge: the pointer plus everything it routes to.
const HYPERFRAMES_SET = Object.freeze([POINTER_REFERENCE, ...Object.keys(SUB_REFERENCES)]);

// The two files that carry a routing table: the pointer an agent lands on, and the index inside the
// folder. Every file either of them names has to exist, which is what makes the deferral navigable.
const ROUTING_FILES = Object.freeze([POINTER_REFERENCE, 'compose/hyperframes/index.md']);

// One distinctive phrase per reference: the topic it owns. Each must appear in its own file and in
// no other shipped explanation, which is what stops the split from collapsing into a summary of
// everything everywhere. A phrase is chosen to be the vocabulary of the phase, never a sentence.
const TOPIC_PHRASES = Object.freeze({
  'plan.md': 'duration budget',
  'script-voice.md': 'delivery cue',
  'voices/piper.md': 'es_AR-daniela-high',
  'voices/azure.md': '<emphasis level="strong">',
  'voices/elevenlabs.md': 'voice_settings.speed',
  'voices/google.md': 'Chirp3-HD',
  'stock.md': 'orientation',
  'own-media.md': "twice the frame's pixels",
  'generate.md': 'subject motion',
  'clip-craft.md': 'confusable',
  'music-audio.md': 'the mix is cut',
  'music/freesound.md': 'ShareAlike',
  'music/synth.md': 'accent on every cut start',
  'compose.md': 'transition_in',
  'hyperframes.md': 'refusal is final',
  'qc-review.md': 'review pass',
  'prompting.md': 'shot size',
  'publish.md': 'second production',
  'compose/hyperframes/index.md': 'one topic, one file',
  'compose/hyperframes/composition.md': 'sized root',
  'compose/hyperframes/animation.md': 'what may animate',
  'compose/hyperframes/cli.md': 'pipeline order',
  'compose/hyperframes/design.md': 'type scale',
  'compose/ffmpeg.md': 'failure modes',
});

// The topics the HyperFrames files must teach, and the one file that owns each. An agent that picks
// this engine has no other place to learn them, so each entry is asserted against its own file
// rather than against the folder as a whole.
const HYPERFRAMES_TOPICS = Object.freeze({
  '0.7.17': 'hyperframes.md', // the pinned version, which no agent types
  materializeWorkspace: 'compose/hyperframes/cli.md', // the function that writes the workspace
  'index.html': 'compose/hyperframes/cli.md', // the composition itself
  'hyperframes.json': 'compose/hyperframes/cli.md', // the project file the CLI writes
  'meta.json': 'compose/hyperframes/cli.md', // the caller's metadata
  'package.json': 'compose/hyperframes/cli.md', // the workspace package
  doctor: 'compose/hyperframes/cli.md', // the runtime check, first step
  lint: 'compose/hyperframes/cli.md', // the first engine step that can refuse
  validate: 'compose/hyperframes/cli.md', // the second engine step
  render: 'compose/hyperframes/cli.md', // the last engine step
  '--no-contrast': 'compose/hyperframes/cli.md', // the one optional validate flag
  'self-contained': 'compose/hyperframes/composition.md', // the composition loads nothing from outside
  'assets/': 'compose/hyperframes/composition.md', // an asset is a bare name under assets/
});

// The composition contract, fact by fact, each with the pattern that carries it. The engine runs in
// a browser and a collapsed box or an unregistered timeline is a VALID document, so these are the
// rules that decide whether a frame has anything in it at all.
const COMPOSITION_FACTS = Object.freeze([
  ['the standalone root form', /data-composition-id/],
  ['the standalone root sits in the body', /directly in `<body>`|in `<body>`/],
  ['the sub-composition root lives in a template', /<template>/],
  ['the sub-composition load attribute', /data-composition-src/],
  ['the hosting slot must agree with the inner id', /must\s+equal|same string|must match|has to match/],
  ['a clip and its timing attributes', /data-track-index/],
  ['the media clip attributes', /data-media-start/],
  ['the sized root rule', /explicitly sized|sized box|px box/],
  ['the height chain that collapses a child', /height: 100%/],
  ['exactly one paused timeline', /paused: true/],
  ['the timeline is built synchronously', /synchronous|not in a promise|synchronously/],
  ['the window key the timeline registers at', /window\.__timelines/],
  ['the render duration comes from the root', /data-duration`? is what the render|render length comes from/],
  ['the id uniqueness rule', /unique across the (?:assembled|whole) page/i],
  ['the prefixed id inside a sub-composition', /prefix every id/i],
  ['the full-bleed child rule', /full-bleed/],
  ['and that putting it on the root renders black', /black/],
  ['media straight inside the host root', /direct child|straight inside the host root/],
  ['the layout contract', /box-sizing: border-box/],
  ['text measured before it is placed', /pretext/],
  ['the self-contained rule', /self-contained/i],
]);

// The motion rules: what may animate, what may never run at render time, and the timing skeleton.
const ANIMATION_FACTS = Object.freeze([
  ['the animatable allowlist', /allowlist/i],
  ['opacity on the allowlist', /`?opacity`?/],
  ['backgroundColor on the allowlist', /backgroundColor/],
  ['borderRadius on the allowlist', /borderRadius/],
  ['display is never animated', /never animate `?display/],
  ['visibility is never animated', /visibility/],
  ['render-time clocks are banned', /Date\.now/],
  ['performance.now is banned', /performance\.now/],
  ['unseeded randomness is banned', /Math\.random/],
  ['a seeded PRNG replaces it', /seeded PRNG/],
  ['render-time network fetches are banned', /fetch/],
  ['pointer state may not decide a frame', /pointer/],
  ['infinite repeats are banned', /repeat: -1/],
  ['a finite count is computed instead', /finite\s+count/i],
  ['two timelines may not write one property', /two timelines|two writers/i],
  ['the hook window', /Hook \| 0-3 s/],
  ['the body window', /Body \| 3-27 s/],
  ['the close window', /Close \| 27-30 s/],
  ['easing is stated as a rule', /ease-out/],
  ['stagger is stated as a rule', /stagger/i],
]);

// The command surface, and the two consequences that decide how an agent verifies a frame.
const CLI_FACTS = Object.freeze([
  ['the pipeline order', /pipeline order/i],
  ['lint is static and fast', /static, fast/],
  ['validate is the runtime step', /runtime/],
  ['inspect sees the rendered layout over time', /rendered layout/i],
  ['snapshot is for the eye', /midpoint/i],
  ['preview is a server', /server/],
  ['render produces the file', /encode/],
  ['layout defects escape lint and validate', /layout defect[^.]*`?lint`?[^.]*`?validate`?/i],
  ['the directory argument', /\[dir\]/],
  ['--json is the machine answer', /--json/],
  ['the CLI may install its own skills', /HYPERFRAMES_SKIP_SKILLS=1/],
  ['init is the scaffold', /init/],
  ['the resolution choice', /--resolution/],
  ['the example choice', /--example/],
  ['the steps OUR engine runs today', /what our engine runs today/i],
  ['that inspect is one of them', /`inspect --json`/],
  ['that inspect clears only on an explicitly empty finding set', /explicitly empty finding set/],
  ['that snapshot and preview are the steps it does not run', /two steps it does not run/],
  ['that the project manifest carries no version of ours', /carries no version of ours/],
]);

// Every step of the vendor pipeline, in the order the pipeline states them. `cli.md` has to name
// them in this order, because a step that runs before another sees strictly less.
const CLI_STEPS = Object.freeze(['lint', 'validate', 'inspect', 'snapshot', 'preview', 'render']);

// The flags an agent may pass, exactly as the surface states them.
const CLI_FLAGS = Object.freeze([
  '--verbose',
  '--json',
  '--timeout',
  '--no-contrast',
  '--samples',
  '--at',
  '--port',
  '-o',
  '--output',
  '--fps',
  '--quality',
  '--format',
  '--docker',
  '--non-interactive',
  '--example',
  '--resolution',
  'HYPERFRAMES_SKIP_SKILLS=1',
]);

// Nothing this slice can produce is a talking head, an avatar, a lip-sync or a face swap.
const UNSUPPORTED_CAPABILITIES = /\b(?:talking[- ]head|avatar|lip[- ]?sync|faceswap)\b/i;

// The name of another project may not appear in the skill's own prose. `NOTICE.md` is the one place
// that names what inspired the methodology, which is what an attribution is for.
const OTHER_PROJECTS = Object.freeze(['OpenMontage', 'gentle-shell', 'pi-odd-worktree', 'minicut']);

// The product names of the engines and services OUR OWN tools drive. One of these per file that
// uses it: they are not foreign skills, and asserting them keeps the guard below from being
// satisfied by a reference that was emptied instead of cleaned.
const ALLOWED_PRODUCT_NAMES = Object.freeze([
  ['stock.md', 'Pexels'],
  ['stock.md', 'Pixabay'],
  ['stock.md', 'Wan'],
  ['generate.md', 'Wan'],
  ['generate.md', 'ffmpeg'],
  ['music-audio.md', 'freesound'],
  ['music/freesound.md', 'Freesound'],
  ['music/synth.md', 'synth'],
  ['voices/piper.md', 'piper'],
  ['voices/azure.md', 'Azure'],
  ['voices/elevenlabs.md', 'ElevenLabs'],
  ['voices/google.md', 'Google'],
  ['hyperframes.md', 'HyperFrames'],
  ['hyperframes.md', 'ffmpeg'],
  ['compose.md', 'ffmpeg'],
  ['compose/hyperframes/composition.md', 'GSAP'],
  ['compose/ffmpeg.md', 'libx264'],
  ['compose/hyperframes/cli.md', 'npx'],
]);

// The narration cue names an earlier design used. None of them is read by the shipped narration
// module, so none of them may survive in the skill a session is told to follow.
const RETIRED_CUES = [
  'pace',
  'energy',
  'emphasis_words',
  'pause_before_seconds',
  'pause_after_seconds',
  'provider_text',
];

// The browser and stylesheet vocabulary a composition is written in. Quoting one is quoting the
// platform the engine renders, not promising a parameter of our tools.
const ENGINE_VOCABULARY = Object.freeze([
  'backgroundColor',
  'borderRadius',
  'setTimeout',
  'registry',
  'paths',
  'blocks',
  'components',
]);

// The operations the skill MUST name to be able to drive the workflow of S13, per tool.
const REQUIRED_OPERATIONS = [...createVideoAssetsTool({}).parameters.properties.operation.enum,
  ...createVideoComposeTool({}).parameters.properties.operation.enum];

// Every document the skill may quote a key of, so the quoted-key check can tell a promised
// parameter from a field the artifacts and the timeline really declare. The artifact fields are
// read from `artifacts.ts` itself; the rest is the shape `compose-tool.ts` and `compose/timeline.ts`
// validate, restated here as the closed vocabulary a template may use.
function artifactFieldNames() {
  return ARTIFACTS.flatMap((entry) => entry.fields.map((declared) => declared.key));
}

const DOCUMENT_FIELDS = [
  // `compose/timeline.ts`: a segment, its motion, its transition and its caption.
  'segments',
  'width',
  'height',
  'fps',
  'id',
  'kind',
  'file',
  'duration',
  'in_seconds',
  'motion',
  'type',
  'strength',
  'transition_in',
  'caption',
  'text',
  'start',
  'end',
  // `compose-tool.ts`: the optional audio block.
  'audio',
  'narration',
  'music',
  'asset',
  'volume',
  'fade_in',
  'fade_out',
  'ducking',
  'duck_db',
  'attack_ms',
  'release_ms',
  'loudnorm_target',
  // `narration.ts`: one script section and its delivery cues.
  'delivery',
  'rate',
  'intensity',
  'stress_words',
  'lead_in_seconds',
  'tail_seconds',
  'markup_text',
  // `narration.ts` / `music.ts` answers and the manifest.
  'voice',
  'digest',
  'licence',
  'source',
  'author',
  'title',
  'platform',
  'target_duration',
  'scenes',
  'assets',
  'engine',
  'output',
  'candidates',
  // `music.ts`: what a synthesized bed and a searched track record.
  'cuts',
  'mood',
  'tempo',
  'seed',
  'attribution',
  // `compose/hyperframes.ts` and `resolve.ts`: the result a refused step answers with.
  'ok',
  'step',
  'sentence',
  'tail',
  // `stock.ts` / `music.ts`: what one candidate and one recorded entry carry.
  'provider',
  'pageUrl',
  'downloadUrl',
  'licenceUrl',
  'bytes',
];

// The proper nouns the skill is allowed to write: the two stock providers, the two music sources (one
// of them a service), the three voices, Pi and the optional engine. They are the closed catalog of
// `sections.ts` plus the host, not a free list.
const PROPER_NOUNS = [
  'Pexels',
  'Pixabay',
  'Freesound',
  'Azure',
  'ElevenLabs',
  'Piper',
  'Pi',
  'HyperFrames',
  'ASS',
  'JSON',
  'LUFS',
];

const TOOL_PARAMETERS = [...new Set([
  ...Object.keys(createVideoAssetsTool({}).parameters.properties),
  ...Object.keys(createVideoComposeTool({}).parameters.properties),
])];

const OPERATION_NAMES = new Set(REQUIRED_OPERATIONS);
const TOOL_NAMES = ['video_assets', 'video_compose'];
const ARTIFACT_NAMES = ARTIFACTS.map((entry) => entry.name);

// The engine's own exported names are real symbols, so quoting one in the reference is quoting the
// module rather than inventing an identifier. `materializeWorkspace` is the one the reference leans
// on, and it is asserted to exist below rather than trusted.
const ENGINE_EXPORTS = Object.keys(hyperframes);

const KNOWN_NAMES = new Set([
  ...TOOL_PARAMETERS,
  ...TOOL_NAMES,
  ...ARTIFACT_NAMES,
  ...artifactFieldNames(),
  ...DOCUMENT_FIELDS,
  ...OPERATION_NAMES,
  ...sectionIds,
  ...sectionIds.flatMap((id) => optionsOf(id).map((option) => option.id)),
  ...MOTION_TYPES,
  ...TRANSITION_TYPES,
  ...SEGMENT_KINDS,
  ...PROFILE_ASPECTS,
  ...PROPER_NOUNS,
  ...ENGINE_VOCABULARY,
  ...ENGINE_EXPORTS,
]);

// --- reading the skill --------------------------------------------------------------------

function readSkill() {
  return fs.readFileSync(SKILL_FILE, 'utf8');
}

function splitDocument(text) {
  const lines = text.split('\n');
  assert.equal(lines[0], '---', 'SKILL.md opens with a frontmatter fence');
  const end = lines.indexOf('---', 1);
  assert.ok(end > 0, 'SKILL.md closes its frontmatter fence');
  return { frontmatter: lines.slice(1, end), body: lines.slice(end + 1).join('\n') };
}

// The `key: value` lines of the frontmatter, with the nested metadata block kept distinct because
// its keys are indented.
function frontmatterFields(frontmatter) {
  const top = new Map();
  const nested = [];
  for (const line of frontmatter) {
    const match = /^([A-Za-z_][\w-]*):(.*)$/.exec(line);
    if (match) {
      top.set(match[1], match[2].trim());
      continue;
    }
    assert.match(line, /^\s+\S/, `unexpected frontmatter line: ${JSON.stringify(line)}`);
    nested.push(line);
  }
  return { top, nested };
}

function headings(body) {
  return [...body.matchAll(/^## +(.+?) *$/gm)].map((match) => match[1]);
}

function sectionText(body, name) {
  const start = body.search(new RegExp(`^## +${name} *$`, 'm'));
  assert.ok(start >= 0, `SKILL.md has a ${name} section`);
  const rest = body.slice(start + 1);
  const next = rest.search(/^## /m);
  return next === -1 ? rest : rest.slice(0, next);
}

// Every file of the skill directory, so a check covers what ships rather than a list written here.
function skillFiles(dir = SKILL_DIR) {
  const found = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) found.push(full);
    }
  };
  walk(dir);
  return found.sort();
}

const relative = (file) => path.relative(SKILL_DIR, file).split(path.sep).join('/');
const referenceFile = (name) => path.join(REFERENCES_DIR, name);
const readReference = (name) => fs.readFileSync(referenceFile(name), 'utf8');

// The markdown of one directory, as bare file names.
function markdownIn(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .sort();
}

// Every markdown file under `references/`, as a path relative to it, so a deferred file is covered
// by the same budget, topic and URL checks as a phase file.
function allReferenceFiles(dir = REFERENCES_DIR, prefix = '') {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const name = `${prefix}${entry.name}`;
    if (entry.isDirectory()) found.push(...allReferenceFiles(path.join(dir, entry.name), `${name}/`));
    else if (entry.isFile() && entry.name.endsWith('.md')) found.push(name);
  }
  return found.sort();
}

const topReferenceFiles = () => markdownIn(REFERENCES_DIR);
const workflowFiles = () => markdownIn(WORKFLOWS_DIR);
const phaseFile = (name) => path.join(REFERENCES_DIR, name);
const workflowFile = (name) => path.join(WORKFLOWS_DIR, name);

// The estimate the style guide states: four characters per token, rounded up.
function tokenEstimate(text) {
  return Math.ceil(text.trim().length / 4);
}

function wordCount(text) {
  return text.trim().split(/\s+/).filter((word) => word !== '').length;
}

// The rows of every table in a document, as arrays of cell strings. A separator row is dropped.
function tableRows(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) continue;
    const cells = trimmed.slice(1, -1).split('|').map((cell) => cell.trim());
    if (cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell))) continue;
    rows.push(cells);
  }
  return rows;
}

// Every `….md` a routing table names, resolved from `references/` and from the routing file itself.
function routedNames(name) {
  const names = new Set();
  for (const cells of tableRows(readReference(name))) {
    for (const cell of cells) {
      for (const match of cell.matchAll(/`([^`\n]+\.md)`/g)) names.add(match[1]);
    }
  }
  return [...names];
}

const routedPath = (name, target) => [
  path.resolve(REFERENCES_DIR, target),
  path.resolve(path.dirname(referenceFile(name)), target),
].find((candidate) => fs.existsSync(candidate));

// --- the frontmatter -----------------------------------------------------------------------

describe('SKILL.md frontmatter', () => {
  test('declares the skill name, one quoted Trigger description line, the licence and the metadata', () => {
    const { frontmatter } = splitDocument(readSkill());
    const { top, nested } = frontmatterFields(frontmatter);

    assert.equal(top.get('name'), 'video-generation');
    assert.equal(top.get('license'), 'Apache-2.0');

    const descriptions = frontmatter.filter((line) => /^description:/.test(line));
    assert.equal(descriptions.length, 1, 'exactly one description key, on one physical line');
    const description = top.get('description');
    assert.ok(description.startsWith('"'), 'the description is quoted');
    assert.ok(description.endsWith('"'), 'the description closes its quote on the same line');
    const inner = description.slice(1, -1);
    assert.ok(inner.startsWith('Trigger: '), 'the description starts with its trigger words');
    for (const trigger of ['make a video', 'video_assets', 'video_compose', 'create a short', 'render a video']) {
      assert.ok(inner.includes(trigger), `the description names the trigger "${trigger}"`);
    }
    assert.ok(!inner.includes('"'), 'the description carries no quote of its own');

    assert.ok(frontmatter.includes('metadata:'), 'the metadata block opens');
    const author = nested.map((line) => line.trim());
    assert.ok(author.includes('author: gentleman-programming'), 'the metadata names the author');
    assert.ok(author.includes('version: "1.0"'), 'the metadata states the version as a string');
  });
});

// --- the sections and the contract budget --------------------------------------------------

describe('SKILL.md sections and budget', () => {
  test('holds the six sections in the order the style guide fixes', () => {
    const { body } = splitDocument(readSkill());
    assert.deepEqual(headings(body), SECTIONS, 'the six sections, in order, and nothing else at that level');
  });

  test('keeps the whole file inside the contract budget', () => {
    const text = readSkill();
    const tokens = tokenEstimate(text);
    assert.ok(
      tokens <= HARD_MAX_TOKENS.skill,
      `SKILL.md is ${text.trim().length} characters, about ${tokens} tokens: at most ${HARD_MAX_TOKENS.skill}`,
    );
  });

  test('carries the contract and nothing else: the gates and the sample gate are stated', () => {
    const { body } = splitDocument(readSkill());
    assert.match(sectionText(body, 'Decision Gates'), /sample: true/, 'the narration sample gate is stated');
    assert.match(sectionText(body, 'Decision Gates'), /render/, 'the render gate is stated');
    assert.match(sectionText(body, 'Output Contract'), /determinism/i, 'the determinism line is part of the report');
    assert.match(sectionText(body, 'Output Contract'), /licence/i, 'the licences are part of the report');
    assert.doesNotMatch(body, /^### /m, 'no sub-section: the contract stays one page');
  });

  test('states the generated clip\'s own gate: one sample before the longer clip', () => {
    const { body } = splitDocument(readSkill());
    const gates = sectionText(body, 'Decision Gates');
    assert.match(gates, /`video_generate`/, 'the gate names the operation that generates');
    assert.match(gates, /sample/i, 'a sample clip is what has to be approved');
    assert.match(gates, /longer clip/i, 'the gate sits between the sample and the longer clip');
  });
});

// --- the phase table: progressive disclosure -----------------------------------------------

describe('the phase table', () => {
  const tableRowsOfReferences = () => {
    const { body } = splitDocument(readSkill());
    const references = sectionText(body, 'References');
    const rows = [];
    for (const line of references.split('\n')) {
      const match = /^\|\s*([^|]+?)\s*\|(.+?)\|?\s*$/.exec(line);
      if (!match) continue;
      if (/^:?-{2,}/.test(match[1].trim())) continue;
      const files = [...match[2].matchAll(/`([^`]+)`/g)].map((entry) => entry[1]);
      if (files.length === 0) continue;
      rows.push({ phase: match[1].trim(), files });
    }
    return rows;
  };

  test('names every shipped phase reference, and every named file exists under references/', () => {
    const rows = tableRowsOfReferences();
    const named = rows.flatMap((row) => row.files);
    // A cell is a path relative to `references/`, which the section states once above the table.
    for (const file of topReferenceFiles()) {
      // A routed file is reached from a phase file, not from the table: its own route is asserted
      // below, in the block that holds its budget.
      if (Object.hasOwn(ROUTED_REFERENCES, file)) continue;
      assert.ok(named.includes(file), `the phase table names ${file}`);
      assert.ok(fs.statSync(phaseFile(file)).size > 0, `references/${file} is not empty`);
    }
    for (const name of PHASE_REFERENCES) {
      assert.ok(named.includes(name), `the phase table names ${name}`);
    }
    for (const file of workflowFiles()) {
      assert.ok(named.includes(`workflows/${file}`), `the phase table names workflows/${file}`);
      assert.ok(fs.statSync(workflowFile(file)).size > 0, `references/workflows/${file} is not empty`);
    }
    for (const file of named) {
      assert.ok(fs.existsSync(path.join(REFERENCES_DIR, file)), `the phase table names a file that exists: references/${file}`);
    }
    const { body } = splitDocument(readSkill());
    assert.match(sectionText(body, 'References'), /under `references\/`/, 'the section says where the cells resolve');
  });

  test('ships exactly the references and workflows this contract measures', () => {
    assert.deepEqual(
      topReferenceFiles(),
      [...PHASE_REFERENCES, ...Object.keys(ROUTED_REFERENCES)].sort(),
      'references/ holds the phase files, the routed files, and nothing else',
    );
    assert.deepEqual(
      allReferenceFiles(),
      [
        ...PHASE_REFERENCES,
        ...Object.keys(ROUTED_REFERENCES),
        ...Object.keys(SUB_REFERENCES),
        ...PROVIDER_REFERENCES,
        ...WORKFLOW_FILES.map((file) => `workflows/${file}`),
      ].sort(),
      'references/ holds the phase files, the routed files, the declared deferred files, the provider files and the workflows, and nothing else',
    );
    assert.deepEqual(workflowFiles(), [...WORKFLOW_FILES].sort(), 'references/workflows/ holds the kind workflows');
  });
});

// --- the reference budgets and their topics ------------------------------------------------

describe('the references', () => {
  test('keeps each phase reference inside its own token budget', () => {
    for (const file of topReferenceFiles()) {
      const text = fs.readFileSync(phaseFile(file), 'utf8');
      const tokens = tokenEstimate(text);
      assert.ok(
        tokens <= HARD_MAX_TOKENS.reference,
        `references/${file} is about ${tokens} tokens: at most ${HARD_MAX_TOKENS.reference}`,
      );
      assert.ok(tokens >= 200, `references/${file} is about ${tokens} tokens: it has to be deep enough to act on`);
    }
  });

  test('keeps each deferred file inside the budget it declares', () => {
    for (const [name, budget] of Object.entries(SUB_REFERENCES)) {
      assert.ok(fs.existsSync(referenceFile(name)), `references/${name} ships`);
      const tokens = tokenEstimate(readReference(name));
      assert.ok(tokens <= budget.max, `references/${name} is about ${tokens} tokens: at most ${budget.max}`);
      assert.ok(
        tokens >= Math.max(SUB_REFERENCE_FLOOR, budget.min),
        `references/${name} is about ${tokens} tokens: at least ${Math.max(SUB_REFERENCE_FLOOR, budget.min)}`,
      );
    }
  });

  test('keeps each provider file inside the band that phase pays for', () => {
    for (const name of PROVIDER_REFERENCES) {
      assert.ok(fs.existsSync(referenceFile(name)), `references/${name} ships`);
      const tokens = tokenEstimate(readReference(name));
      assert.ok(tokens <= PROVIDER_BUDGET.max, `references/${name} is about ${tokens} tokens: at most ${PROVIDER_BUDGET.max}`);
      assert.ok(tokens >= PROVIDER_BUDGET.min, `references/${name} is about ${tokens} tokens: at least ${PROVIDER_BUDGET.min}`);
    }
  });

  test('keeps each workflow inside its own token budget', () => {
    for (const file of workflowFiles()) {
      const text = fs.readFileSync(workflowFile(file), 'utf8');
      const tokens = tokenEstimate(text);
      assert.ok(
        tokens <= HARD_MAX_TOKENS.workflow,
        `references/workflows/${file} is about ${tokens} tokens: at most ${HARD_MAX_TOKENS.workflow}`,
      );
      assert.ok(tokens >= 120, `references/workflows/${file} is about ${tokens} tokens: too thin to follow`);
    }
  });

  test('gives each topic to one file and to no other', () => {
    const shipped = [...allReferenceFiles().map(referenceFile), ...workflowFiles().map(workflowFile)];
    for (const [name, phrase] of Object.entries(TOPIC_PHRASES)) {
      const own = readReference(name).toLowerCase();
      assert.ok(own.includes(phrase.toLowerCase()), `references/${name} owns its topic ("${phrase}")`);
      for (const other of shipped) {
        if (relative(other) === `references/${name}`) continue;
        const text = fs.readFileSync(other, 'utf8').toLowerCase();
        assert.ok(
          !text.includes(phrase.toLowerCase()),
          `${relative(other)} does not restate references/${name}'s topic ("${phrase}")`,
        );
      }
    }
  });

  test('narrates no capability this slice cannot produce', () => {
    for (const file of skillFiles().filter((entry) => entry.endsWith('.md'))) {
      const text = fs.readFileSync(file, 'utf8');
      const found = UNSUPPORTED_CAPABILITIES.exec(text);
      assert.equal(found, null, `${relative(file)} names no unsupported capability (found "${found === null ? '' : found[0]}")`);
    }
  });

  test('names no other project, because the prose is this package\'s own', () => {
    for (const file of skillFiles().filter((entry) => entry.endsWith('.md') && entry !== NOTICE_FILE)) {
      const text = fs.readFileSync(file, 'utf8');
      for (const project of OTHER_PROJECTS) {
        assert.ok(!text.includes(project), `${relative(file)} names no other project ("${project}")`);
      }
    }
    assert.match(fs.readFileSync(NOTICE_FILE, 'utf8'), /AGPL-3\.0/, 'NOTICE.md keeps its attribution');
  });
});

// --- the configured option's own file -----------------------------------------------------

// The user's requirement, verbatim: "si no uso elevenlabs para tts no tiene porque leer y saber como
// generar con elevenlabs los tts [...] solo lea lo que siempre debe leer y lo referente a su stack
// especifico configurado". A phase's common file teaches what every option shares and routes to ONE
// provider file — the one whose option the section is configured with — and a provider file carries
// nothing of a sibling's. These checks hold that split: one file per option of the section, the
// routing row the reader lands on, no option's own rule in the common file, and every moved fact
// still stated once.
const MOVED_FACTS = Object.freeze([
  ['voices/piper.md', 'an installed voice id', /es_AR-daniela-high/],
  ['voices/piper.md', 'an English voice', /en_US-lessac-medium/],
  ['voices/piper.md', 'its missing-voice sentence', /That piper voice is not installed; install it with \/video-generation\./],
  ['voices/azure.md', 'the voice shape', /xx-XX-NameNeural/],
  ['voices/azure.md', 'the voice example', /es-ES-ElviraNeural/],
  ['voices/azure.md', 'the credential shape', /<region>:<key>/],
  ['voices/azure.md', 'that the region is not the voice', /region[^.\n]*not part of the voice/i],
  ['voices/azure.md', 'the rate as a prosody percentage', /prosody rate, 0\.7 to 1\.2/],
  ['voices/azure.md', 'its missing-key sentence', /Azure narration needs an API key; configure the tts section with \/video-generation\./],
  ['voices/azure.md', 'its malformed-credential sentence', /An Azure speech key is stored as <region>:<key>/],
  ['voices/elevenlabs.md', 'the opaque id', /opaque id/],
  ['voices/elevenlabs.md', "the person's own library", /person's own library/i],
  ['voices/elevenlabs.md', 'that an id is never invented', /never invent one/i],
  ['voices/elevenlabs.md', 'the speed setting', /voice_settings\.speed/],
  ['voices/elevenlabs.md', 'its missing-key sentence', /ElevenLabs narration needs an API key/],
  ['voices/google.md', 'the four-million families', /four million characters each for Standard and WaveNet/],
  ['voices/google.md', 'the one-million families', /Neural2, Studio, Polyglot and Chirp3-HD/],
  ['voices/google.md', 'the refused products', /Gemini TTS and the instant custom voice have NO free monthly allowance/],
  ['voices/google.md', 'the request bound', /5,000 bytes/],
  ['voices/google.md', 'the split at sentence boundaries', /sentence boundar/],
  ['voices/google.md', 'its own 400 sentence', /Google refused the request \(400\)/],
  ['voices/google.md', 'its missing-key sentence', /Google narration needs an API key/],
  ['music/freesound.md', 'the licences that survive', /CC0 and CC-BY/],
  ['music/freesound.md', 'the licences that are dropped', /NonCommercial, NoDerivatives, ShareAlike or Sampling/],
  ['music/freesound.md', 'the attribution rule', /CC-BY candidate carries its `attribution` text/],
  ['music/synth.md', 'the cut-aligned accent', /accent on every cut start/],
  ['music/synth.md', 'the licence it records', /generated locally/],
]);

describe("the configured option's own file", () => {
  const shippedText = () => [
    ...allReferenceFiles().map((name) => ({ name, text: readReference(name) })),
    ...workflowFiles().map((name) => ({ name: `workflows/${name}`, text: fs.readFileSync(workflowFile(name), 'utf8') })),
  ];

  test('holds one file per option of each section, and the catalog and the disk agree', () => {
    for (const [section, files] of [['tts', VOICE_FILES], ['music', MUSIC_FILES]]) {
      assert.deepEqual(
        Object.keys(files).sort(),
        optionsOf(section).map((option) => option.id).sort(),
        `exactly one file per option of the ${section} section`,
      );
      for (const [option, file] of Object.entries(files)) {
        assert.ok(fs.existsSync(referenceFile(file)), `references/${file} ships the ${section} option ${option}`);
      }
    }
  });

  test('routes from a common file to its own provider files and to no other', () => {
    for (const { common, files } of COMMON_FILES) {
      const text = readReference(common);
      for (const file of Object.values(files)) {
        assert.ok(text.includes(`\`${file}\``), `references/${common} routes to ${file}`);
      }
      const routed = [...text.matchAll(/`((?:voices|music)\/[a-z0-9-]+\.md)`/g)].map((match) => match[1]);
      assert.deepEqual(
        [...routed].sort(),
        Object.values(files).sort(),
        `references/${common} routes to its own files and to no other phase's`,
      );
    }
  });

  test('names no option-specific rule in a common file, apart from the routing row per option', () => {
    for (const { common, files } of COMMON_FILES) {
      const named = new Map();
      for (const line of readReference(common).split('\n')) {
        for (const option of Object.keys(files)) {
          if (!new RegExp(`\\b${option}\\b`, 'i').test(line)) continue;
          named.set(option, (named.get(option) ?? 0) + 1);
          // The one place an option of the section may appear: the row that sends the reader to the
          // file for it. Whatever that option does lives behind the row.
          assert.match(
            line.trim(),
            new RegExp('^\\|\\s*`?' + option + '`?\\s*\\|\\s*`' + files[option] + '`\\s*\\|$', 'i'),
            `references/${common} names ${option} only in the routing row that points at ${files[option]}: ${JSON.stringify(line)}`,
          );
        }
      }
      assert.deepEqual(
        [...named.keys()].sort(),
        Object.keys(files).sort(),
        `references/${common} routes to every option of its section`,
      );
    }
  });

  test('keeps a sibling out of a provider file', () => {
    for (const { files } of COMMON_FILES) {
      for (const [option, file] of Object.entries(files)) {
        const text = readReference(file);
        assert.ok(new RegExp(`\\b${option}\\b`, 'i').test(text), `references/${file} names its own option ${option}`);
        for (const other of Object.keys(files)) {
          if (other === option) continue;
          assert.equal(
            new RegExp(`\\b${other}\\b`, 'i').test(text),
            false,
            `references/${file} names no sibling option (${other})`,
          );
        }
      }
    }
  });

  test('teaches each voice how it applies the cue, and each music source its operation', () => {
    for (const file of Object.values(VOICE_FILES)) {
      for (const cue of ['`rate`', '`markup_text`']) {
        assert.ok(readReference(file).includes(cue), `references/${file} says what it does with ${cue}`);
      }
    }
    const freesound = readReference(MUSIC_FILES.freesound);
    for (const operation of ['`music_search`', '`music_fetch`']) {
      assert.ok(freesound.includes(operation), `references/${MUSIC_FILES.freesound} names ${operation}`);
    }
    assert.ok(
      readReference(MUSIC_FILES.synth).includes('`music_synthesize`'),
      `references/${MUSIC_FILES.synth} names its operation`,
    );
  });

  test('keeps every moved fact, once, in the file that owns it', () => {
    const shipped = shippedText();
    for (const [owner, label, pattern] of MOVED_FACTS) {
      assert.match(readReference(owner), pattern, `references/${owner} still states ${label}`);
      for (const { name, text } of shipped) {
        if (name === owner) continue;
        assert.doesNotMatch(text, pattern, `${name} does not restate references/${owner}'s ${label}`);
      }
    }
  });
});

// --- the routing tables: deferred loading --------------------------------------------------

describe('the deferred routes', () => {
  test('keeps the pointer inside its own narrow budget, so it stays a pointer', () => {
    const tokens = tokenEstimate(readReference(POINTER_REFERENCE));
    assert.ok(
      tokens <= POINTER_BUDGET.max,
      `references/${POINTER_REFERENCE} is about ${tokens} tokens: at most ${POINTER_BUDGET.max}`,
    );
    assert.ok(
      tokens >= POINTER_BUDGET.min,
      `references/${POINTER_REFERENCE} is about ${tokens} tokens: at least ${POINTER_BUDGET.min}`,
    );
  });

  test('names only files that exist, in every routing table', () => {
    let checked = 0;
    for (const name of ROUTING_FILES) {
      const targets = routedNames(name);
      assert.ok(targets.length >= 4, `references/${name} routes to the files below it`);
      for (const target of targets) {
        assert.ok(routedPath(name, target) !== undefined, `references/${name} routes to a file that exists: ${target}`);
        checked += 1;
      }
    }
    assert.ok(checked > 0, 'a route was checked');
  });

  test('routes to every declared deferred file from the pointer, so none is unreachable', () => {
    const text = readReference(POINTER_REFERENCE);
    for (const name of Object.keys(SUB_REFERENCES)) {
      assert.ok(text.includes(name), `references/${POINTER_REFERENCE} routes to ${name}`);
    }
  });

  test('the index inside the folder names each detail file', () => {
    const text = readReference('compose/hyperframes/index.md');
    for (const name of Object.keys(SUB_REFERENCES)
      .filter((entry) => entry.startsWith('compose/hyperframes/') && entry !== 'compose/hyperframes/index.md')) {
      assert.ok(
        text.includes(path.basename(name)),
        `references/compose/hyperframes/index.md names ${path.basename(name)}`,
      );
    }
  });

  test('the pointer states which engine to choose and that a refusal ends the attempt', () => {
    const text = readReference(POINTER_REFERENCE);
    assert.match(text, /stock cut/i, 'the pointer says when the engine beats a stock cut');
    assert.match(text, /refusal is final/i, 'a refusal is stated as final');
    assert.match(text.toLowerCase(), /no fallback/, 'no fallback to ffmpeg is stated');
    assert.match(text, /`?engine`? section|configured engine/i, 'the engine is a configured option, not a parameter');
  });
});

// --- the person's own media -------------------------------------------------------------------

// The user's requirement, verbatim: "tampoco agregar burocracia innecesaria, queremos calidad". The
// person's own file brings NO new artifact, no gate and no phase: `file_import` already answers a
// `fit:` verdict against the production's frame, and the one file this routes to holds only what
// changes the result — the size to bring, what each verdict means, that a screen is shown directly
// instead of handed to a model, the reused capture as the consistency anchor, and the device shot
// that only the HyperFrames engine can draw. These checks hold the file to its own narrow budget, to
// its routes, and to the four verdicts read from the module that answers them.
describe("the person's own media", () => {
  const text = () => readReference('own-media.md');
  const flat = () => text().replace(/\s+/g, ' ');
  const lineWith = (...words) => text()
    .split('\n')
    .find((line) => words.every((word) => line.toLowerCase().includes(word)));

  test('keeps its own budget, and is named by every file that sends a reader there', () => {
    const { budget, from } = ROUTED_REFERENCES['own-media.md'];
    assert.ok(fs.existsSync(referenceFile('own-media.md')), 'references/own-media.md ships');
    const tokens = tokenEstimate(text());
    assert.ok(tokens <= budget.max, `references/own-media.md is about ${tokens} tokens: at most ${budget.max}`);
    assert.ok(tokens >= budget.min, `references/own-media.md is about ${tokens} tokens: at least ${budget.min}`);
    for (const source of from) {
      assert.ok(readReference(source).includes('`own-media.md`'), `references/${source} routes to own-media.md`);
    }
  });

  test('names the four verdicts the import answers, and what to do with each one', () => {
    // The verdicts are read from the module itself, so the file cannot drift from the answer a
    // caller actually reads on its `fit:` line.
    const verdicts = [
      fileImport.fitOf({ width: 1920, height: 1080, platform: '16:9' }).state,
      fileImport.fitOf({ width: 640, height: 360, platform: '16:9' }).state,
      fileImport.fitOf({ width: 1080, height: 1080, platform: '16:9' }).state,
      fileImport.fitOf({}).state,
    ];
    assert.deepEqual(verdicts, ['fits', 'upscaled', 'padded', 'not_checked'], 'the four states the module answers');
    for (const verdict of verdicts) {
      const label = verdict.replace('_', ' ');
      // The answer states the verdict in words on its `fit:` line, so the file quotes the word it
      // will read there and not a name invented here.
      assert.match(text(), new RegExp('`' + label + '\\b'), `own-media.md names the verdict ${label}`);
    }
    assert.match(flat(), /larger|bigger/i, 'an upscaled picture is answered with a larger capture');
    assert.match(flat(), /accept the softness/i, 'or the softness is accepted out loud');
    assert.match(lineWith('padded', 'background') ?? '', /padded/i, 'padded is answered with a chosen bar');
    assert.match(flat(), /frame's shape/i, 'or with a capture at the frame\'s shape');
  });

  test('states the size to bring, and twice it for a move', () => {
    assert.match(flat(), /frame's pixels at least/i, 'the floor is the frame\'s own size');
    assert.match(flat(), /twice the frame's pixels/i, 'a still that will move brings twice that');
    assert.match(flat(), /zoom|pan/i, 'the moves that need it are named');
    assert.match(flat(), /twice the pixel density/i, 'the capture advice is stated');
    assert.match(flat(), /crop[^.]*shape of the (?:video|frame)/i, 'and to crop to the shape before importing');
  });

  test('says a screen is shown directly, and that `from_asset` is never for it', () => {
    assert.match(flat(), /screenshot of an interface/i, 'an interface screenshot is the case');
    assert.match(flat(), /directly/i, 'it goes into the shot itself');
    assert.match(text(), /`from_asset`/, 'the generation input is named');
    assert.match(flat(), /never for the screen|not for the screen/i, 'it is never the screen the person asked to see');
    assert.match(flat(), /background|ambience/i, 'what it is for is stated instead');
  });

  test('states that one reused capture anchors the look across shots', () => {
    assert.match(flat(), /consistency anchor/i, 'the reused file is named as the anchor');
    assert.match(flat(), /same capture[^.]*same crop[^.]*same grade/i, 'the three things held equal are named');
  });

  test('gives the device or window shot only to the HyperFrames engine, and routes there', () => {
    const header = text().split('\n').find((line) => /device|floating window/i.test(line));
    assert.ok(header !== undefined, 'the optional shot is named');
    assert.match(flat(), /only when[^.]*`?engine`? is `?hyperframes/i, 'the configured engine is the condition');
    assert.match(text(), /`?hyperframes\.md`?/, 'the engine pointer is named');
    for (const route of ['compose/hyperframes/composition.md', 'compose/hyperframes/design.md']) {
      assert.ok(text().includes(route), `own-media.md routes to ${route} for how, and invents no API`);
      assert.ok(fs.existsSync(referenceFile(route)), `${route} really ships`);
    }
    assert.match(flat(), /padded|full frame/i, 'the other engine\'s answer is stated in one clause');
  });
});

// --- the publication stage -------------------------------------------------------------------

// T22 (S12): the target is ASKED at the plan phase and never guessed, one render serves several
// targets only when all of them take its shape, and nothing in this package uploads. The file is a
// phase reference, so it is reached from the phase table, measured with the others, and routed to
// from the two phases that ask the question and review the answer.
describe('the publication stage', () => {
  const text = () => readReference('publish.md');
  const flat = () => text().replace(/\s+/g, ' ');

  test('keeps the band its own phase pays for, and is in the phase table', () => {
    const tokens = tokenEstimate(text());
    assert.ok(tokens <= 800, `references/publish.md is about ${tokens} tokens: at most the 800 it targets`);
    assert.ok(tokens >= 500, `references/publish.md is about ${tokens} tokens: at least 500`);
    assert.deepEqual(
      Object.keys(PUBLISH.TARGETS).filter((id) => !text().includes(id)),
      [],
      'every target the module accepts is named by the file that asks for one',
    );
  });

  test('routes from the plan phase and from the review', () => {
    for (const source of ['plan.md', 'qc-review.md']) {
      assert.ok(readReference(source).includes('`publish.md`'), `references/${source} routes to publish.md`);
    }
  });

  test('says the target is asked, and that several targets are one shape or another production', () => {
    assert.match(flat(), /ask which platform or medium/i, 'the target is asked');
    assert.match(flat(), /never infer it/i, 'it is never guessed');
    assert.match(flat(), /ONLY when every one of them takes the render's own shape/, 'multi-target is bounded');
    assert.match(flat(), /second production/i, 'the other shape is another production');
    assert.match(flat(), /crops|re-frames/i, 'and nothing here crops');
  });

  test('says what the package holds and that nothing is uploaded', () => {
    assert.ok(text().includes('`publish/<target>/`'), 'the folder is named');
    assert.match(flat(), /metadata\.json/, 'the metadata document is named');
    assert.match(flat(), /same bytes/, 'determinism is stated');
    assert.match(flat(), /never uploads/i, 'the upload is refused in words');
    assert.match(flat(), /person's step/i, "and posting is the person's step");
    assert.match(flat(), /platform's to state/i, "a platform limit is the platform's to state");
  });
});

// --- the HyperFrames files -----------------------------------------------------------------

describe('the HyperFrames files', () => {
  const textOf = (name) => readReference(name);

  test('teach the topics an agent needs to run that engine, each in the file that owns it', () => {
    for (const [topic, owner] of Object.entries(HYPERFRAMES_TOPICS)) {
      assert.ok(
        textOf(owner).toLowerCase().includes(topic.toLowerCase()),
        `references/${owner} teaches "${topic}"`,
      );
    }
  });

  test('state the pinned version and that no caller types one', () => {
    const text = textOf(POINTER_REFERENCE);
    assert.match(text, /0\.7\.17/, 'the pinned version is named');
    assert.match(text.toLowerCase(), /never (?:type|ask for|request)/, 'the version is never written by a caller');
    assert.match(text.toLowerCase(), /latest/, 'the pin states that `latest` is never asked for');
    assert.match(text.toLowerCase(), /npx/, 'the package is reached through npx');
  });

  test('describe the four steps, the structured result, and that a refusal ends the attempt', () => {
    const set = HYPERFRAMES_SET.map(textOf).join('\n').toLowerCase();
    for (const step of ['doctor', 'lint', 'validate', 'render']) {
      assert.ok(set.includes(step), `the step ${step} is described`);
    }
    const cli = textOf('compose/hyperframes/cli.md').toLowerCase();
    assert.match(cli, /step/, 'the result names the step that stopped');
    assert.match(cli, /sentence/, 'the result carries one fixed sentence');
  });

  test('state the self-contained rules, the assets-by-name rule and the workspace documents', () => {
    const composition = textOf('compose/hyperframes/composition.md');
    const cli = textOf('compose/hyperframes/cli.md');
    assert.match(composition, /self-contained/i, 'the composition is self-contained');
    assert.match(composition, /1 MiB/i, 'the size bound is stated');
    assert.match(composition, /\.\./, 'a parent segment is forbidden');
    assert.match(composition, /assets\//, 'an asset is named relative to the assets folder');
    assert.match(cli, /assets\.json/, 'assets come from the recorded manifest');
  });

  test('carry the composition contract, fact by fact', () => {
    const text = textOf('compose/hyperframes/composition.md');
    for (const [label, pattern] of COMPOSITION_FACTS) {
      assert.match(text, pattern, `composition.md carries ${label}`);
    }
  });

  test('carry the motion rules, the bans and the three-scene blueprint', () => {
    const text = textOf('compose/hyperframes/animation.md');
    for (const [label, pattern] of ANIMATION_FACTS) {
      assert.match(text, pattern, `animation.md carries ${label}`);
    }
  });

  test('exports the workspace writer the reference teaches', () => {
    assert.ok(ENGINE_EXPORTS.includes('materializeWorkspace'), 'the engine exports materializeWorkspace');
    assert.ok(ENGINE_EXPORTS.includes('HYPERFRAMES_VERSION'), 'the engine exports the pinned version');
  });
});

// --- the CLI file --------------------------------------------------------------------------

describe('the CLI file', () => {
  const text = () => readReference('compose/hyperframes/cli.md');

  test('carries the pipeline order, the flags and what our engine runs', () => {
    for (const [label, pattern] of CLI_FACTS) {
      assert.match(text(), pattern, `cli.md carries ${label}`);
    }
    for (const flag of CLI_FLAGS) {
      assert.ok(text().includes(flag), `cli.md states the flag ${flag}`);
    }
  });

  test('names the six steps in the order they run', () => {
    const source = text();
    let cursor = -1;
    for (const step of CLI_STEPS) {
      const at = source.indexOf(`\`${step}\``, cursor + 1);
      assert.ok(at > cursor, `cli.md names ${step} after the step before it`);
      cursor = at;
    }
  });

  test('states the project file the CLI writes, with its real shape', () => {
    const body = text();
    // The manifest is stated as the facts an agent needs, never as a copy of the engine's own
    // document: the four keys, their values, and the promise that no version of ours lives there.
    for (const key of ['`$schema`', '`registry`', '`paths.blocks`', '`paths.components`', '`paths.assets`']) {
      assert.ok(body.includes(key), `names the manifest key ${key}`);
    }
    assert.ok(/\|\s*`paths\.blocks`\s*\|\s*`compositions`\s*\|/.test(body), 'blocks resolve to compositions');
    assert.ok(/\|\s*`paths\.components`\s*\|\s*`compositions\/components`\s*\|/.test(body), 'components resolve to compositions/components');
    assert.ok(/\|\s*`paths\.assets`\s*\|\s*`assets`\s*\|/.test(body), 'assets resolve to assets');
    assert.ok(/no version of ours/.test(body), 'says the manifest carries no version of ours');
    assert.equal(/version of the engine/i.test(body), false, 'never claims the manifest pins the engine version');
  });
});

// --- the design file -----------------------------------------------------------------------

describe('the design file', () => {
  const text = () => readReference('compose/hyperframes/design.md');

  test('carries at least four named palettes, each with hex values', () => {
    const palettes = tableRows(text())
      .filter((cells) => cells.length >= 4)
      .map((cells) => ({ name: cells[0], hex: cells.join(' ').match(/#[0-9A-Fa-f]{6}\b/g) ?? [] }))
      .filter((row) => row.hex.length >= 3);
    assert.ok(palettes.length >= 4, `design.md names ${palettes.length} palettes with hex values: at least 4`);
    for (const palette of palettes) {
      assert.ok(palette.name.length > 2, `the palette ${palette.name} is named`);
    }
  });

  test('carries a type scale for every frame shape the profiles declare', () => {
    const rows = tableRows(text());
    for (const aspect of PROFILE_ASPECTS) {
      const profile = PROFILES[aspect];
      const shape = `${profile.width}x${profile.height}`;
      const row = rows.find((cells) => cells.some((cell) => cell.includes(shape)));
      assert.ok(row !== undefined, `design.md states a type scale for ${shape}`);
      const numbers = row.join(' ').match(/\b\d{2,3}\b(?=\s*\|)/g) ?? row.join(' ').match(/\b\d{2,3}\b/g) ?? [];
      assert.ok(numbers.length >= 2, `the ${shape} scale states sizes`);
    }
  });

  test('states the contrast floor as a hard rule, and where a caption goes', () => {
    assert.match(text(), /4\.5:1/, 'the body-text contrast ratio is stated');
    assert.match(text(), /3:1/, 'the large-type contrast ratio is stated');
    assert.match(text().toLowerCase(), /hard rule|always/, 'contrast is stated as a hard rule');
    assert.match(text().toLowerCase(), /safe area/, 'the caption safe area is stated');
    assert.match(text().toLowerCase(), /lower/, 'the caption sits in the lower area');
  });
});

// --- the ffmpeg file, against the engine ---------------------------------------------------

describe('the ffmpeg file', () => {
  const text = () => readReference('compose/ffmpeg.md');
  const square = {
    width: PROFILES['1:1'].width,
    height: PROFILES['1:1'].height,
    fps: PROFILES['1:1'].fps,
    segments: [{ id: 'shot-1', kind: 'image', file: 'image-01.png', duration: 2 }],
  };
  const assetsDir = path.join(os.tmpdir(), 'video-skill-test-assets');
  const videoArgv = () => buildArgv(square, { assetsDir, output: path.join(os.tmpdir(), 'out.mp4') });
  const mixArgv = () => buildMixArgv(
    { target_duration: 2, narration: [{ file: 'narration-01.wav', start: 0 }], music: { file: 'music-01.mp3' } },
    { assetsDir, output: path.join(os.tmpdir(), 'out.wav') },
  );

  test('states every profile value the module declares', () => {
    const rows = tableRows(text());
    for (const aspect of PROFILE_ASPECTS) {
      const profile = PROFILES[aspect];
      const shape = `${profile.width}x${profile.height}`;
      const row = rows.find((cells) => cells.some((cell) => cell.includes(shape)));
      assert.ok(row !== undefined, `ffmpeg.md states the ${shape} profile`);
      const cells = row.join(' | ');
      assert.ok(cells.includes(aspect), `the ${shape} row names its aspect ${aspect}`);
      assert.ok(cells.includes(String(profile.fps)), `the ${shape} row states the fps ${profile.fps}`);
      assert.ok(cells.includes(String(profile.crf)), `the ${shape} row states the crf ${profile.crf}`);
      if (profile.maxDurationSeconds === null) {
        assert.match(cells, /none|no cap/i, `the ${shape} row states that it carries no cap`);
      } else {
        assert.ok(
          cells.includes(String(profile.maxDurationSeconds)),
          `the ${shape} row states the cap ${profile.maxDurationSeconds}`,
        );
      }
    }
    const sizes = new Set([...text().matchAll(/\b\d{3,4}x\d{3,4}\b/g)].map((match) => match[0]));
    assert.deepEqual(
      [...sizes].sort(),
      PROFILE_ASPECTS.map((aspect) => `${PROFILES[aspect].width}x${PROFILES[aspect].height}`).sort(),
      'ffmpeg.md names the four profile sizes and invents no fifth',
    );
  });

  test('states the filter shapes the render builds', () => {
    const graph = videoArgv().join(' ');
    for (const filter of ['scale', 'pad']) {
      assert.ok(graph.includes(filter), `the render builds the ${filter} filter`);
      assert.ok(text().includes(filter), `ffmpeg.md names the ${filter} filter`);
    }
    for (const filter of ['xfade', 'concat', 'ass']) {
      assert.ok(text().includes(filter), `ffmpeg.md names the ${filter} filter of a junction or a burn-in`);
    }
    assert.ok(graph.includes('bitexact'), 'the render carries bitexact flags');
    assert.ok(text().includes('bitexact'), 'ffmpeg.md states the bitexact flags');
    assert.ok(graph.includes('-threads'), 'the render pins its thread count');
    assert.match(text(), /one encoder thread|one thread/i, 'ffmpeg.md states the pinned thread count');
  });

  test('states the audio path the mixer builds', () => {
    const graph = mixArgv().join(' ');
    const loudness = /loudnorm=I=(-?[\d.]+):TP=(-?[\d.]+)/.exec(graph);
    assert.ok(loudness !== null, 'the mixer sets a loudness target and a true-peak ceiling');
    assert.ok(text().includes(loudness[1]), `ffmpeg.md states the loudness target ${loudness[1]}`);
    assert.ok(text().includes(loudness[2]), `ffmpeg.md states the true-peak ceiling ${loudness[2]}`);
    const duck = /sidechaincompress=[^;]*attack=([\d.]+):release=([\d.]+)/.exec(graph);
    assert.ok(duck !== null, 'the mixer ducks the music keyed by the narration');
    assert.ok(text().includes(duck[1]), `ffmpeg.md states the duck attack ${duck[1]} ms`);
    assert.ok(text().includes(duck[2]), `ffmpeg.md states the duck release ${duck[2]} ms`);
    assert.match(graph, /amix=/, 'the narration is summed');
    assert.match(text(), /48 kHz/, 'ffmpeg.md states the mix rate');
  });

  test('states the mux bitrate the engine pins', async () => {
    let argv;
    await muxAudio({
      video: path.join(os.tmpdir(), 'v.mp4'),
      audio: path.join(os.tmpdir(), 'a.wav'),
      output: path.join(os.tmpdir(), 'out.mp4'),
      probe: () => 2,
      run: async (bin, given) => {
        argv = given;
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    const at = argv.indexOf('-b:a');
    assert.ok(at >= 0, 'the mux pins the audio bitrate');
    const bitrate = /^(\d+)/.exec(argv[at + 1]);
    assert.ok(bitrate !== null, 'the bitrate is a number with a unit');
    assert.ok(text().includes(bitrate[1]), `ffmpeg.md states the mux bitrate ${bitrate[1]}`);
    assert.ok(argv.includes('copy'), 'the picture is copied, not re-encoded');
    assert.match(text(), /copied, never re-encoded|copied/i, 'ffmpeg.md states that the picture is copied');
  });

  test('states the three failure modes an agent has to recognise', () => {
    assert.match(text(), /failure modes/i, 'the section is named');
    assert.match(text(), /1920x1080,\s+1080x1920,\s+1080x1080,\s+2560x1080/, 'the size refusal quotes the shapes');
    assert.match(text(), /in-point[^.]*past|cannot fit|runs past its file/i, 'a segment past its file is described');
    assert.match(text(), /tenth of a second/, 'the duration mismatch is described');
  });
});

// --- the generated clip, fact by fact ------------------------------------------------------

// S13: the local model is new to this skill, and an agent that picks it has no other place to learn
// how to ask it for a clip. Each fact below is asserted against the file that owns it, and the
// parameters are asserted against the SAME schema names the tools declare, so the reference cannot
// promise an argument the operation does not take.
describe('the generated clip reference', () => {
  const text = () => readReference('generate.md');

  test('states when the pixels are generated and when they are not', () => {
    const body = text();
    const assets = createVideoAssetsTool({}).parameters.properties;
    assert.ok(assets.operation.enum.includes('video_generate'), 'the operation really exists');
    assert.match(body, /`pexels`/, 'the stock side of the rule is named');
    assert.match(body, /`pixabay`/, 'the second stock option is named');
    assert.match(body, /`wan/, 'the generating entries are named');
    assert.match(body, /never both|all stock or all generated/i, 'one production is one side');
    assert.match(body, /refuse/i, 'the direction that does not apply is refused');
    assert.match(body, /`file_import`/, 'the import works under either option');
  });

  test('teaches the five prompt slots and what the model cannot do', () => {
    const body = text().toLowerCase();
    for (const slot of ['subject motion', 'spatial relation', 'camera', 'scene']) {
      assert.ok(body.includes(slot), `generate.md names the ${slot} slot`);
    }
    // The length and the vocabulary are one topic, and it moved to its own file: this one is the
    // tool contract, so it points there instead of restating a figure it cannot keep in step.
    assert.doesNotMatch(text(), /forty words/, 'the short length that was never measured is gone');
    assert.match(text(), /`clip-craft\.md`/, 'generate.md points at the file that teaches the prompt');
    assert.match(body, /readable text/, 'readable text is named as impossible');
    assert.match(body, /faces talking/, 'several faces talking is named as impossible');
    assert.match(body, /likeness/, 'a real person\'s likeness is named as impossible');
    assert.match(body, /exact timing/, 'exact timing is named as impossible');
  });

  test('states the parameters the operation takes, and that the model is not one', () => {
    const body = text();
    const properties = createVideoAssetsTool({}).parameters.properties;
    for (const name of ['prompt', 'seed', 'seconds', 'size', 'from_asset', 'confirm']) {
      assert.ok(Object.hasOwn(properties, name), `the schema declares ${name}`);
      assert.ok(body.includes(`\`${name}\``), `generate.md names the parameter ${name}`);
    }
    assert.ok(!Object.hasOwn(properties, 'model'), 'the schema takes no model parameter');
    assert.match(body, /no model/i, 'the reference says no model is passed');
    assert.match(body, /confirmation_required/, 'the first call\'s code is stated');
    assert.match(body, /`\{ confirm: true \}`/, 'the second call is shown');
    assert.match(body, /1\.3B/, 'the text-only entry is named');
    assert.match(body, /text-only/i, 'its limitation is stated');
  });

  test('states what a generated clip records, and that it carries no licence or author', () => {
    const body = text();
    for (const fact of [/model/, /binding version/i, /backend/, /seed/, /frames/, /size/, /duration/, /digest/]) {
      assert.match(body, fact, `generate.md names what the record carries (${fact})`);
    }
    assert.match(body, /no licence and no author|no licence/i, 'the record claims no licence');
  });

  test('declares the determinism the tools carry, and what each operation promises on a rerun', () => {
    const body = text();
    assert.equal(generate.DETERMINISM, 'seeded', 'the generation module declares a seeded run, never a deterministic one');
    assert.ok(
      body.includes(`determinism: ${generate.DETERMINISM}`),
      'generate.md names the determinism line the answer, the record and the confirmation carry',
    );
    assert.match(body, /not promised\s+identical|not promised identical/i, 'the bytes are not promised identical');
    assert.match(body, /driver/i, 'the reason is named');
    assert.match(body, /pass it back/i, 'the seed is passed back to reproduce');
    assert.match(body, /change only the seed/i, 'only the seed changes the take');
    // One row per operation, each with the promise the code really makes: the fetched and imported
    // bytes are the same by digest, the search order is fixed, the synthesized bed is byte-identical
    // for the same inputs, the narration is not seeded, and a render is guaranteed on ffmpeg alone.
    const rows = tableRows(body).filter((cells) => cells.length === 2);
    // The operation is the FIRST cell of its row: `narrate` is spoken of elsewhere in this file, and
    // the determinism table is the one place that promises something about a rerun.
    const rowOf = (name) => {
      const row = rows.find((cells) => cells[0].includes(`\`${name}\``));
      return row === undefined ? undefined : row.join(' | ');
    };
    for (const [operations, promise] of [
      [['file_import', 'stock_fetch', 'music_fetch'], /content digest/i],
      [['stock_search'], /fixed order/i],
      [['music_synthesize'], /byte-identical/i],
      [['narrate'], /not seeded/i],
      [['video_generate'], /seeded/],
      [['video_compose'], /guaranteed[^|]*HyperFrames/i],
    ] as any) {
      const row = rowOf(operations[0]);
      assert.ok(row !== undefined, `generate.md states the promise of ${operations[0]}`);
      for (const name of operations) {
        assert.ok(row.includes(`\`${name}\``), `the ${operations[0]} row covers ${name}`);
      }
      assert.match(row, promise, `the row of ${operations[0]} carries its promise`);
    }
    const composeRow = rowOf('video_compose');
    assert.match(composeRow, /ffmpeg/i, 'the guaranteed engine is named');
  });

  test('states that a failed generation stops, and that nothing is quietly swapped in', () => {
    const body = text();
    assert.match(body, /fail/i, 'a failure is named');
    assert.match(body, /stop/i, 'it stops the step');
    assert.match(body, /never (?:swap|substitute|replace)|do not swap/i, 'a silent swap is refused');
    for (const alternative of [/stock/, /a still/i, /another option/i]) {
      assert.match(body, alternative, 'the report names what is never swapped in instead');
    }
  });

  test('states that the person\'s own files mix with generated clips, and that stock does not', () => {
    const body = text();
    assert.match(body, /`file_import`/, 'the import is named as the way own pixels enter');
    assert.match(body, /own (?:footage|photos?|files)|footage and .*photos?/i, 'own footage and photos are named');
    assert.match(body, /mix/i, 'they mix with generated clips');
    assert.match(body, /stock/i, 'the stock direction is stated beside it');
  });

  test('states the own-photo route for a product, which is never invented', () => {
    const body = text();
    assert.match(body, /product/i, 'a product still is the example');
    assert.match(body, /`file_import`[^.]*`from_asset`|`from_asset`[^.]*`file_import`/s, 'the two steps are named in order');
  });

  test('quotes the per-shot length the module itself allows, and no figure it does not', () => {
    const source = fs.readFileSync(path.join(ROOT, 'lib', 'video-generation', 'generate.ts'), 'utf8');
    const caps = new Map(
      [...source.matchAll(/'([a-z0-9.-]+)': Object\.freeze\(\{ presets: [^}]*maxFrames: (\d+) \}\)/g)]
        .map((match) => [match[1], Number(match[2])]),
    );
    const body = text();
    assert.ok(body.includes(`${generate.MIN_FRAMES} frames`), 'the shortest clip the model accepts is stated');
    for (const entry of POOL) {
      const cap = caps.get(entry.id);
      assert.ok(Number.isSafeInteger(cap), `the frame cap of ${entry.id} is read from the module`);
      assert.equal(
        generate.framesFor(cap / entry.fps, entry.fps),
        cap,
        `a cap-long clip is a frame count the model accepts (${entry.id})`,
      );
      // The longest clip one generation reaches at that entry's own rate, to the hundredth.
      const seconds = (cap / entry.fps).toFixed(2);
      assert.ok(
        body.includes(String(cap)) && body.includes(seconds),
        `generate.md states ${cap} frames, about ${seconds} s, for the rate of ${entry.id}`,
      );
    }
  });

  test('states the honest limits: local, slow, an unconfirmed frame rate and one clip', () => {
    const body = text();
    assert.match(body, /locally/i, 'the model runs on the machine');
    assert.match(body, /slow/i, 'it is stated as slow');
    assert.match(body, /frame rate/i, 'the frame rate is named');
    assert.match(body, /not confirmed by the (?:API|model)|no frame rate/i, 'the API does not confirm it');
    assert.match(body, /longer than one generation/i, 'a chained clip is out of this slice');
  });
});

// --- the clip craft: how a prompt is written and reviewed before it is spent on -------------

// L15: a prompt is the one thing this skill asks a model for, and its length, its vocabulary and the
// pass over it before the call are what decide whether the clip is worth the minutes it costs. The
// facts live here and nowhere else: `generate.md` is the tool contract and points at this file.
describe('the clip craft reference', () => {
  const text = () => readReference('clip-craft.md');
  const flat = () => text().replace(/\s+/g, ' ');
  const lineWith = (...words) => text()
    .split('\n')
    .find((line) => words.every((word) => line.toLowerCase().includes(word)));

  test('states the length to aim for, and that no measured clip has confirmed it', () => {
    assert.match(text(), /80 to 150 words/, 'the length is a range, not one number');
    assert.match(flat(), /unconfirmed|not (?:yet )?measured|no measured clip/i, 'the figure is declared unconfirmed');
  });

  test('states the shape: tags first, then sentences, then one background movement', () => {
    assert.match(flat(), /four cinematic tags/i, 'the tags come first and are bounded');
    assert.match(flat(), /two to five (?:plain )?sentences/i, 'the sentences are bounded');
    assert.match(flat(), /background movement/i, 'one background movement keeps the clip alive');
    assert.match(flat(), /one continuous shot|one shot, no cut/i, 'one clip is one shot');
    assert.match(flat(), /no sound/i, 'a sound word is refused');
    assert.match(flat(), /time order|prominen/i, 'the order the events are written in is stated');
  });

  test('disambiguates each confusable camera term on one row of its own', () => {
    for (const [pair, label] of [
      [['dolly', 'zoom'], 'a body move against a lens change'],
      [['pan', 'truck'], 'a pivot against a sideways slide'],
      [["bird's-eye", 'aerial'], 'top-down against altitude'],
      [['static', 'zero'], 'static stated as nothing moving at all'],
    ]) {
      assert.ok(lineWith(...pair) !== undefined, `clip-craft.md states ${label} in one line`);
    }
  });

  test('replaces a mood word with the thing in frame that causes it', () => {
    for (const mood of ['epic', 'moody', 'cinematic']) {
      assert.ok(text().toLowerCase().includes(mood), `the mood word ${mood} is named as one to replace`);
    }
    assert.match(flat(), /visible cause|nothing in the picture|does not constrain/i, 'the replacement is stated');
  });

  test('anchors an identity across clips, and repeats the style verbatim', () => {
    assert.match(flat(), /three to six/i, 'the number of attributes is bounded');
    assert.match(flat(), /verbatim/i, 'the attributes are restated word for word');
    assert.match(flat(), /pronoun/i, 'a pronoun is stated as not enough');
    assert.match(flat(), /style/i, 'the style words are repeated too');
  });

  test('reviews the draft before the first call, and stops at three takes', () => {
    assert.match(flat(), /self-review|review the draft|critique/i, 'a pass over the draft is required');
    assert.match(flat(), /before (?:the (?:first )?call|anything is spent|it costs)/i, 'it happens before anything is spent');
    assert.match(flat(), /tool call|costs nothing/i, 'the pass costs no tool call');
    assert.match(flat(), /three takes/i, 'the take budget is bounded');
    assert.match(flat(), /seed/i, 'the seed is the only thing a take changes');
    assert.match(flat(), /ask the person|ask them/i, 'the third take ends at a question, not a fourth try');
  });
});

// --- the generated clip in the review ------------------------------------------------------

// A generated clip has no licence, no provider and no licenseable provenance to double-check, so the
// numbers a review reads off a stock file are not enough. What the eye has to look for at the sample
// gate is the part no tool in this package measures.
describe('the generated clip in the review', () => {
  const text = () => readReference('qc-review.md');
  const flat = () => text().replace(/\s+/g, ' ');

  test('states the generated clip check: what is measured, and what only the eye sees', () => {
    assert.match(flat(), /generated clip/i, 'the check is named');
    assert.match(flat(), /duration/i, 'the duration is measured');
    assert.match(flat(), /asked/i, 'the duration is compared with the one asked for');
    assert.match(flat(), /frame rate/i, 'the rate against the plan is checked');
    assert.match(flat(), /sample gate|sample/i, 'the check is tied to the sample gate');
  });

  test('names what the person looks for at the sample gate', () => {
    for (const defect of ['deformation', 'flicker', 'second subject', 'text', 'camera move', 'frozen']) {
      assert.ok(text().toLowerCase().includes(defect), `the review names ${defect} as something to look for`);
    }
  });

  test('requires a clip name and a time per finding, and a fix on a critical one', () => {
    assert.match(flat(), /names the clip/i, 'a finding names its clip');
    assert.match(flat(), /and (?:a|the) time/i, 'and the time it happens at');
    assert.match(flat(), /critical/i, 'a critical finding is a class of its own');
    assert.match(flat(), /fix/i, 'it carries its fix');
    assert.match(flat(), /three takes/i, 'the take budget is the same one the prompt file states');
  });

  test('says plainly that no frame-quality measure exists in this package', () => {
    assert.match(flat(), /no automated frame-quality measure/i, 'the missing capability is stated as one');
    assert.match(flat(), /blur|exposure|contrast/i, 'the measures it would run are named');
  });
});

// --- the frame rate a generated clip meets at the render -------------------------------------

// A model generates at its own rate and a timeline carries another; the render reconciles the two.
// Both files have to state what the code does, and neither may state a length the code does not.
describe('the rate a clip meets at the render', () => {
  test('compose.md states what happens to a clip whose rate is not the timeline\'s', () => {
    const body = readReference('compose.md').replace(/\s+/g, ' ');
    assert.match(body, /`fps`/, 'the filter that reconciles the two is named');
    assert.match(body, /duplicat\w*|drop\w*|resampl/i, 'what happens to the frames is stated');
    assert.match(body, /not kept|does not keep|wins/i, 'the clip\'s own rate is stated as not kept');
    assert.match(body, /16|24/, 'the rates a model generates at are named');
  });

  test('plan.md caps a generated shot at one generation and points at the length', () => {
    const body = readReference('plan.md').replace(/\s+/g, ' ');
    assert.match(body, /one generation/i, 'the cap is one generation');
    assert.match(body, /`generate\.md`/, 'the reach is pointed at, not restated');
  });
});

// --- the script's own laws ----------------------------------------------------------------

// L18: the skill related no words to seconds, so a cut was sized on a guessed rate; it had no honesty
// rule for a fact, no opening or closing rule, and its spelling rule stopped at numbers. Each law is
// asserted against the file that owns it, and the length law is held to what `narrate` really answers:
// a measured duration per section, so the rate is read off the sample instead of assumed.
describe("the script's own laws", () => {
  const text = () => readReference(VOICE_COMMON);
  const flat = () => text().replace(/\s+/g, ' ');

  test("takes the rate from the sample's measured duration, and cuts words instead of speeding up", () => {
    assert.match(flat(), /`sample: true`[^.]*`duration`/, 'the sample answer carries the measured duration');
    assert.match(flat(), /duration over the words/i, 'the rate is that duration over the words it read');
    assert.match(flat(), /cut words|cutting words/i, 'words are cut rather than the voice sped up');
    assert.match(flat(), /150 words a minute/, 'the typical rate is stated as a starting point');
    assert.match(flat(), /not measured for any provider|unmeasured/i, 'and declared unmeasured here');
  });

  test('forbids inventing a fact, and says in the report what was not verified', () => {
    const lines = text().split('\n');
    const at = lines.findIndex((line) => /never invent/i.test(line));
    assert.ok(at >= 0, 'the honesty law is stated in its own line');
    // The law is the session's own means of checking, never a named tool, host or service: the
    // session already has web tools, and the skill neither installs one nor points at one.
    const law = lines.slice(at, at + 4).join(' ');
    assert.match(law, /web tools/i, 'what can be checked is checked with the web tools the session has');
    assert.doesNotMatch(law, /https?:\/\/|`[a-z-]*_?search[a-z-]*`/i, 'and it names no tool or URL');
    for (const kind of ['statistic', 'date', 'name', 'quote']) {
      assert.ok(text().toLowerCase().includes(kind), `the law names ${kind}`);
    }
    assert.match(flat(), /claim/i, "otherwise it is written as the person's claim");
    assert.match(flat(), /what (?:was|you could) not verify/i, 'the report says what was not verified');
  });

  test('states the opening and the closing', () => {
    assert.match(flat(), /first sentence/i, 'the opening is the first sentence');
    assert.match(flat(), /no greeting/i, 'a greeting is refused');
    assert.match(flat(), /in this video/i, 'and so is "in this video"');
    assert.match(flat(), /twenty words/i, 'the opening is bounded');
    assert.match(flat(), /therefore/i, 'beats join with therefore');
    assert.match(flat(), /and then/i, 'and never with "and then"');
    const closing = flat().match(/last five seconds[^.]*\./i);
    assert.ok(closing !== null, 'the closing is the last five seconds');
    assert.match(closing[0], /no new information/i, 'no new information lands there');
  });

  test('extends the spelling rule to jargon, acronyms and names', () => {
    const line = text().split('\n').find((entry) => /four hundred/.test(entry));
    assert.ok(line !== undefined, 'the number-spelling rule is stated');
    assert.match(flat(), /jargon, acronyms and names/i, 'the rule covers jargon, acronyms and names');
    assert.match(flat(), /as they should sound/i, 'and says to write them as they sound');
  });
});

// --- the plan's shot run and its one question -----------------------------------------------

// L18: nothing bounded a run of the same kind of shot, and a plan could stay general enough to fit
// any product. The slideshow reason is said ONCE, in the plan; the workflow that used to explain it
// points there instead of restating it.
describe("the plan's shot run", () => {
  const text = () => readReference('plan.md');
  const flat = () => text().replace(/\s+/g, ' ');

  test('caps a run of one kind of shot at three, and gives the slideshow reason once', () => {
    assert.match(flat(), /three shots of one kind/i, 'the run is bounded');
    assert.match(flat(), /a clip, a still, a caption card/, 'the kinds are named');
    assert.match(flat(), /slideshow/i, 'the reason is stated');
    assert.doesNotMatch(readReference('workflows/silent-broll.md'), /slideshow/i, 'and stated only here');
    assert.match(readReference('workflows/silent-broll.md'), /`plan\.md`/, 'the workflow points at the rule');
  });

  test('asks whether the plan could be about any other product', () => {
    assert.match(flat(), /any other product/i, 'the question names the risk');
    assert.match(flat(), /specific/i, 'and the answer it demands');
  });
});

// --- the two gaps the review declares, and the duration tolerance ---------------------------

// L18: the review declared the missing frame-quality measure but not that the render's audio is
// never transcribed or compared with the script, and it gave no tolerance between a measured duration
// and the plan's target.
describe('the review declarations', () => {
  const text = () => readReference('qc-review.md');
  const flat = () => text().replace(/\s+/g, ' ');

  test("declares that the render's audio is never transcribed, so the ear check is the whole check", () => {
    assert.match(flat(), /transcrib\w*/i, 'transcription is named as absent');
    assert.match(flat(), /ear check/i, 'the ear is what checks it');
    assert.match(flat(), /whole check/i, 'and it is the whole check');
    assert.match(flat(), /the same kind of gap/i, 'declared the way the frame-quality gap is');
  });

  test('treats a render more than five percent from the target as a phase to fix', () => {
    assert.match(flat(), /five percent/i, 'the tolerance is five percent');
    assert.match(flat(), /`?plan\.target_duration`?/, 'the target it measures against is named');
    assert.match(flat(), /phase/i, 'the cause is a phase, not a rounding');
  });
});

// --- the captions the base engine burns in --------------------------------------------------

// L18: only the other engine's own `validate` measures caption contrast against the footage, so a
// document that states the burn-in has to say that this check does not run there.
describe('the captions the base engine burns in', () => {
  test('state that no contrast check runs there, and that the eye is the check', () => {
    const flat = readReference('compose.md').replace(/\s+/g, ' ');
    const sentence = flat.match(/[^.]*no contrast check[^.]*\./i);
    assert.ok(sentence !== null, 'compose.md declares the missing contrast check');
    assert.match(sentence[0], /`ffmpeg`/, 'it is the base engine whose captions get none');
    assert.match(sentence[0], /by eye/i, 'the caption is read against the footage by eye');
    assert.match(sentence[0], /validate/, "the other engine's own check is named");
  });
});

// --- the References section ----------------------------------------------------------------

describe('the References section', () => {
  test('points at local files that ship, and every one of them is non-empty', () => {
    const { body } = splitDocument(readSkill());
    const references = sectionText(body, 'References');
    const quoted = [...references.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]);

    assert.ok(quoted.includes('NOTICE.md'), 'the references list NOTICE.md');
    const templates = quoted.filter((value) => value.startsWith('assets/'));
    assert.ok(templates.length >= 4, 'the four templates are listed');
    for (const file of fs.readdirSync(ASSETS_DIR)) {
      assert.ok(templates.includes(`assets/${file}`), `every template is listed under References: assets/${file}`);
      assert.ok(fs.statSync(path.join(ASSETS_DIR, file)).size > 0, `assets/${file} is not empty`);
    }

    // Every file-shaped value in the section resolves, either from the skill directory or from
    // `references/`, and none of them is empty.
    const files = quoted.filter((value) => /\.(?:md|json)$/.test(value));
    assert.ok(files.length >= PHASE_REFERENCES.length + WORKFLOW_FILES.length + 4, 'the section names every shipped file');
    for (const value of files) {
      const candidates = [path.join(SKILL_DIR, value), path.join(REFERENCES_DIR, value)];
      const file = candidates.find((candidate) => fs.existsSync(candidate));
      assert.ok(file !== undefined, `the referenced file exists: ${value}`);
      assert.ok(fs.statSync(file).size > 0, `the referenced file is not empty: ${value}`);
    }
  });

  test('states no remote URL, because every reference is a local file', () => {
    const shipped = [SKILL_FILE, ...allReferenceFiles().map(referenceFile), ...workflowFiles().map(workflowFile)];
    for (const file of shipped) {
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(!/https?:\/\//.test(text), `${relative(file)} states no URL`);
    }
  });
});

// --- the preflight hard stop of S13 --------------------------------------------------------

describe('the preflight hard stop', () => {
  test('makes preflight the first execution step', () => {
    const { body } = splitDocument(readSkill());
    const steps = sectionText(body, 'Execution Steps');
    const first = /^\s*1\.\s+(.+)$/m.exec(steps);
    assert.ok(first !== null, 'the execution steps are numbered and start at 1');
    assert.match(first[1], /video_assets/, 'the first step calls video_assets');
    assert.match(first[1], /preflight/, 'the first step runs preflight');
  });

  test('makes the Hard Rules stop and report the remedies verbatim', () => {
    const { body } = splitDocument(readSkill());
    const rules = sectionText(body, 'Hard Rules');
    assert.match(rules, /preflight/, 'the hard rules name the preflight call');
    assert.match(rules, /ok: false/, 'the hard rules name the report that stops the work');
    assert.match(rules, /\bstop\b/i, 'the hard rules say to stop');
    assert.match(rules, /verbatim/, 'the hard rules say to report the remedy verbatim');
    assert.match(rules, /\/video-generation/, 'the hard rules name the command that fixes a section');
    assert.match(rules, /remedy/i, 'the hard rules name the remedy they report');
  });

  test('makes the video option decide between stock and a generated clip, and the model choose nothing', () => {
    const { body } = splitDocument(readSkill());
    const rules = sectionText(body, 'Hard Rules');
    assert.match(rules, /provider/, 'the hard rules speak of providers');
    assert.match(rules, /engine/, 'the hard rules speak of engines');
    assert.match(rules, /configured option/i, 'the hard rules keep the work on the configured options');
    assert.match(rules, /never/i, 'the hard rules forbid a workaround');
    // The retired rule said a generated alternative is never offered. What the tools enforce is the
    // other way round: the `video` section's one option decides, stock on one side and generation on
    // the other, and a production is never both.
    assert.match(rules, /`pexels`/, 'the stock options are named');
    assert.match(rules, /`pixabay`/, 'the second stock option is named');
    assert.match(rules, /`wan\*`/, 'the entries that generate are named');
    assert.match(rules, /never both/i, 'one production is one side of the rule');
    assert.match(rules, /chosen by the model/i, 'nothing is chosen by the model');
    assert.doesNotMatch(rules, /generated alternative/i, 'the retired ban on a generated clip is gone');
  });
});

// --- the real schemas ----------------------------------------------------------------------

describe('the skill against the real tool schemas', () => {
  const tools = [createVideoAssetsTool({}), createVideoComposeTool({})];
  const markdown = () => skillFiles()
    .filter((file) => file.endsWith('.md') && file !== NOTICE_FILE)
    .map((file) => ({ file, text: fs.readFileSync(file, 'utf8') }));

  test('the schemas still declare no provider, engine or option parameter', () => {
    for (const tool of tools) {
      const properties = Object.keys(tool.parameters.properties);
      for (const forbidden of ['provider', 'engine', 'option', 'model']) {
        assert.ok(!properties.includes(forbidden), `${tool.name} declares no ${forbidden} parameter`);
      }
    }
  });

  test('names only operations the schemas declare, and names each of them', () => {
    const text = markdown().map((entry) => entry.text).join('\n');
    const calls = [...text.matchAll(/operation\s*:\s*'([^']+)'/g)].map((match) => match[1]);
    assert.ok(calls.length >= 1, 'the skill shows the operations it calls');
    for (const operation of calls) {
      assert.ok(OPERATION_NAMES.has(operation), `"${operation}" is an operation the tools declare`);
    }
    for (const operation of REQUIRED_OPERATIONS) {
      assert.ok(
        new RegExp(`\`${operation}\`|'${operation}'`).test(text),
        `the skill names the operation ${operation}`,
      );
    }
  });

  test('quotes no parameter name the schemas do not declare', () => {
    for (const { file, text } of markdown()) {
      for (const match of text.matchAll(/`([A-Za-z][A-Za-z0-9_.]*)`/g)) {
        const token = match[1];
        if (token.includes('.') || token.includes('/')) continue;
        // Only identifier-shaped names are parameter candidates; a lower-case prose word is not one.
        if (!/^[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*$/.test(token)) continue;
        const identifierish = token.includes('_') || /[A-Z]/.test(token.slice(1));
        if (!identifierish) continue;
        assert.ok(KNOWN_NAMES.has(token), `${relative(file)} quotes \`${token}\`, which no schema or document declares`);
      }
      for (const match of text.matchAll(/`\{([^`]*)`/g)) {
        for (const key of [...match[1].matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*:/g)].map((entry) => entry[1])) {
          assert.ok(KNOWN_NAMES.has(key), `${relative(file)} quotes the key \`${key}\` in an example`);
        }
      }
    }
  });

  test('shows no example call with a provider, engine or option parameter', () => {
    for (const { file, text } of markdown()) {
      for (const match of text.matchAll(/`\{([^`]*)`/g)) {
        const keys = match[1];
        if (!/operation/.test(keys)) continue;
        for (const forbidden of ['provider', 'engine', 'option']) {
          assert.ok(
            !new RegExp(`(^|[^A-Za-z0-9_])${forbidden}\\s*:`).test(keys),
            `${relative(file)} shows no example with a \`${forbidden}\` parameter`,
          );
        }
      }
      assert.ok(!/`(?:provider|engine)\s*:/.test(text), `${relative(file)} quotes no provider or engine parameter`);
    }
  });
});

// --- the templates -------------------------------------------------------------------------

describe('the assets templates', () => {
  test('the plan, the script, the scene plan and the publish artifact validate', () => {
    for (const name of ['plan', 'script', 'scene_plan', 'publish']) {
      const file = path.join(ASSETS_DIR, `${name}.json`);
      const document = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.doesNotThrow(() => validateArtifact(name, document), `assets/${name}.json validates as the ${name} artifact`);
    }
  });

  test('the publish template validates, and names the targets the module enforces', () => {
    const document = JSON.parse(fs.readFileSync(path.join(ASSETS_DIR, 'publish.json'), 'utf8'));
    assert.doesNotThrow(() => validateArtifact('publish', document), 'assets/publish.json validates as the publish artifact');
    assert.ok(document.targets.length > 0, 'the example names a target');
    for (const id of document.targets) {
      assert.ok(PUBLISH.TARGET_IDS.includes(id), `the example names a target the module accepts (${id})`);
      const target = PUBLISH.TARGETS[id];
      assert.ok(document.title.length <= target.titleLimit, `the example title fits ${id}`);
      if (target.chaptersRequired) {
        assert.ok(Array.isArray(document.chapters) && document.chapters.length > 0, `the example grants the chapters ${id} requires`);
      }
    }
  });

  test('the timeline template validates and is the documented square example', () => {
    const timeline = JSON.parse(fs.readFileSync(path.join(ASSETS_DIR, 'timeline.json'), 'utf8'));
    assert.doesNotThrow(() => validateTimeline(timeline), 'assets/timeline.json validates as a timeline');
    assert.equal(timeline.width, 1080);
    assert.equal(timeline.height, 1080);
    assert.equal(timeline.segments.length, 2, 'the example holds two segments');
    assert.ok(PROFILE_ASPECTS.includes('1:1'), 'the square profile is one the compose bundle declares');
    assert.equal(timeline.width, PROFILES['1:1'].width);
    assert.equal(timeline.height, PROFILES['1:1'].height);
    assert.equal(profileForSize(timeline.width, timeline.height).aspect, '1:1');
    assert.equal(timeline.fps, PROFILES['1:1'].fps);
    assert.equal(timeline.segments[1].transition_in.type, 'crossfade', 'the example shows the junction it explains');
    assert.equal(timeline.audio.narration.length, 1, 'the example holds one narration clip');
    assert.equal(typeof timeline.audio.narration[0].asset, 'string');
    assert.equal(typeof timeline.audio.narration[0].start, 'number');
    for (const segment of timeline.segments) {
      if (segment.motion === undefined || segment.motion.strength === undefined) continue;
      assert.ok(
        segment.motion.strength > 1 && segment.motion.strength <= 2,
        `the example motion strength stays above 1 and at most 2 (default ${DEFAULT_MOTION_STRENGTH})`,
      );
    }
  });
});

// --- no foreign skill ----------------------------------------------------------------------

// This skill ships only our own references: we install nobody else's skills, so no file may point
// at one, cite one, or name one. A leaked pointer looks like a foreign slug or one of the citation
// phrasings below, and each is scanned for on every shipped file. The product names of the engines
// and services our own tools drive are asserted present separately, so a clean pass cannot be
// reached by deleting the references instead of cleaning them.
const FOREIGN_SKILL_SLUGS = Object.freeze([
  'hyperframes-core',
  'hyperframes-cli',
  'hyperframes-animation',
  'hyperframes-creative',
  'hyperframes-media',
  'hyperframes-registry',
  'video-toolkit',
  'visual-style',
  'media-use',
  'gsap-core',
  'gsap-timeline',
  'gsap-plugins',
  'azure-text-to-speech',
  'remotion',
  'acestep',
  'lyria',
]);

const FOREIGN_SKILL_PATTERNS = Object.freeze([
  /\bthree(?:js|\.js)\b/i, // threejs and three.js
  /\bthe\s+[A-Za-z0-9_.-]+\s+skill\s+(?:says|teaches|explains|documents|recommends|wants)/i,
  /\bsee\s+the\s+[A-Za-z0-9_.-]+\s+skill/i,
]);

// Every foreign-skill finding of one text: a slug it carries, or a sentence that cites another
// skill. `[]` is the only clean answer.
function foreignSkillFindings(text) {
  const found = [];
  const lower = text.toLowerCase();
  for (const slug of FOREIGN_SKILL_SLUGS) {
    if (lower.includes(slug)) found.push({ kind: 'slug', found: slug });
  }
  for (const pattern of FOREIGN_SKILL_PATTERNS) {
    const match = pattern.exec(text);
    if (match !== null) found.push({ kind: 'citation', found: match[0] });
  }
  return found;
}

describe('no foreign skill', () => {
  test('no shipped file names a foreign skill or cites one', () => {
    for (const file of skillFiles().filter((entry) => entry !== NOTICE_FILE)) {
      const found = foreignSkillFindings(fs.readFileSync(file, 'utf8'));
      assert.deepEqual(found, [], `${relative(file)} names no foreign skill (found ${JSON.stringify(found)})`);
    }
  });

  test('the scan itself catches a planted slug and a planted citation', () => {
    const planted = [
      ...FOREIGN_SKILL_SLUGS.map((slug) => `Load \`${slug}\` before writing the composition.`),
      'The gsap-timeline skill says to register one timeline.',
      'See the media-use skill for the palettes.',
      'The visual-style skill recommends this palette.',
      'Open three.js for the layered scene.',
    ];
    for (const line of planted) {
      assert.ok(foreignSkillFindings(line).length > 0, `the scan catches ${JSON.stringify(line)}`);
    }
    assert.deepEqual(
      foreignSkillFindings('Load `composition.md`, then register one window key.'),
      [],
      'an ordinary reference sentence is not a finding',
    );
  });

  test('the product names our own tools drive are still named', () => {
    for (const [name, product] of ALLOWED_PRODUCT_NAMES) {
      const text = readReference(name).toLowerCase();
      assert.ok(text.includes(product.toLowerCase()), `${name} still names ${product}`);
    }
  });
});

// --- the voice a script is narrated with ---------------------------------------------------

// The provider is the configured option's business; the VOICE is the agent's, passed to `narrate`.
// The common file has to teach that difference, and each provider file has to name the voices a
// person can actually get for THAT provider: the ones our local catalog pins, the shape an Azure
// name takes, the opaque id the person's own library holds, the name Google accepts. The pinned ids
// are read from the catalog itself, never restated here.
describe('the voice a script is narrated with', () => {
  const text = () => fs.readFileSync(phaseFile(VOICE_COMMON), 'utf8');
  const provider = (option) => readReference(VOICE_FILES[option]);

  test('names every voice our local catalog pins, in the local file', () => {
    const pinned = CATALOG.voices.map((voice) => voice.id);
    assert.equal(pinned.length, 3, 'the local catalog pins three voices');
    for (const id of pinned) {
      assert.ok(provider('piper').includes(id), `references/${VOICE_FILES.piper} names the installed voice ${id}`);
    }
  });

  test('states that the voice is a narrate parameter, not a section option', () => {
    assert.ok(TOOL_PARAMETERS.includes('voice'), 'the assets tool really takes a voice parameter');
    assert.match(text(), /`voice` is a parameter of `narrate`/, 'the voice is passed to narrate');
    assert.match(text(), /not a section option/, 'and it is not an option of the tts section');
    assert.match(text(), /which\s+provider/, 'the provider comes from the configured option');
  });

  test('states the Azure voice shape and where its credential lives', () => {
    const body = provider('azure');
    assert.match(body, /xx-XX-NameNeural/, 'the Azure name shape is stated');
    assert.match(body, /es-ES-ElviraNeural/, 'the Azure example is stated');
    assert.match(body, /<region>:<key>/, 'the credential is one region and key');
    assert.match(body, /`?\/login`?/, 'the credential lives in the login');
    assert.match(body, /region[^.]*not part of the voice/i, 'the region is not part of the voice');
  });

  test('states that the ElevenLabs id comes from the person\'s own library', () => {
    const body = provider('elevenlabs');
    assert.match(body, /opaque id/i, 'the id is opaque');
    assert.match(body, /person's own library/i, 'the id comes from the person');
    assert.match(body, /never invent one/i, 'an id is never invented');
  });

  test('states the Google families, its refusal and how a section is split', () => {
    const body = provider('google');
    assert.match(body, /Google/, 'the provider is named');
    for (const family of ['Standard', 'WaveNet', 'Neural2', 'Studio', 'Polyglot', 'Chirp3-HD']) {
      assert.ok(body.includes(family), `references/${VOICE_FILES.google} names the free family ${family}`);
    }
    assert.match(body, /no free monthly allowance/i, 'the refused families are stated as refused');
    assert.match(body, /Gemini/, 'the refused product is named');
    assert.match(body, /5,000 bytes/, 'the request bound is stated');
    assert.match(body, /sentence boundar/i, 'a long section is split at sentence boundaries');
    assert.match(body, /narration needs an API key; configure the tts section with \/video-generation/, 'its missing-key sentence is quoted');
    // The one thing the split changed here: every provider file quotes its OWN sentence, so the
    // enumeration of the three remote names (`Azure, ElevenLabs or Google`) is gone from the common
    // file and each name is pinned in its own file instead (MOVED_FACTS). That is a narrower check
    // than the enumeration was: a sentence can only be reported for the option that was configured.
    assert.match(body, /Google refused the request \(400\)/, 'its own refusal sentence is quoted');
  });

  test('states that one scene is one request and that a refusal is not escaped', () => {
    assert.match(text(), /one scene is one request/i, 'the request granularity is stated');
    assert.match(text(), /never switch voice/i, 'switching voice to pass a refusal is forbidden');
    assert.match(text(), /two-sentence rule/i, 'the request size is tied to the rule above');
  });
});

// --- the retired vocabulary ----------------------------------------------------------------

describe('the retired narration cues', () => {
  test('appear nowhere in the skill directory', () => {
    const pattern = new RegExp(`(^|[^A-Za-z0-9_])(?:${RETIRED_CUES.join('|')})([^A-Za-z0-9_]|$)`);
    for (const file of skillFiles()) {
      const text = fs.readFileSync(file, 'utf8');
      const found = pattern.exec(text);
      assert.equal(found, null, `${relative(file)} carries no retired cue name (found "${found === null ? '' : found[0]}")`);
    }
  });

  test('the current cue names are the ones the script reference quotes', () => {
    const text = fs.readFileSync(phaseFile('script-voice.md'), 'utf8');
    for (const cue of ['rate', 'intensity', 'stress_words', 'lead_in_seconds', 'tail_seconds', 'markup_text']) {
      assert.ok(text.includes(cue), `references/script-voice.md names the cue ${cue}`);
    }
  });
});

// --- the shipped size ----------------------------------------------------------------------

describe('the shipped size', () => {
  test('reports the words and the estimated tokens of everything that ships', (t) => {
    const rows = skillFiles()
      .filter((file) => file.endsWith('.md'))
      .map((file) => {
        const text = fs.readFileSync(file, 'utf8');
        return { file: relative(file), words: wordCount(text), tokens: tokenEstimate(text) };
      });
    const words = rows.reduce((total, row) => total + row.words, 0);
    const tokens = rows.reduce((total, row) => total + row.tokens, 0);
    for (const row of rows) t.diagnostic(`${row.file}: ${row.words} words, about ${row.tokens} tokens`);
    t.diagnostic(`shipped total: ${rows.length} files, ${words} words, about ${tokens} tokens`);

    const deferred = rows.filter((row) => row.file.startsWith('references/compose/'));
    const deferredWords = deferred.reduce((total, row) => total + row.words, 0);
    t.diagnostic(`deferred engine files: ${deferred.length} files, ${deferredWords} words`);
    assert.ok(words > 0, 'the skill ships prose');
    assert.ok(tokens > 0, 'the skill ships prose');
    assert.ok(deferred.length === Object.keys(SUB_REFERENCES).length, 'every deferred file is measured');
  });
});

// --- the hooks manifest -------------------------------------------------------------------

// The `Skills+` switch reads `<baseDir>/hooks/triggers.json` as DATA: the only file under a skill
// that this package parses and never executes. These tests drive the SHIPPED manifest through that
// loader. It rides the PROMPT and nothing else: a model that never read the skill cannot be expected
// to avoid `ffmpeg` or `artifact_write` by hand, so a rule on those calls would only repeat a command
// it was never told about.
describe('the triggers manifest', () => {
  const triggers = require('../../lib/skills/skill-triggers.ts');
  const TRIGGERS_FILE = path.join(SKILL_DIR, 'hooks', 'triggers.json');
  const REMINDER = `Read and follow the skill \`video-generation\`: \`${SKILL_FILE}\``;

  const session = () => {
    const state = triggers.createTriggerSession();
    triggers.setSkills(state, [{ name: 'video-generation', filePath: SKILL_FILE, baseDir: SKILL_DIR }]);
    return state;
  };
  const onPrompt = (text) => triggers.reminderText(triggers.notePrompt(session(), text));

  test('ships as a small regular file the loader accepts', () => {
    const stat = fs.statSync(TRIGGERS_FILE);
    assert.ok(stat.isFile(), 'triggers.json is a regular file');
    assert.ok(stat.size <= 16 * 1024, 'inside the 16 KiB cap, so the synchronous read stays bounded');
    const manifest = triggers.parseTriggersManifest(fs.readFileSync(TRIGGERS_FILE, 'utf8'));
    assert.notEqual(manifest, null, 'the loader accepts the whole file');
    assert.ok(manifest.prompt.length > 0, 'it rides the prompt, the only moment it declares');
    for (const kind of ['bash', 'read', 'write', 'edit']) {
      assert.deepEqual(manifest[kind], [], `no ${kind} rule: a model that never read the skill cannot act on it`);
    }
  });

  test('fires on a prompt that asks for a video, in either language', () => {
    for (const prompt of [
      'che, armá un video explicador de 30 segundos',
      'hace un video para el producto',
      'generá el video del lanzamiento',
      'make a product demo',
      'quiero un short social con narración',
    ]) {
      assert.equal(onPrompt(prompt), REMINDER, `a prompt saying ${JSON.stringify(prompt)} names the skill`);
    }
  });

  test('fires on a prompt that asks for a generated clip, in either language', () => {
    for (const prompt of [
      'generá un clip con el modelo local',
      'podés generar un clip de cinco segundos',
      'generate a clip with the local model',
      'necesito un generated clip para el cierre',
    ]) {
      assert.equal(onPrompt(prompt), REMINDER, `a prompt saying ${JSON.stringify(prompt)} names the skill`);
    }
  });

  test('stays quiet on a prompt that names nothing of this slice', () => {
    assert.equal(onPrompt('arreglá el login del panel'), '');
    assert.equal(onPrompt('partilo en prs'), '');
  });

  test('names the exact SKILL.md the host loaded, and no other project', () => {
    const text = fs.readFileSync(TRIGGERS_FILE, 'utf8');
    assert.equal(REMINDER.includes(SKILL_FILE), true, 'the reminder path is the shipped one');
    assert.equal(/OpenMontage|hyperframes-core|media-use/i.test(text), false,
      'the manifest names no other project or skill');
  });
});
