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
// - no reference restates another's topic: a distinctive phrase of each topic appears in its own
//   file and in no other reference, so the split cannot degrade into copies of one summary;
// - the HyperFrames files carry the topics that make the engine usable — the pinned version, the
//   workspace, the steps, the finality of a refusal, the composition contract, the determinism bans,
//   the animatable allowlist, the CLI surface and the project file the CLI writes;
// - the design file carries real design decisions (four named palettes with hex values, a type scale
//   per frame shape, the contrast floor) rather than adjectives;
// - the ffmpeg file states the numbers OUR engine really uses, compared against `profiles.js`,
//   `compose/video.js` and `compose/audio.js` themselves instead of being trusted as text;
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

const { createVideoAssetsTool } = require('../lib/video-generation/assets-tool.js');
const { createVideoComposeTool } = require('../lib/video-generation/compose-tool.js');
const { ARTIFACTS, validateArtifact } = require('../lib/video-generation/artifacts.js');
const {
  DEFAULT_MOTION_STRENGTH,
  MOTION_TYPES,
  SEGMENT_KINDS,
  TRANSITION_TYPES,
  validateTimeline,
} = require('../lib/video-generation/compose/timeline.js');
const { PROFILE_ASPECTS, PROFILES, profileForSize } = require('../lib/video-generation/compose/profiles.js');
const { buildMixArgv, muxAudio } = require('../lib/video-generation/compose/audio.js');
const { buildArgv } = require('../lib/video-generation/compose/video.js');
const hyperframes = require('../lib/video-generation/compose/hyperframes.js');
const { CATALOG } = require('../lib/video-generation/piper/catalog.js');
const { sectionIds, optionsOf } = require('../lib/video-generation/sections.js');

const ROOT = path.resolve(__dirname, '..');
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
  'music-audio.md',
  'compose.md',
  'hyperframes.md',
  'qc-review.md',
  'prompting.md',
]);
const WORKFLOW_FILES = Object.freeze(['explainer.md', 'short-social.md', 'product-demo.md', 'silent-broll.md']);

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
  'stock.md': 'orientation',
  'music-audio.md': 'accent on every cut start',
  'compose.md': 'transition_in',
  'hyperframes.md': 'refusal is final',
  'qc-review.md': 'review pass',
  'prompting.md': 'shot size',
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
  ['music-audio.md', 'freesound'],
  ['script-voice.md', 'piper'],
  ['script-voice.md', 'Azure'],
  ['script-voice.md', 'ElevenLabs'],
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
// read from `artifacts.js` itself; the rest is the shape `compose-tool.js` and `compose/timeline.js`
// validate, restated here as the closed vocabulary a template may use.
function artifactFieldNames() {
  return ARTIFACTS.flatMap((entry) => entry.fields.map((declared) => declared.key));
}

const DOCUMENT_FIELDS = [
  // `compose/timeline.js`: a segment, its motion, its transition and its caption.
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
  // `compose-tool.js`: the optional audio block.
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
  // `narration.js`: one script section and its delivery cues.
  'delivery',
  'rate',
  'intensity',
  'stress_words',
  'lead_in_seconds',
  'tail_seconds',
  'markup_text',
  // `narration.js` / `music.js` answers and the manifest.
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
  // `music.js`: what a synthesized bed and a searched track record.
  'cuts',
  'mood',
  'tempo',
  'seed',
  'attribution',
  // `compose/hyperframes.js` and `resolve.js`: the result a refused step answers with.
  'ok',
  'step',
  'sentence',
  'tail',
  // `stock.js` / `music.js`: what one candidate and one recorded entry carry.
  'provider',
  'pageUrl',
  'downloadUrl',
  'licenceUrl',
  'bytes',
];

// The proper nouns the skill is allowed to write: the two stock providers, the two music sources (one
// of them a service), the three voices, Pi and the optional engine. They are the closed catalog of
// `sections.js` plus the host, not a free list.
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
    assert.deepEqual(topReferenceFiles(), [...PHASE_REFERENCES].sort(), 'references/ holds the phase files and nothing else');
    assert.deepEqual(
      allReferenceFiles(),
      [...PHASE_REFERENCES, ...Object.keys(SUB_REFERENCES), ...WORKFLOW_FILES.map((file) => `workflows/${file}`)].sort(),
      'references/ holds the phase files, the declared deferred files and the workflows, and nothing else',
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

  test('forbids picking an option, another provider or a generated alternative', () => {
    const { body } = splitDocument(readSkill());
    const rules = sectionText(body, 'Hard Rules');
    assert.match(rules, /provider/, 'the hard rules speak of providers');
    assert.match(rules, /engine/, 'the hard rules speak of engines');
    assert.match(rules, /configured option/i, 'the hard rules keep the work on the configured options');
    assert.match(rules, /never/i, 'the hard rules forbid a workaround');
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
  test('the plan, the script and the scene plan validate', () => {
    for (const name of ['plan', 'script', 'scene_plan']) {
      const file = path.join(ASSETS_DIR, `${name}.json`);
      const document = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.doesNotThrow(() => validateArtifact(name, document), `assets/${name}.json validates as the ${name} artifact`);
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
// The file has to teach that difference, and it has to name the voices a person can actually get:
// the ones our local catalog pins, the shape an Azure name takes, and the opaque id the person's
// own library holds. The pinned ids are read from the catalog itself, never restated here.
describe('the voice a script is narrated with', () => {
  const text = () => fs.readFileSync(phaseFile('script-voice.md'), 'utf8');

  test('names every voice our local catalog pins', () => {
    const pinned = CATALOG.voices.map((voice) => voice.id);
    assert.equal(pinned.length, 3, 'the local catalog pins three voices');
    for (const id of pinned) {
      assert.ok(text().includes(id), `references/script-voice.md names the installed voice ${id}`);
    }
  });

  test('states that the voice is a narrate parameter, not a section option', () => {
    assert.ok(TOOL_PARAMETERS.includes('voice'), 'the assets tool really takes a voice parameter');
    assert.match(text(), /`voice` is a parameter of `narrate`/, 'the voice is passed to narrate');
    assert.match(text(), /not a section option/, 'and it is not an option of the tts section');
    assert.match(text(), /which\s+provider/, 'the provider comes from the configured option');
  });

  test('states the Azure voice shape and where its credential lives', () => {
    assert.match(text(), /xx-XX-NameNeural/, 'the Azure name shape is stated');
    assert.match(text(), /es-ES-ElviraNeural/, 'the Azure example is stated');
    assert.match(text(), /<region>:<key>/, 'the credential is one region and key');
    assert.match(text(), /`?\/login`?/, 'the credential lives in the login');
    assert.match(text(), /region[^.]*not part of the voice/i, 'the region is not part of the voice');
  });

  test('states that the ElevenLabs id comes from the person\'s own library', () => {
    assert.match(text(), /opaque id/i, 'the id is opaque');
    assert.match(text(), /person's own library/i, 'the id comes from the person');
    assert.match(text(), /never invent one/i, 'an id is never invented');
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
  const triggers = require('../lib/skill-triggers.js');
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
