'use strict';
// S4 surface: the standalone package always registers /warp, /odd, /files,
// /issues and /identity plus the TWO agent worktree tools (S3/S4: `worktree_delete` and
// `worktree_warp` are not registered, so `/warp` is the only front that moves
// the session and the panel's ctrl+d the only one that removes a checkout),
// loads in plain Pi with git as its only external dependency, and ships none of
// the removed functionality
// (customize panel, plugin-tools toggles, worktree mode file, perf tracing,
// CodeGraph commands, a CodeGraph gate or any CodeGraph probe or sync; the one
// CodeGraph touch is the append-only `## Code exploration` prompt section).
// The issues reader, preview formatter and view are the migrated T2 units and
// are shipped; `/issues` is the T3 command that mounts them, without any
// worktree↔issue association.
//
// The bash activity is not a preference here: it is a design on this package's own shell
// API `Card tool` line, so the shipped surface is exactly ten commands, two worktree tools
// (plus the one image tool, the image generation picker and the two video tools with their own
// picker, which are not a worktree surface), TWO
// sidebar sections and the two designs (`activity`, `color`). `/identity` is the name the person
// stores for their own prompt card and the orchestrator prompt: transversal like `/files`, so no
// module switch gates it. `/image-generation` is the image generation picker beside the image tool: also
// transversal, and it writes nothing of its own — one key at a time into Pi's settings document.
//
// Everything here reads the observable surface: the registered command and
// tool objects, the manifest, the files on disk. No internal state is read.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SHELL_API_IMPORT, SHELL_SLOT, SHELL_API_STUB, LIB_DIR, defaultShellApi, expectedAgentTools, installDefaultShellApi, loadExtension, stubbedSource } = require('../fixtures/load-extension.ts');

const ROOT = path.resolve(__dirname, '..', '..');
// S4: the two entries this suite's card and design claims are read from — the monolith, and the cards
// group that owns the shell API's pages, its three designs and the user prompt card.
const CORE_ENTRY = path.join(ROOT, 'extensions', 'odd-worktree-tools.ts');
const CARDS_ENTRY = path.join(ROOT, 'extensions', 'cards.ts');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
// T3: the one CodeGraph registration also registers the four native tools, and only where the CLI is installed (its own
// gate). The expected list comes from the fixture's one helper, which settles the same fact for every suite.
const AGENT_TOOLS = expectedAgentTools(['image_generate', 'video_assets', 'video_compose', 'worktree_create', 'worktree_list']);

const savedEnv = { ...process.env };
after(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(savedEnv)) process.env[key] = value;
});

const REMOVED_LOGIN = ['odd', 'images'].join('-');
// image-generation T17 (S14): the image login IS expected — Pi's own `/login` menu entry, id
// `codex-images`, displayed as `Codex Images (ChatGPT subscription)`, beside the account login
// Pi already stores. Only the retired name and the reference plugins are forbidden below.
const IMAGE_LOGIN = ['codex', 'images'].join('-');
const IMAGE_LOGIN_NAME = 'Codex Images (ChatGPT subscription)';
const ACCOUNT_LOGIN = ['openai', 'codex'].join('-');
// T5/S6 (the user's instruction): the two reference plugins and their authors were inspiration
// only. No shipped file may name them — a comment describes the PROTOCOL, never a package or a
// repository path. Assembled here so this suite never carries the text it forbids.
const REFERENCE_NAMES = [['gentle', 'image', 'flow'].join('-'), ['pi', 'mono'].join('-'), ['pi', 'codex', 'image'].join('-')];

// Every module this package ships, as a path relative to `lib/` with `/` separators: the modules
// are grouped under their own `lib/<module>/` directory, so a claim about "the modules lib/ holds"
// is a walk of the tree rather than one directory listing.
function libFiles(dir = path.join(ROOT, 'lib'), base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? libFiles(full, base) : [path.relative(base, full).split(path.sep).join('/')];
  });
}
const libNames = () => libFiles().map((file) => path.posix.basename(file));

describe('manifest', () => {
  // S4 (T10): `pi.extensions` names the entries through two globs, so a new extension needs no
  // manifest change. What they reach is the COMPILED tree: `prepack` emits it from `extensions/`,
  // because Node never strips types for a file under `node_modules` and that is where Pi installs this
  // package. It is two globs and not the directory because Pi's own discovery walks a directory by
  // hand and accepts only `.ts` and `.js` files — every emitted entry is `.mjs`. What the host then
  // loads is what those globs match, so the pin is the exact set Pi's rules produce from the SOURCES
  // (a stray top-level module or a second `index.ts` is a second extension, not a helper) plus the
  // factory shape every entry has to have.
  test('declares the extensions directory as its Pi entry point, and only that surface is discoverable (invariant 8)', async () => {
    assert.equal(PKG.name, 'pi-odd-worktree');
    assert.ok(PKG.keywords.includes('pi-package'), 'keywords name the pi-package kind');
    assert.deepEqual(PKG.pi.extensions, ['./dist/extensions/*.mjs', './dist/extensions/*.js'],
      'the manifest names the compiled entries as file patterns, never a directory Pi would walk and find no .mjs in');
    const extensionsDir = path.join(ROOT, 'extensions');
    const discovered = [];
    const nestedManifests = [];
    for (const entry of fs.readdirSync(extensionsDir, { withFileTypes: true })) {
      if (entry.isFile() && /\.(ts|js)$/.test(entry.name)) discovered.push(entry.name);
      else if (entry.isDirectory()) {
        if (fs.existsSync(path.join(extensionsDir, entry.name, 'package.json'))) nestedManifests.push(entry.name);
        const index = ['index.ts', 'index.js'].map((name) => path.posix.join(entry.name, name)).find((rel) => fs.existsSync(path.join(extensionsDir, rel)));
        if (index !== undefined) discovered.push(index);
      }
    }
    assert.deepEqual(discovered.sort(), ['cards.ts', 'codegraph.ts', 'comments.ts', 'files.ts', 'identity.ts', 'image.ts', 'issues.ts', 'odd-worktree-tools.ts', 'odd.ts', 'settings.ts', 'skills.ts', 'tasks.ts', 'usage.ts', 'video.ts', 'warp.ts', 'worktree.ts'],
      'exactly sixteen entries — the cards, CodeGraph, comments, files, identity, image, issues, odd, settings, skills, tasks, usage, video, warp and worktree groups and the monolith — and no module a suite or a reader treats as a helper that Pi would load as an extension of its own');
    assert.deepEqual(nestedManifests, [],
      'no subdirectory declares entries of its own, so the third discovery rule finds nothing here');
    // Pi reads the default export of every entry and fails that extension when it is not a function.
    // Read through the loader's own stub, so this is the module the host would receive.
    for (const relative of discovered) {
      // Every entry is type-checked by `npm run typecheck` under the strict config, and `// @ts-nocheck`
      // would exempt the file from it without the compiler saying anything: nothing else observes this
      // absence, so it is asserted here, on the source the host receives.
      assert.equal(/@ts-nocheck/.test(fs.readFileSync(path.join(extensionsDir, relative), 'utf8')), false,
        `extensions/${relative} is type-checked: no // @ts-nocheck`);
      const copy = path.join(scratch('odd-entry-'), `${relative.replace(/[\\/]/g, '-')}.mts`);
      fs.writeFileSync(copy, stubbedSource(path.join(extensionsDir, relative)));
      const mod = await import(pathToFileURL(copy).href);
      assert.equal(typeof mod.default, 'function', `extensions/${relative} default-exports a factory function`);
    }
    // native-shell API T5 (invariant 8): the shell API is this package's own code under `lib/`, so
    // there is no nested package and no negation: the list is the plain four entries again.
    // image-generation T3 (S4): `skills` joins the list because the ONE skill ships, declared once
    // on the manifest's `pi.skills` — no second entry. T30 (S22-S29) widens what that one skill
    // may hold: its router, its references, its three assets and the Python scripts its workflow
    // runs; T38/T39 (S37, S39) make that router six kind references wide, so the exact file list is
    // pinned below and nothing else can ride along.
    assert.deepEqual(PKG.files, ['dist', 'assets', 'docs', 'skills', 'README.md'],
      'files ships the compiled dist/, the assets, the docs, the skills and README.md: the TypeScript trees stay in the repository');
    assert.deepEqual(PKG.pi.skills, ['./skills'], 'one skills entry, declared once');
    assert.deepEqual(fs.readdirSync(path.join(ROOT, 'skills')).sort(), ['image-generation', 'video-generation'],
      'exactly two skill directories');
    // The relative path of every shipped file, from the skill directory named here: both skills pin
    // their own exact list, so no reference, asset, hook or script can ride along unnoticed.
    const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full, base) : [path.relative(base, full).split(path.sep).join('/')];
    });
    assert.deepEqual(walk(path.join(ROOT, 'skills', 'image-generation')).filter((file) => !file.includes('__pycache__')).sort(), [
      'SKILL.md',
      'assets/art-bible.schema.json',
      'assets/art-bible.template-brand.json',
      'assets/art-bible.template.json',
      'assets/asset-manifest.schema.json',
      'hooks/triggers.json',
      'references/alpha-and-formats.md',
      'references/brand-assets.md',
      'references/game-assets.md',
      'references/icon-families.md',
      'references/illustration-and-story.md',
      'references/product-and-marketing.md',
      'references/project-art-bible.md',
      'references/reproducibility.md',
      'references/web-assets.md',
      'scripts/.gitignore',
      'scripts/_common.py',
      'scripts/art_bible.py',
      'scripts/asset_manifest.py',
      'scripts/asset_report.py',
      'scripts/contact_sheet.py',
      'scripts/key_to_alpha.py',
      'scripts/pixel_normalize.py',
      'scripts/sheet_tool.py',
      'scripts/tile_check.py',
    ], 'one SKILL.md, three kind-neutral references and the six kind references, three assets and the scripts the workflow runs, and nothing else');
    // video-generation T9 (S9): TWO skills now ship. The image skill runs its own scripts; the video
    // skill is the one that may carry the attribution notice the user asked for, its references, its
    // asset templates and its `hooks/triggers.json` (DATA the Skills+ switch reads, never an
    // executable) — and no `scripts/` (a script run through bash would escape the fixed-argv and
    // determinism rules of this slice).
    assert.deepEqual(walk(path.join(ROOT, 'skills', 'video-generation')).sort(), [
      'NOTICE.md',
      'SKILL.md',
      'assets/plan.json',
      'assets/publish.json',
      'assets/scene_plan.json',
      'assets/script.json',
      'assets/timeline.json',
      'hooks/triggers.json',
      'references/clip-craft.md',
      'references/compose.md',
      'references/compose/ffmpeg.md',
      'references/compose/hyperframes/animation.md',
      'references/compose/hyperframes/cli.md',
      'references/compose/hyperframes/composition.md',
      'references/compose/hyperframes/design.md',
      'references/compose/hyperframes/index.md',
      'references/generate.md',
      'references/hyperframes.md',
      'references/music-audio.md',
      'references/music/freesound.md',
      'references/music/synth.md',
      'references/own-media.md',
      'references/plan.md',
      'references/prompting.md',
      'references/publish.md',
      'references/qc-review.md',
      'references/script-voice.md',
      'references/stock.md',
      'references/voices/azure.md',
      'references/voices/elevenlabs.md',
      'references/voices/google.md',
      'references/voices/piper.md',
      'references/workflows/explainer.md',
      'references/workflows/product-demo.md',
      'references/workflows/short-social.md',
      'references/workflows/silent-broll.md',
    ], 'one SKILL.md, its NOTICE.md, twenty-eight references (the common file of each phase beside the file of each option it offers, the file a phase file routes to and the publication phase), five asset templates and the hooks manifest, and no scripts directory');
    const skill = fs.readFileSync(path.join(ROOT, 'skills', 'image-generation', 'SKILL.md'), 'utf8');
    const front = skill.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(front, 'the skill opens with YAML frontmatter');
    const frontLines = front[1].split('\n');
    assert.ok(frontLines.includes('name: image-generation'), 'the name matches the directory');
    const descriptions = frontLines.filter((line) => line.startsWith('description: '));
    assert.equal(descriptions.length, 1, 'the description is one physical line');
    assert.match(descriptions[0], /^description: "Trigger: /, 'and it leads with its trigger words');
    assert.deepEqual(
      skill.split('\n').filter((line) => line.startsWith('## ')).map((line) => line.slice(3).trim()),
      ['Activation Contract', 'Hard Rules', 'Decision Gates', 'Execution Steps', 'Output Contract', 'References'],
      'the style guide\'s six sections, in its order',
    );
    // the router names every file it ships, so no reference or script is dead weight, and its
    // description stays one short line
    const shippedByTheSkill = walk(path.join(ROOT, 'skills', 'image-generation'))
      .filter((file) => /^(references|scripts)\//.test(file) && !file.includes('__pycache__') && !/(^|\/)(_common\.py|\.gitignore)$/.test(file));
    for (const file of shippedByTheSkill) {
      assert.ok(skill.includes(file.split('/').pop()), `SKILL.md names ${file}`);
    }
    assert.ok(descriptions[0].length - 'description: '.length <= 252, 'the description stays at 250 characters or less');
    assert.equal(/\/image-model\b/.test(skill), false, 'the skill names the command /image-generation');
    assert.equal(PKG.peerDependencies['@earendil-works/pi-coding-agent'], '*');
    assert.equal(PKG.peerDependencies['@earendil-works/pi-tui'], '*');
    assert.ok(!('dependencies' in PKG), 'no runtime dependencies are installed');
    assert.equal(/herdr/i.test(JSON.stringify(PKG)), false, 'the manifest claims no integration the package does not have');
    // The gate the package ships and the shell API's own script are the two globs CI runs. Both run
    // beside `scripts/no-todo-reporter.mjs`, which fails the run when any test is reported as todo
    // (a todo runs its body and hides a failure behind exit 0: see tests/shared/no-todo-reporter.test.ts).
    const REPORTERS = '--test-reporter=spec --test-reporter-destination=stdout --test-reporter=./scripts/no-todo-reporter.mjs --test-reporter-destination=stderr';
    assert.equal(PKG.scripts.test,
      `node --test ${REPORTERS} $(find tests \\( -name '*.test.js' -o -name '*.test.ts' -o -name '*.test.mts' \\) -not -path 'tests/shell-api/*')`,
      'the gate runs every suite under tests/ in any of its three extensions, and leaves shell-api to its own script');
    assert.equal(PKG.scripts['test:shell-api'], `node --test ${REPORTERS} tests/shell-api/*.test.ts tests/shell-api/*.test.mjs`,
      'the shell API suite has its own script');
  });

  // Skill triggers (docs/reference.md "Skill triggers"): the image skill declares the prompts that
  // should remind the model to read it, the manifest is DATA the plugin parses, and nothing else in
  // it fires. A prompt phrase reminds; a phrase that only mentions an image does not.
  test('the image skill declares the prompt triggers that remind the model to read it', () => {
    const triggers = require('../../lib/skills/skill-triggers.ts');
    const file = path.join(ROOT, 'skills', 'image-generation', 'hooks', 'triggers.json');
    const manifest = triggers.parseTriggersManifest(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(
      Object.entries(manifest).filter(([, entries]) => Array.isArray(entries) && entries.length > 0).map(([kind]) => kind),
      ['prompt'],
      'only prompt triggers are declared: running a script or opening the bible already means the skill was read',
    );
    // one reminder per session, so every case starts from a fresh one
    const reminded = (text) => {
      const session = triggers.createTriggerSession();
      triggers.setSkills(session, [{
        name: 'image-generation',
        filePath: 'SKILL.md',
        baseDir: path.join(ROOT, 'skills', 'image-generation'),
      }]);
      return triggers.notePrompt(session, text).map((reminder) => reminder.name);
    };
    assert.deepEqual(reminded('generá una imagen de un sprite para el juego'), ['image-generation'],
      'a request for an image reminds');
    assert.deepEqual(reminded('pixel art'), ['image-generation'], 'and a named asset kind reminds');
    assert.deepEqual(reminded('Spritesheet para el jefe'), ['image-generation'], 'accents and case do not matter');
    assert.deepEqual(reminded('abrí la imagen que generamos ayer'), [],
      'mentioning an existing image does not remind');
    assert.deepEqual(reminded('hacé un logo vectorial del proyecto'), [],
      'vector logo work belongs to code, not to this skill');
  });

  // native-shell API T5 (invariant 1): there is ONE package manifest. The shell API is code inside
  // this package — no `package.json` of its own — so its sources, its suite and its docs are
  // shipped only through the root `files` list.
  test('the shell API is code in this package, never a nested package (invariant 1)', () => {
    assert.equal(fs.existsSync(path.join(ROOT, 'lib/shell-api/package.json')), false,
      'no nested manifest exists');
    assert.ok(!('name' in (PKG.lib ?? {})), 'and none is declared on the root manifest');
    assert.ok(fs.existsSync(path.join(ROOT, 'lib/shell-api/extension.ts')), 'the entry can import the shell API factory');
    assert.ok(fs.existsSync(path.join(ROOT, 'docs/shell-api/contract.md')), 'the contract ships for plugin authors');
  });


  // image-generation T5 (S6) as amended by T17 (S14): the retired image login is gone for good,
  // and nothing this package ships may name one of the reference plugins. This reads the tree
  // itself, so no sentence, comment, doc line or skill row can reintroduce either. `tools/` SHIPS
  // (`files` on the manifest), so its suites are scanned like any other source file: a deleted
  // name must not survive in a test either. Only the task record (`odd/`, the user's own quotes)
  // and the three tool directories are out of the scan.
  test('no shipped surface names the retired image login or a reference plugin', () => {
    const files = [];
    const skip = new Set(['.git', 'node_modules', 'odd', '.codegraph']);
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        const stat = fs.statSync(full);
        if (stat.isDirectory()) walk(full);
        else if (stat.isFile()) files.push(full);
      }
    };
    walk(ROOT);
    for (const required of [
      'README.md',
      path.join('skills', 'image-generation', 'SKILL.md'),
      path.join('docs', 'reference.md'),
      path.join('docs', 'codebase', 'invariants.md'),
      path.join('lib', 'image-generation', 'auth.ts'),
      path.join('extensions', 'odd-worktree-tools.ts'),
      path.join('extensions', 'cards.ts'),
      path.join('extensions', 'codegraph.ts'),
      path.join('extensions', 'comments.ts'),
      path.join('extensions', 'files.ts'),
      path.join('extensions', 'identity.ts'),
      path.join('extensions', 'image.ts'),
      path.join('extensions', 'settings.ts'),
      path.join('extensions', 'skills.ts'),
      path.join('extensions', 'tasks.ts'),
      path.join('extensions', 'usage.ts'),
      path.join('extensions', 'video.ts'),
      path.join('extensions', 'worktree.ts'),
      path.join('lib', 'worktree', 'worktree-create-front.ts'),
      path.join('lib', 'worktree', 'worktree-close-front.ts'),
      // The shipped `tests/` directory is scanned: this suite lives in it, and so does the
      // credential suite that once carried the deleted login name.
      path.join('tests', 'image', 'image-auth.test.ts'),
      path.join('tests', 'skills', 'package-surface.test.ts'),
    ]) {
      assert.ok(files.some((file) => path.relative(ROOT, file) === required), `${required} is scanned`);
    }
    for (const file of files) {
      const where = path.relative(ROOT, file);
      const text = fs.readFileSync(file, 'utf8');
      assert.equal(text.includes(REMOVED_LOGIN), false, `${where} names no retired image login`);
      assert.equal(text.includes(`/login ${REMOVED_LOGIN}`), false, `${where} names no /login command of ours`);
      const lowered = text.toLowerCase();
      for (const name of REFERENCE_NAMES) {
        assert.equal(lowered.includes(name), false, `${where} names no reference plugin`);
      }
    }
  });

  // image-generation T17 (S14): the login entry is now EXPECTED, not forbidden. It is Pi's own
  // `/login` menu (never a command of this package), so the id, the display name the person sees
  // and both remedies are pinned here, in the files that ship them.
  test('the image login Pi lists, and the account login it falls back to, are shipped', () => {
    const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
    const auth = read('lib', 'image-generation', 'auth.ts');
    assert.ok(auth.includes(`'${IMAGE_LOGIN}'`), 'auth.js registers the provider id Pi lists');
    assert.ok(auth.includes(`'${IMAGE_LOGIN_NAME}'`), 'with the display name the person reads in /login');
    assert.ok(auth.includes(`'${ACCOUNT_LOGIN}'`), 'and names the account login it falls back to');

    // S4 (T10): image generation is its own entry now, so the claim is read in the file that
    // registers it. The monolith no longer holds a line of it.
    const extension = read('extensions', 'image.ts');
    // Pi 1.8's confirmed contract: the factory has no registry and a queued factory provider write is
    // applied blind, so the factory writes the TOOL only and one session_start event registers the
    // native login after asking `ctx.modelRegistry.getProvider`. Nothing is ever removed.
    assert.ok(extension.includes('libRequire("image-generation/tool.js").registerImageGenerateTool(pi)'),
      'the extension factory registers the tool inside the same gate');
    assert.equal(extension.includes('libRequire("image-generation/auth.js").registerImageAuth(pi)'), false,
      'and writes no provider from the factory: that write is queued and applied blind');
    // The lifecycle wiring itself is asserted by BEHAVIOUR in the registration block below
    // (`the image login is attached by exactly one lifecycle handler...`): a source string that merely
    // mentions `session_start` cannot tell one image handler from another unit's.
    assert.doesNotMatch(extension, /\.unregisterProvider\s*\(/,
      'and nothing is ever removed: Pi 1.8 deletes another extension\'s entry without an owner check');

    for (const doc of [['README.md'], ['docs', 'reference.md'], ['skills', 'image-generation', 'SKILL.md']]) {
      const text = read(...doc);
      assert.ok(text.includes(`/login ${IMAGE_LOGIN}`), `${doc.join('/')} names /login ${IMAGE_LOGIN} as the remedy`);
      assert.ok(text.includes(`/login ${ACCOUNT_LOGIN}`), `${doc.join('/')} names the account login fallback`);
    }
  });

  test('ships no module for the removed commands', () => {
    // Modules only, by their stem: `lib/` also holds no prose any more, and a module that came back
    // under any grouping directory would still be "shipped".
    const shippedStems = libFiles()
      .filter((file) => file.endsWith('.ts') || file.endsWith('.js'))
      .map((file) => path.posix.basename(file).replace(/\.(ts|js)$/, ''));
    for (const gone of [
      'issues-cache',
      'herdr-plugin-check',
      'gentle-sidebar',
      'perf-trace',
      'perf-analyze',
      'host-settings',
      'worktree-mode',
      'moshi-prereq',
      'live-session-changes',
    ]) {
      assert.equal(shippedStems.includes(gone), false, `lib/${gone} is not shipped`);
    }
    // The issue reader, preview formatter and view are the migrated units (T2
    // S1,S3): the per-tab cache is still gone, but the `gh` client, the
    // formatter and the issues view `/issues` mounts are shipped, so their
    // presence is asserted rather than forbidden. The bash drawing is the
    // classifier and the one design registered on the shell API. The file cards add
    // their own four modules — a classifier, the card, its resolver and the document
    // body Pi's Markdown draws — and own no preference at all (S1): they are gated by
    // the shell API's `Card tool` line, which is the shell API's, not ours. The user
    // prompt card is the one module that wraps a host class, and it adds no row, no
    // command and no design of its own.
    for (const kept of ['issues/gh-issues.ts', 'issues/issue-preview.ts', 'issues/issues-view.ts', 'issues/gh-prs.ts', 'issues/pr-preview.ts', 'issues/prs-view.ts', 'issues/prs-rail-store.ts', 'issues/issues-section.ts', 'worktree/warp-selector-view.ts', 'odd/odd-view.ts', 'worktree/worktree-git.ts', 'worktree/worktree-registry.ts', 'worktree/worktree-session-guard.ts', 'skills/skill-read-guard.ts', 'bash/bash-activity.ts', 'bash/bash-description.ts', 'bash/bash-inline-script.ts', 'bash/bash-design.ts', 'bash/bash-frame.ts', 'shared/diff-design.ts', 'cards/skill-odd-card.ts', 'files/file-card.ts', 'files/file-card-resolver.ts', 'files/file-card-markdown.ts', 'cards/user-prompt-card.ts', 'shared/host-render-shim.ts', 'cards/card-message.ts']) {
      assert.ok(libFiles().includes(kept), `lib/${kept} is shipped`);
    }
    // image-generation T12 (S9, S10, S13) and T27 (S17-S19): the slice is this package's own code
    // too, and every module it ships is named here — the login, the transport, the one tool, the
    // settings block, the provider roster, the selected-provider resolver (T26), the local catalog
    // and store, the `/image-generation` command and the pure panel view it mounts (T27), and the
    // header alpha read of the saved bytes (T32). A new module is a new row here, not a quiet addition.
    assert.deepEqual(fs.readdirSync(path.join(ROOT, 'lib', 'image-generation')).sort(),
      ['alpha.ts', 'auth.ts', 'card-resolver.ts', 'card.ts', 'command.ts', 'local', 'picker-view.ts', 'providers', 'selection.ts', 'settings.ts', 'subscription.ts', 'tool.ts'],
      'the image slice is the auth adapter, the transport, the one tool, the settings block, the provider roster, the selection resolver, the local catalog, the picker command, its pure panel view and the alpha header read');
    for (const gone of ['card-files-mode', 'cards-customize']) {
      assert.equal(shippedStems.includes(gone), false, `lib/${gone} is gone (S1)`);
    }
    // S9 (card-message-fixes): the module is REMOVED, not unwired, so it may never come back — and
    // neither may its suite. `shared/host-render-shim.ts` stays: the user prompt card wraps through it.
    assert.equal(shippedStems.includes('assistant-message-card'), false, 'lib/assistant-message-card is gone (S9)');
    assert.equal(fs.existsSync(path.join(ROOT, 'tools/assistant-message-card.test.js')), false,
      'tools/assistant-message-card.test.js is gone (S9)');
  });
});

describe('registration', () => {
  // S2/S4 (native-shell API T5): the shipped surface is EIGHT commands — the shell API's status
  // command is gone with `lib/shell-api/status.ts`, and the shell API registers no command of its
  // own. This plain-JS suite cannot import a `.ts` file, so the fixture stubs the shell API import
  // (a no-op factory) and what it observes here is the eight this package registers itself; the
  // `shellApiExtension(pi)` call is pinned on the stubbed source below. `/image-generation` is the image
  // generation picker (T12), transversal like `/identity`. `/video-generation` is the video sections'
  // picker (T12), transversal for the same reason.
  test('registers the ten commands, the two worktree tools, the one image tool and the two video tools', async () => {
    delete process.env.GENTLE_WORKTREE_THREAD;
    // image-generation T17 (S14): the tool is registered even on a host that cannot take the
    // login provider, so an ordinary load registers it; the login entry is asserted separately.
    const { commands, tools, messageRenderers } = await loadExtension({});
    const registered = [...commands.keys()].sort();
    assert.deepEqual(registered, ['files', 'identity', 'image-generation', 'issues', 'odd', 'odd-settings', 'prs', 'tasks', 'video-generation', 'warp'],
      'exactly ten commands: the package\u2019s own settings panel draws every page it registers, with or without a host');
    assert.equal(stubbedSource().includes('shellApiExtension(pi)'), true, 'and the entry calls that factory plainly');
    assert.deepEqual([...tools.keys()].sort(), AGENT_TOOLS, 'exactly the package\u2019s five tools, plus the five native ones wherever the CLI is installed');
    assert.deepEqual([...messageRenderers.keys()], ['worktree-warp']);
  });

  // The bash activity is a design on the shell API's own line, not a preference. The
  // two file-card switches ARE preferences of this package: one strict document in
  // the Pi home for the pair, whose only control is the customize row group
  // contributed through the shell API API (asserted below), never a command of ours.
  test('the bash activity is a design, and this package owns no switch of its own', async () => {
    const source = stubbedSource();
    assert.ok(source.includes('libRequire("bash-design.js")'), 'the design reaches the shell API through its published API');
    assert.equal(source.includes('registerCommand("card:bash"'), false, 'the design has no command name');
    const lib = path.join(ROOT, 'lib');
    for (const gone of ['card-bash-mode', 'card-bash-customize', 'bash-card', 'bash-card-resolver']) {
      assert.equal(libNames().includes(`${gone}.js`) || libNames().includes(`${gone}.ts`), false, `lib/${gone} is gone`);
    }

    // S1: the two file-card switches and their document are gone, and the extension
    // names neither. The file card is gated by the shell API's own `Card tool` line.
    assert.equal(source.includes('registerCardsCustomize'), false, 'no row provider is registered for a switch');
    assert.equal(source.includes('card-files'), false, 'the extension never names their document');
    const modules = libFiles().filter((entry) => entry.endsWith('.ts') || entry.endsWith('.js'));
    const writers = modules.filter((entry) => /writeCardFileSwitch\b/.test(fs.readFileSync(path.join(lib, entry), 'utf8')));
    assert.deepEqual(writers, [], 'no module writes a card-file switch any more');
    const { commands } = await loadExtension({});
    assert.equal(commands.has('card:bash'), false, 'no /card:bash command is registered');
    for (const gone of ['card-style', 'card-bash', 'card-skill', 'card-odd', 'customize', 'worktree-mode']) {
      assert.equal(commands.has(gone), false, `no /${gone} command`);
    }
  });

  // native-shell API T2/T5 (S2/S4): the shell API is NATIVE — this package's own `lib/shell-api/`,
  // imported by the entry itself — and it is reached ONLY that way: never by the package's name,
  // so no host has to install anything for this extension to have the API.
  test('the shell API is imported from this package only, and the surface still reaches it through its published object', async () => {
    const source = stubbedSource();
    const raw = fs.readFileSync(path.join(ROOT, 'extensions/odd-worktree-tools.ts'), 'utf8');
    assert.ok(raw.includes(SHELL_API_IMPORT), 'the entry imports this package\'s own shell API');
    assert.equal(source.includes(SHELL_API_STUB), true, 'and the plain-JS copy stubs that one import');
    assert.equal(source.split('api.registerSection(').length - 1, 2, 'exactly two sidebar sections are contributed');
    // T5 (S1): the count alone would drift silently, so the ids are asserted through
    // the shell API that received them: one `GITHUB` and one `ODD`, and nothing else.
    const shellApi = defaultShellApi();
    const previous = globalThis[SHELL_SLOT];
    globalThis[SHELL_SLOT] = shellApi.api;
    try {
      await loadExtension({});
      assert.deepEqual(shellApi.sections.map((section) => section.id).sort(),
        ['odd-worktree.issues', 'odd-worktree.odd-rail'],
        'the two sections are the issues rail and the ODD rail');
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
  });

  test('the bash design is wired through exactly one registration and adds no name', async () => {
    const source = stubbedSource();
    assert.equal(source.split('design.registerBashDesign(').length - 1, 1, 'one registration call');
    assert.equal(source.includes('registerBashCard'), false, 'no resolver of ours draws bash');
    const { commands, tools } = await loadExtension({});
    for (const gone of ['bash-card', 'card-bash', 'bash']) {
      assert.equal(commands.has(gone), false, `the design adds no /${gone} command`);
      assert.equal(tools.has(gone), false, `the design adds no ${gone} tool`);
    }
  });

  test('the skill rules are three pieces of one observation per event and add no name (invariant 22)', async () => {
    // Invariant 22: Worktrees+ gates the two worktree guards; Skills+ gates the two read rules and
    // the skill-trigger refusal of invariant 34. S4 (T10b): those three handlers are
    // `extensions/skills.ts`'s now and arrive on the core's channel as pieces, so the core keeps the
    // POSITION with ONE observation per event — the one worktree observation that runs the two
    // refusals ahead of it, then the one skills `tool_call`.
    const source = stubbedSource();
    assert.equal(source.split('pi.on("tool_call"').length - 1, 3, 'the one worktree observation that runs the two refusals, the one skills observation that runs the skill-read guard, the whole-read rule and the trigger refusal, and the one CodeGraph observation that runs its piece');
    assert.ok(source.includes('libRequire("skill-read-guard.js")'), 'the decision comes from lib/skill-read-guard.js');
    assert.ok(source.includes('libRequire("artifact-read-full.js")'), 'the whole-read decision comes from lib/artifact-read-full.js');
    assert.ok(source.includes('registerPiece("odd-worktree/skills/tool_call"'), 'and the worktree guards decide first because the skills handlers register as pieces of a later observation');
    assert.ok(source.includes('registerPiece(\'odd-worktree/worktree/tool_call\''), 'while the two worktree refusals are pieces of the observation that comes before every other one');
    // The POSITION is what the order rests on, so it is pinned as one: in the core the worktree
    // observation is registered before the skills one and before the CodeGraph one, whichever order Pi
    // loaded the entries in.
    const worktreeAt = source.indexOf('runWorktreePieces("tool_call"');
    const skillsAt = source.indexOf('runSkillPieces("tool_call"');
    const codegraphAt = source.indexOf('runCodegraphPieces("tool_call"');
    assert.ok(worktreeAt > 0 && skillsAt > worktreeAt && codegraphAt > worktreeAt,
      'the worktree refusals are asked before the skills rules and before the CodeGraph join, so a call that breaks both shows the worktree sentence');
    const { commands, tools } = await loadExtension({});
    for (const gone of ['skill-read', 'skill_read', 'skill-read-guard']) {
      assert.equal(commands.has(gone), false, `the guard adds no /${gone} command`);
      assert.equal(tools.has(gone), false, `the guard adds no ${gone} tool`);
    }
  });

  test('the three Card lines are registered once each, observed through the shell API\'s own object', async () => {
    // S2/S6: what a caller observes is the REGISTRATION, not a spelling in the source. A shell API
    // that publishes the release both lines need sees one design per line, each with its own id and
    // label, and nothing else — so a second registration, a renamed id or a third row fails here.
    const shellApi = defaultShellApi();
    shellApi.api.VERSION = '0.9.0';
    const previous = globalThis[SHELL_SLOT];
    globalThis[SHELL_SLOT] = shellApi.api;
    try {
      await loadExtension({});
      assert.deepEqual(
        shellApi.designs.map((design) => [design.line, design.id, design.label]),
        [['message', 'odd-worktree.chat', 'chat'], ['tool', 'odd-worktree.bash-activity', 'activity'], ['file', 'odd-worktree.file', 'color']],
        'one design per line, once each',
      );
      // Every row this package registers comes with its own preview: the shell API now REQUIRES one, and a
      // row without it is dropped from the menu instead of drawn from a placeholder.
      for (const provider of shellApi.rows) {
        const built = provider.rows({});
        for (const row of built) {
          assert.equal(typeof row.preview, 'function', `${provider.id} · ${row.label()} ${row.choice?.value}`);
          const preview = row.preview();
          assert.ok(preview.title.length > 0 && preview.sample.length > 0, `${provider.id} · ${row.label()}`);
        }
      }
      // Every design this package registers explains itself: a description and a preview with a sample,
      // so no highlighted value of `/gentle:customize` reads as an empty preview.
      for (const design of shellApi.designs) {
        assert.equal(typeof design.description, 'string', `${design.line} has a description`);
        assert.ok(design.description.length > 0);
        const preview = design.preview();
        assert.ok(preview.title.length > 0 && preview.sample.length > 0, `${design.line} has a preview with a sample`);
      }
    } finally {
      globalThis[SHELL_SLOT] = previous;
    }
  });

  test('the file cards register through one hook call and own no preference (T2)', async () => {
    // S1/S7: the card is drawn through the host's `registerToolRenderer`, and the ONE switch
    // it obeys is the shell API's own line, asked through the published reader on every paint.
    // Nothing of ours is registered for it: no command, no tool, no row provider, no store.
    const source = stubbedSource();
    const lines = source.split('\n').map((line) => line.trim());
    assert.deepEqual(
      lines.filter((line) => line.includes('registerFileCard(')),
      ['libRequire("file-card-resolver.js").registerFileCard(pi, { metrics: () => resolveWorktreeToolCardMetrics(), agent: diffDesignSeamFacade() });'],
      'the file card is wired through exactly one call, with the one highlighter seam `/files` uses',
    );
    assert.equal(source.includes('registerCardsCustomize'), false, 'and no switch provider is wired at all');
    const { commands, tools } = await loadExtension({});
    for (const gone of ['file-card', 'card-skill', 'card-odd']) {
      assert.equal(commands.has(gone), false, `the card adds no /${gone} command`);
      assert.equal(tools.has(gone), false, `the card adds no ${gone} tool`);
    }
  });

  test('every tool keeps its declared name and description', async () => {
    const { tools } = await loadExtension({});
    const summary = (name) => {
      const tool = tools.get(name);
      return { name: tool.name, label: tool.label };
    };
    assert.deepEqual(summary('worktree_create'), { name: 'worktree_create', label: 'Worktree Create' });
    assert.deepEqual(summary('worktree_list'), { name: 'worktree_list', label: 'Worktree List' });
    assert.deepEqual(summary('image_generate'), { name: 'image_generate', label: 'Image Generate' });
    // image-generation T26 (S15, S16): the provider is selected in `/image-generation` and never per call, so
    // the tool's schema holds no provider and no model: no enum, no listing tool and no per-turn
    // refresh can answer differently.
    const image = tools.get('image_generate').parameters;
    assert.deepEqual(image.required, ['prompt']);
    assert.equal(Object.prototype.hasOwnProperty.call(image.properties, 'model'), false,
      'the tool has no model parameter any more');
    assert.deepEqual(Object.keys(image.properties).sort(), ['background', 'outputFormat', 'prompt', 'referencedImagePaths', 'saveDir', 'seed', 'size'],
      'the two local-only options and no step count: the catalog decides that per model');
    assert.match(tools.get('image_generate').description, /image-generation/, 'and the description names where the provider is chosen');
    assert.match(tools.get('image_generate').description, /cannot choose a provider or a model/, 'saying a call cannot pick one');
  });

  // S3/S4: neither removal nor warp is an agent surface any more, so nothing the
  // model can call names them. The guard they both used still refuses a live
  // session (tools/worktree-tools.test.js), and the panel still discloses its
  // caveats (tools/warp-delete-confirm.test.js) — those are the surviving checks.
  // image-generation T5 (S6): the tool owns no login and asks the host for no provider, so a
  // host without `registerProvider` keeps every worktree tool AND gets the image tool.
  test('a host without a provider registry keeps both worktree tools and still gets the image tool', async () => {
    const { tools } = await loadExtension({});
    assert.deepEqual([...tools.keys()].sort(), AGENT_TOOLS,
      'the image tool no longer needs a provider registration');
  });

  // S14/A: the lifecycle half of the image login, observed through the host's own calls — never through
  // a source string. The image handler is the one that WRITES `codex-images` when the registry reports no
  // login, so the count is direct; and a refused tool must leave no handler (and no factory write) behind.
  // video-generation T9 adds five auth-only providers of its own from ONE more `session_start` handler,
  // so every count below is of the IMAGE id alone: a handler that writes another id is not this one.
  test('the image login is attached by exactly one lifecycle handler, and a refused tool attaches none', async () => {
    async function countImageHandlers(pi) {
      const writes = [];
      const loaded = await loadExtension({
        registerProvider: (provider) => writes.push(provider.id),
        unregisterProvider: () => {},
        ...pi,
      });
      const atFactory = writes.length;
      let handlers = 0;
      for (const [event, handler] of loaded.hooks) {
        if (event !== 'session_start') continue;
        const before = writes.length;
        try {
          handler({ reason: 'startup' }, { modelRegistry: { getProvider: () => undefined } });
        } catch {
          // Another unit's handler; only this package's write is counted.
        }
        if (writes.slice(before).includes(IMAGE_LOGIN)) handlers += 1;
      }
      return { atFactory, handlers, writes: writes.filter((id) => id === IMAGE_LOGIN) };
    }

    const kept = await countImageHandlers({});
    assert.equal(kept.atFactory, 0, 'no provider is written at the factory');
    assert.equal(kept.handlers, 1, 'exactly one image login handler is attached');
    assert.deepEqual(kept.writes, ['codex-images'], 'and it writes the native login once, when absent');

    const refused = await countImageHandlers({
      registerTool: () => {
        throw new Error('this host refuses the tool');
      },
    });
    assert.equal(refused.atFactory, 0, 'a refused tool leaves no factory write behind');
    assert.equal(refused.handlers, 0, 'and no image login handler either');
    assert.deepEqual(refused.writes, [], 'so nothing is registered for it');
  });

  test('no tool deletes a checkout or moves the session', async () => {
    const { tools } = await loadExtension({});
    assert.equal(tools.has('worktree_delete'), false, 'no delete tool is registered');
    assert.equal(tools.has('worktree_warp'), false, 'no warp tool is registered');
    const source = stubbedSource();
    assert.equal(/registerTool\(worktreeCloseTool\)/.test(source), false, 'the close tool stays unregistered');
    assert.equal(/registerTool\(worktreeWarpTool\)/.test(source), false, 'the warp tool stays unregistered');
    assert.equal(/herdr/i.test(source), false, 'no Herdr workspace removal is promised anywhere');
  });
});

describe('removed surface', () => {
  test('the extension names no customize or Herdr-panel surface', () => {
    const source = stubbedSource();
    assert.equal(/herdr-gentle:/.test(source), false, 'no herdr-gentle: command name survives');
    for (const gone of ['registerCustomizeCommand', 'executeWorktreeSessionOpen', 'startAgentSessionWatcher', 'customizePluginToolEnabled']) {
      assert.equal(source.includes(gone), false, `${gone} is gone`);
    }
    for (const lib of ['worktree-mode.js', 'herdr-plugin-check.js', 'perf-trace.js']) {
      assert.equal(source.includes(`libRequire("${lib}")`), false, `${lib} is not required`);
    }
  });

  test('CodeGraph is wired through one registration and adds no command or tool (S2)', async () => {
    // The wiring is `extensions/codegraph.ts`'s now (S4), so this reads the CORE alone: what the split
    // left behind is the create's own post-create step (`lib/codegraph/codegraph-worktree.ts`, the
    // worktree group's: the checkout `worktree_create` produced is prepared for CodeGraph in the
    // background, through the same init/seed/index/sync decision and not through
    // `lib/worktree/worktree-hooks.ts`) and the two shared observations whose POSITION is the core's,
    // with the runner they ask. The two `oddModules` lines this filter drops are the switch itself.
    const core = fs.readFileSync(CORE_ENTRY, 'utf8');
    const cards = fs.readFileSync(CARDS_ENTRY, 'utf8');
    const create = fs.readFileSync(CREATE_FRONT, 'utf8');
    const mentions = core.split('\n').filter((line) => !/oddModules/.test(line) && /codegraph/i.test(line.replace(/\/\/.*$/, '')));
    assert.deepEqual(
      mentions.map((line) => line.trim()),
      [
        'function runCodegraphPieces(name: string, event: any, ctx: any) {',
        'for (const piece of piecesOf<OddPieceRun>(`odd-worktree/codegraph/${name}`)) {',
        'pi.on("tool_call", (event, ctx) => runCodegraphPieces("tool_call", event, ctx));',
        'pi.on("tool_result", (event, ctx) => runCodegraphPieces("tool_result", event, ctx));',
      ],
      'the CodeGraph references in the core are the two observations whose position the core keeps and the channel they ask',
    );
    // The create's own post-create step went with the worktree group (S4), and it is still the same step:
    // the checkout `worktree_create` produced is prepared for CodeGraph in the background, through the same
    // init/seed/index/sync decision and not through `lib/worktree/worktree-hooks.ts`. It lives in the front
    // the tool and the panel's create both run.
    assert.deepEqual(
      create.split('\n').filter((line) => /codegraph/i.test(line.replace(/\/\/.*$/, ''))).map((line) => line.trim()),
      [
        'function planPortedWorktreeCodegraph(input) {',
        'const worktreeCodegraph = require("../codegraph/codegraph-worktree.ts");',
        'const started = worktreeCodegraph.startWorktreeCodegraph({',
        'planPortedWorktreeCodegraph({ path: decision.plan.path, notify });',
      ],
      'the create front keeps the one post-create CodeGraph step, unchanged',
    );
    // The two positions the core keeps are this file's contract, and each is asked behind the switch
    // read at registration, so a piece a previous load left behind can never speak.
    assert.ok(core.includes('if (oddModules.codegraph) runPromptPieces("codegraph", event, ctx);'),
      'the core keeps the prompt block position and asks the entry for its text there');
    // The `Tools` page is not this file's any more: it is a shell API page, so it left with the rest of
    // the pages and the designs (S4). What the claim keeps is that a flip only ASKS the group that owns
    // the wiring — the page itself never wires CodeGraph, here or there.
    assert.ok(cards.includes('onChange: (key: string, on: unknown) => runModuleSwitchPieces(key, on),'),
      'the `Tools` page belongs to the cards entry, and a flip only asks the group that owns the wiring');
    assert.equal(core.includes('runModuleSwitchPieces'), false, 'and the core names neither the runner nor the page');
    const { commands, tools } = await loadExtension({});
    for (const gone of ['codegraph-hook', 'codegraph-init', 'codegraph-sync', 'codegraph']) {
      assert.equal(commands.has(gone), false, `no /${gone} command`);
      assert.equal(tools.has(gone), false, `no ${gone} tool`);
    }
    assert.deepEqual([...tools.keys()].sort(), AGENT_TOOLS, 'the package\u2019s own tools are still the two worktree tools, the image tool and the two video tools, beside the five native ones where the CLI is installed');
  });

  test('both worktree tools frame their own card, so the host draws no filled box under it', async () => {
    const { tools } = await loadExtension({});
    for (const name of ['worktree_create', 'worktree_list']) {
      assert.equal(tools.get(name).renderShell, 'self', `${name} declares renderShell: self`);
    }
  });

  test('worktree_create takes an optional base branch, and only that tool does', async () => {
    const { tools } = await loadExtension({});
    const create = tools.get('worktree_create').parameters;
    assert.ok(create.properties.base, 'worktree_create has a base parameter');
    // The host's schema builder is a shim in this harness, so optionality is read where it is
    // declared: `base` goes through `opt(...)` like `copy_changes`, `odd` and `branch` do not. The
    // declaration is the worktree entry's now (S4), so the claim is read there.
    const source = fs.readFileSync(WORKTREE_ENTRY, 'utf8');
    assert.match(source, /\n    base: opt\(Type\.String\(/, 'base is optional: nothing changes without it');
    assert.doesNotMatch(source, /\n    (odd|branch): opt\(/, 'odd and branch stay required');
    assert.match(tools.get('worktree_create').description, /`base`/, 'the description names it');
    assert.equal('base' in tools.get('worktree_list').parameters.properties, false, 'worktree_list is untouched');
  });

  test('the CodeGraph modules are a closed list with narrow powers (S1, S2)', () => {
    const lib = path.join(ROOT, 'lib');
    // The grouping directory is the module: every `codegraph-*` module lives in `lib/codegraph/`, so
    // the list is the whole tree filtered by stem, and a module placed anywhere else still shows up.
    const shipped = libFiles().filter((file) => /(^|\/)codegraph-[^/]*$/.test(file)).sort();
    const allowed = [
      'codegraph/codegraph-agent-tools.ts', 'codegraph/codegraph-card-preview.ts', 'codegraph/codegraph-card.ts', 'codegraph/codegraph-case-map.ts', 'codegraph/codegraph-changed-tests.ts', 'codegraph/codegraph-compaction.ts',
      'codegraph/codegraph-daemon.ts',
      'codegraph/codegraph-edit-sync.ts', 'codegraph/codegraph-index.ts',
      'codegraph/codegraph-lock.ts', 'codegraph/codegraph-mcp-config.ts', 'codegraph/codegraph-mcp.ts', 'codegraph/codegraph-native-tools.ts',
      'codegraph/codegraph-paths.ts', 'codegraph/codegraph-proxy.ts',
      'codegraph/codegraph-role.ts', 'codegraph/codegraph-rules.ts', 'codegraph/codegraph-session.ts', 'codegraph/codegraph-status.ts', 'codegraph/codegraph-warmup.ts',
      'codegraph/codegraph-worktree.ts',
    ];
    for (const entry of shipped) assert.ok(allowed.includes(entry), `lib/${entry} is not an allowed CodeGraph module`);
    const read = (name) => fs.readFileSync(path.join(lib, name), 'utf8');
    // Code only: a comment may say what a module does not do.
    const code = (name) => read(name).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const entry of shipped.filter((name) => name.endsWith('.ts'))) {
      const text = code(entry);
      for (const blocked of ['spawnSync', 'execSync', 'execFileSync']) {
        assert.equal(text.includes(blocked), false, `${entry} never uses ${blocked}`);
      }
    }
    // The prompt section only advises: it runs, probes and writes nothing.
    const rules = code('codegraph/codegraph-rules.ts');
    for (const forbidden of ['spawn', 'exec(', 'execFile', 'child_process', 'writeFile', 'codegraph.db']) {
      assert.equal(rules.includes(forbidden), false, `the prompt section module never uses ${forbidden}`);
    }
    // The user's MCP configuration has exactly one writer, and it touches only its own entry.
    for (const entry of shipped.filter((name) => name !== 'codegraph/codegraph-mcp-config.ts')) {
      assert.equal(/mcp\.json/.test(read(entry).replace(/\/\/.*$/gm, '')) && /writeFile|rename\(/.test(read(entry)), false, `${entry} does not write mcp.json`);
    }
    // The agents' tools.json has exactly one writer too, and it goes through the one atomic writer of the MCP module.
    for (const entry of shipped.filter((name) => name !== 'codegraph/codegraph-agent-tools.ts')) {
      assert.equal(/tools\.json|TOOLS_FILE/.test(code(entry)), false, `${entry} does not name tools.json`);
    }
    const agentTools = code('codegraph/codegraph-agent-tools.ts');
    assert.equal(/writeFile|rename\(|appendFile/.test(agentTools), false, 'the tools.json writer only calls the shared atomic writer');
    assert.ok(agentTools.includes('writeAtomically('), 'and it does write through it');
  });

  test('the /issues command keeps its migrated client and view', () => {
    const source = stubbedSource();
    assert.ok(source.includes('pi.registerCommand("issues"'), 'the /issues command is registered');
    assert.ok(source.includes('function registerIssuesCommand'), 'its registration is a named step');
    assert.ok(source.includes('libRequire("gh-issues.js")'), 'the reader uses the migrated gh client');
    assert.ok(source.includes('libRequire("issues-view.js")'), 'the reader mounts the migrated view');
  });

  test('the /prs command keeps its own client and view (T5, S1)', () => {
    const source = stubbedSource();
    assert.ok(source.includes('pi.registerCommand("prs"'), 'the /prs command is registered');
    assert.ok(source.includes('function registerPrsCommand'), 'its registration is a named step');
    assert.ok(source.includes('libRequire("gh-prs.js")'), 'the reader uses the migrated pull-request client');
    assert.ok(source.includes('createPrsClient'), 'the client is built with the issues client INJECTED');
    assert.ok(source.includes('libRequire("prs-view.js")'), 'the reader mounts the migrated pull-request view');
    // S4 (T5): the rail's pull-request count is a SECOND READ on the one
    // GITHUB section, never a second section. The package's other section is the
    // ODD rail (odd-rail-section T5, S1), so the count is two and the pull
    // requests still add no third one.
    assert.equal(source.split('api.registerSection(').length - 1, 2, 'the two sections are the GITHUB rail and the ODD rail, and the PR count is no third one');
    assert.ok(source.includes('loadPullRequests'), 'the one section reads pull requests for its header');
    assert.ok(source.includes('libRequire("prs-rail-store.js")'), 'the count is persisted by the loader');
  });

  test('the loaded extension holds no reference to the removed packages', async () => {
    const { commands } = await loadExtension({});
    // `odd` is NOT in this list any more: it is the odd viewer's own name now. What must
    // never come back is the customize panel and the Herdr worktree panel.
    for (const gone of ['customize', 'herdr-gentle:warp']) {
      assert.equal(commands.has(gone), false, `no /${gone} command`);
    }
    assert.equal(commands.has('issues'), true, '/issues is the migrated command');
    // Modules only: `lib/` holds execution and nothing else now (the prompt prose lives under
    // `assets/prompts/worktree/`), and every module is walked, wherever its grouping directory is.
    for (const file of libFiles()) {
      const text = fs.readFileSync(path.join(LIB_DIR, file), 'utf8');
      assert.equal(/require\(['"](?:\.\.?\/)*issues\/gh-issues\.ts['"]\)|require\(['"]\.\/gh-issues\.ts['"]\)/.test(text), false, `lib/${file} does not pull the issues reader`);
    }
  });
});

// ---- how the extension loads its own lib/ modules ----
//
// Pi loads an extension with jiti `moduleCache: false`
// (`@earendil-works/pi-coding-agent` dist/core/extensions/loader.js:
// `createJitiImpl(import.meta.url, { moduleCache: false, ... })`), so the
// extension file is re-read on every load. Node's own require cache is a
// different cache and it outlives a load, so a reloaded extension used to run
// against the lib modules of the FIRST load. These cases prove the observable
// half of that: a module rewritten on disk is seen by the NEXT load, and only by
// the next load.
const os = require('node:os');
const { pathToFileURL } = require('node:url');

const scratchDirs = [];
after(() => {
  for (const dir of scratchDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

function scratch(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  scratchDirs.push(dir);
  return dir;
}

// The listing module this test rewrites: nothing else of the tool is replaced, so
// what the assertion reads is the module on disk, reached through the public tool.
const listingProbe = (marker) => [
  "'use strict';",
  `const MARKER = ${JSON.stringify(marker)};`,
  'module.exports = {',
  '  worktreeListView: () => ({ text: MARKER, details: { worktrees: [], hiddenOutside: 0 } }),',
  '};',
  '',
].join('\n');

// The git seam the list reads, faked so this case spawns no child: a repository
// root and one main checkout are all `worktree_list` needs to reach the view.
const gitStub = (root) => [
  "'use strict';",
  `const ROOT = ${JSON.stringify(root)};`,
  'module.exports = {',
  '  runArgvAsync: async () => ({ status: 1, stdout: "", stderr: "" }),',
  '  repoIdentityAsync: async () => ({ root: ROOT }),',
  '  listWorktreesAsync: async () => [{ path: ROOT, branch: "main", head: "1a2b3c4" }],',
  '};',
  '',
].join('\n');

/** Register an already-imported extension module against a fake host and hand back what the host received. */
async function registered(copy) {
  const mod = await import(pathToFileURL(copy).href);
  const tools = new Map();
  const messageRenderers = new Map();
  const hooks = [];
  mod.default({
    registerCommand: () => {},
    registerTool: (tool) => { tools.set(tool.name, tool); },
    registerMessageRenderer: (type, renderer) => { messageRenderers.set(type, renderer); },
    on: (event, handler) => { hooks.push([event, handler]); },
  });
  return { mod, tools, messageRenderers, hooks };
}

/** Load the extension against `libDir`, exactly as the host loads it: a fresh module each time. */
async function loadFromLibDir(libDir) {
  process.env.GENTLE_WORKTREE_LIB_DIR = libDir;
  const copy = path.join(scratch('odd-ext-load-'), 'odd-worktree-tools.mts');
  fs.writeFileSync(copy, stubbedSource());
  return registered(copy);
}

const listText = async (tools, cwd) => {
  const result = await tools.get('worktree_list').execute('probe', {}, undefined, undefined, { cwd });
  assert.notEqual(result.isError, true, JSON.stringify(result));
  return result.content.map((part) => part.text).join('');
};

describe('the extension loads its lib modules once per load', () => {
  const savedLibDir = process.env.GENTLE_WORKTREE_LIB_DIR;
  after(() => {
    if (savedLibDir === undefined) delete process.env.GENTLE_WORKTREE_LIB_DIR;
    else process.env.GENTLE_WORKTREE_LIB_DIR = savedLibDir;
  });

  test('a rewritten module is seen by the next extension load, and only by it', async () => {
    const libDir = path.join(scratch('odd-lib-fresh-'), 'lib');
    fs.cpSync(LIB_DIR, libDir, { recursive: true });
    const root = fs.realpathSync(scratch('odd-lib-root-'));
    fs.writeFileSync(path.join(libDir, 'worktree-git.js'), gitStub(root));
    fs.writeFileSync(path.join(libDir, 'worktree-list.js'), listingProbe('probe: first'));

    const first = await loadFromLibDir(libDir);
    assert.equal(await listText(first.tools, root), 'probe: first', 'the first load reads the module on disk');

    fs.writeFileSync(path.join(libDir, 'worktree-list.js'), listingProbe('probe: second'));

    assert.equal(await listText(first.tools, root), 'probe: first', 'one load reads its lib modules once, never again per call');

    const second = await loadFromLibDir(libDir);
    assert.notEqual(second.mod, first.mod, 'a load is a new extension instance');
    assert.equal(await listText(second.tools, root), 'probe: second', 'a reloaded extension runs the NEW module, not the one the first load cached');
    assert.equal(await listText(second.tools, root), 'probe: second', 'and it keeps reading it for its whole lifetime');
  });

  test('with no override the extension reads the lib/ beside itself', async () => {
    // The production layout: <pkg>/extensions/<entry> with <pkg>/lib beside it, and
    // no GENTLE_WORKTREE_LIB_DIR set at all.
    const pkg = scratch('odd-pkg-');
    fs.mkdirSync(path.join(pkg, 'extensions'));
    fs.cpSync(LIB_DIR, path.join(pkg, 'lib'), { recursive: true });
    const copy = path.join(pkg, 'extensions', 'odd-worktree-tools.mts');
    fs.writeFileSync(copy, stubbedSource());
    delete process.env.GENTLE_WORKTREE_LIB_DIR;
    const { tools } = await registered(copy);
    // A directory outside any repository is refused by the READ module, so the
    // answer proves the package's own lib directory resolved to real modules.
    const loose = fs.realpathSync(scratch('odd-lib-loose-'));
    const result = await tools.get('worktree_list').execute('probe', {}, undefined, undefined, { cwd: loose });
    assert.equal(result.isError, true);
    assert.equal(result.content.map((part) => part.text).join(''), `not a git repository: ${loose}`);
  });
});

// ---- the click seam, wired end to end ----
//
// pi-tui's alternate screen delivers a click only to the component that claimed
// the press, and the component it reaches is the one the host put in the
// transcript — the card the render hook returned. A click moves the card it hit
// and NOTHING else: expansion is resolved per row from the row's own state, so
// these cases drive the registered surfaces with two cards at a time and assert
// which one repainted and which one expanded. `ctrl+o`, the host's own
// session-wide flag, still expands every card and is never written by a click.
const probeMetrics = {
  visibleWidth: (value) => [...value.replace(/\u001B\[[0-9;]*m/g, '')].length,
  truncateToWidth: (value, width, ellipsis = '') => {
    const text = value.replace(/\u001B\[[0-9;]*m/g, '');
    if (width <= 0) return '';
    if ([...text].length <= width) return value;
    return `${[...text].slice(0, Math.max(0, width - [...String(ellipsis ?? '')].length)).join('')}${String(ellipsis ?? '')}`;
  },
  wrapTextWithAnsi: (value, width) => {
    const text = value.replace(/\u001B\[[0-9;]*m/g, '');
    if (width <= 0) return [text];
    const rows = [];
    const chars = [...text];
    while (chars.length > width) rows.push(chars.splice(0, width).join(''));
    rows.push(chars.join(''));
    return rows;
  },
};

const probeTheme = { fg: (_role, value) => value };

function mouse(component, rows, type, x = 3, y = 0) {
  return component.handleMouse({
    type,
    button: 'left',
    x,
    y,
    width: 60,
    height: rows.length,
    screenX: x,
    screenY: y,
    shift: false,
    alt: false,
    ctrl: false,
  });
}

const probeText = (label) => [1, 2, 3, 4, 5, 6, 7, 8].map((line) => `${label} line ${line}`).join('\n');
const probeResult = (label) => ({ content: [{ type: 'text', text: probeText(label) }], details: {} });

/** One tool row as the host drives it: one state per execution, a fresh context per render. */
function toolRow(tool, label, expanded = false) {
  const state = {};
  const counter = { invalidations: 0 };
  const build = (hostExpanded) => tool.renderResult(probeResult(label), { expanded: hostExpanded, isPartial: false }, probeTheme, {
    isPartial: false,
    expanded: hostExpanded,
    state,
    invalidate: () => { counter.invalidations += 1; },
  });
  const component = build(expanded);
  const rows = component.render(60);
  return {
    component,
    rows,
    counter,
    click: (x = 2, y = 0) => mouse(component, rows, 'click', x, y),
    press: (x = 2, y = 0) => mouse(component, rows, 'press', x, y),
    repaint: () => build(expanded).render(60),
  };
}

describe('a click expands only the card it hit', () => {
  test('one tool card expands, its sibling is untouched, and the host flag is never written', async () => {
    const { mod, tools } = await loadFromLibDir(LIB_DIR);
    try {
      mod.setWorktreeToolCardMetrics(probeMetrics);
      const clicked = toolRow(tools.get('worktree_create'), 'clicked');
      const sibling = toolRow(tools.get('worktree_list'), 'sibling');
      assert.ok(clicked.rows.length > 2 && sibling.rows.length > 2, 'both cards draw a body');

      assert.deepEqual(clicked.press(2, 0), { handled: true, render: false }, 'the press claims the card so the host retargets the click');
      assert.deepEqual(clicked.click(2, 0), { handled: true }, 'the click on the card is handled');
      assert.equal(clicked.counter.invalidations, 1, 'the click repaints the card it hit');
      assert.equal(sibling.counter.invalidations, 0, 'the sibling card is not repainted');

      assert.ok(clicked.repaint().length > clicked.rows.length, 'the clicked card is expanded');
      assert.deepEqual(sibling.repaint(), sibling.rows, 'the sibling card stays exactly as it was');
    } finally {
      mod.setWorktreeToolCardMetrics(undefined);
    }
  });

  test('the warp confirmation card expands by itself and leaves another warp card collapsed', async () => {
    const { messageRenderers } = await loadFromLibDir(LIB_DIR);
    const warp = messageRenderers.get('worktree-warp');
    const message = { customType: 'worktree-warp', content: 'session warped', details: { fromName: 'feat-one', name: 'feat-two', to: '/clone-worktrees/feat-two', branch: 'feat/two' } };
    const other = { customType: 'worktree-warp', content: 'session warped', details: { fromName: 'feat-two', name: 'feat-three', to: '/clone-worktrees/feat-three', branch: 'feat/three' } };

    const card = warp(message, {}, probeTheme);
    const rows = card.render(60);
    const sibling = warp(other, {}, probeTheme);
    const siblingRows = sibling.render(60);

    assert.deepEqual(mouse(card, rows, 'press', 3, 0), { handled: true, render: false }, 'the press claims the card');
    assert.deepEqual(mouse(card, rows, 'click', 3, 0), { handled: true }, 'the click is handled');
    const expanded = card.render(60);
    assert.ok(expanded.length > rows.length, 'the clicked warp card is expanded');
    assert.ok(expanded.some((row) => row.includes('/clone-worktrees/feat-two')), 'and shows its own path');
    assert.deepEqual(sibling.render(60), siblingRows, 'the sibling warp card is untouched');
  });

  test('no click reaches for the session-wide expansion flag', () => {
    const source = fs.readFileSync(path.join(ROOT, 'extensions', 'odd-worktree-tools.ts'), 'utf8');
    for (const name of ['getToolsExpanded', 'setToolsExpanded']) {
      assert.equal(source.includes(name), false, `${name} is not on a click path: one click moves one card, and ctrl+o stays the global one`);
    }
  });
});

// ---- the tasks board is its own entry ----
//
// S4: `/tasks` and the machine around it leave the monolith. The group is the easiest one to split
// because it shares no handler it cannot contribute a piece to: the command and its key are its own,
// and its two captures and its claim guard are observations whose POSITION stays in the core. What
// these cases pin is exactly that split — the core declares none of it, the entry declares all of it,
// and the surface a person uses is unchanged: one command, one key, one observation per event.
const TASKS_ENTRY = path.join(ROOT, 'extensions', 'tasks.ts');
const BOARD_NAMES = [
  'registerTasksCommand',
  'bindTasksShortcut',
  'tasksCommandHandler',
  'observeTasksPullRequest',
  'observeTasksIssue',
  'guardTasksClaimedInput',
  'tasksArrivalSnapshot',
  'tasksCheckoutRepository',
  'tasksSeams',
];

// The description the key carries is the one phrase the host shows for it, so a surface claim can be
// read from the host's own record instead of from a spelling in the source.
const isBoardKey = (shortcut) => /tasks board/i.test(String(shortcut && shortcut.options && shortcut.options.description));

// The observations the core keeps for the board's pieces: one per shared event, found by the call the
// core's own handler makes, never by the name of a function another entry declares.
const tasksPositions = (hooks) => hooks
  .filter(([event, handler]) => (event === 'tool_result' || event === 'input') && handler.toString().includes('runTasksPieces'))
  .map(([event]) => event);

describe('the tasks board is its own entry (S4)', () => {
  test('the core declares none of the board, and the entry declares all of it', () => {
    const core = fs.readFileSync(CORE_ENTRY, 'utf8');
    const entry = fs.readFileSync(TASKS_ENTRY, 'utf8');
    for (const name of BOARD_NAMES) {
      assert.equal(core.includes(name), false, `the core declares no ${name}`);
      assert.ok(entry.includes(name), `extensions/tasks.ts declares ${name}`);
    }
    // The POSITIONS are the core's, and they are the whole of what it keeps: one observation per
    // shared event, which runs the pieces the entry registers in priority order.
    assert.ok(core.includes('runTasksPieces("tool_result"'), 'the core keeps the tool_result position for the two captures');
    assert.ok(core.includes('runTasksPieces("input"'), 'and the input position for the claim guard');
    // The entry registers the command, its key and one piece per event, and registers no host
    // observation of its own: a second `pi.on` would be a position Pi could load anywhere.
    assert.equal(entry.split("pi.registerCommand('tasks'").length - 1, 1, 'the entry registers /tasks once');
    assert.equal(entry.split("registerPiece('odd-worktree/tasks/tool_result'").length - 1, 2,
      'the pull request capture and the issue capture are pieces of the core\'s one observation');
    assert.equal(entry.split("registerPiece('odd-worktree/tasks/input'").length - 1, 1,
      'and the claim guard is a piece of the other');
    assert.equal(/pi\.on\(/.test(entry), false, 'the entry registers no observation of its own');
  });

  test('the composed package offers one board command, one board key and one observation per event', async () => {
    const shortcuts = [];
    const { commands, hooks } = await loadExtension({ registerShortcut: (key, options) => shortcuts.push({ key, options }) });
    assert.equal(typeof (commands.get('tasks') || {}).handler, 'function', '/tasks is registered, and it is the board\'s handler');
    const keys = shortcuts.filter(isBoardKey);
    assert.equal(keys.length, 1, 'the board has exactly one key, and no entry bound a second');
    assert.equal(typeof keys[0].key, 'string', 'and the host received the key it opens with');
    assert.deepEqual(tasksPositions(hooks), ['tool_result', 'input'],
      'the core keeps one observation per event for the board, and the entry adds none of its own');
  });

  // The other half of the same claim: the board is the ENTRY's. With the entry out of the load — which
  // is what Pi does when it is not there — the core still holds the positions a later load lands in, and
  // registers no command, no key and no piece of its own.
  test('with the entry absent the core registers nothing of the board', async () => {
    process.env.GENTLE_WORKTREE_LIB_DIR = LIB_DIR;
    const previous = globalThis[SHELL_SLOT];
    installDefaultShellApi();
    const commands = new Map();
    const shortcuts = [];
    const hooks = [];
    const dir = scratch('odd-core-only-');
    try {
      const copy = path.join(dir, 'core.mts');
      fs.writeFileSync(copy, stubbedSource(CORE_ENTRY));
      const factory = (await import(pathToFileURL(copy).href)).default;
      factory({
        registerCommand: (name, handler) => commands.set(name, handler),
        registerShortcut: (key, options) => shortcuts.push({ key, options }),
        registerTool: () => {},
        registerMessageRenderer: () => {},
        registerEntryRenderer: () => {},
        appendEntry: () => {},
        sendMessage: () => {},
        registerProvider: () => {},
        events: { emit: () => true, on: () => {}, off: () => {} },
        on: (event, handler) => hooks.push([event, handler]),
      });
      assert.equal(commands.has('tasks'), false, 'no /tasks command without the entry');
      assert.deepEqual(shortcuts.filter(isBoardKey), [], 'and no board key');
      assert.deepEqual(tasksPositions(hooks), ['tool_result', 'input'],
        'the positions stay, so the entry lands where the monolith ran it whenever the host loads it');
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
  });
});

// ---- the CodeGraph wiring is its own entry ----
//
// S4: what `Codegraph+` wires into a session — the MCP entry, create-or-sync, the compaction sync, the
// native tools and the proxy behind them, the edit sync and the shutdown — leaves the monolith, with
// the prompt text and the card that are not the switch's. What the core keeps is the POSITION of the
// two events the wiring answers (`tool_call` and `tool_result`) and the `Tools` page, because a page
// of the shell API is not a group's. These cases pin exactly that: the core declares none of the
// wiring, the package still registers the same tools, card and prompt text, and with the entry out of
// the load the core registers none of them.
const CODEGRAPH_ENTRY = path.join(ROOT, 'extensions', 'codegraph.ts');
const CODEGRAPH_NAMES = [
  'registerCodegraph',
  'registerCodegraphCard',
  'onCodegraphSwitch',
  'appendCodegraphSection',
  'applyBashPrompt',
];

// The observations the core keeps for the wiring's pieces: one per shared event, found by the call the
// core's own handler makes, never by the name of a function another entry declares.
const codegraphPositions = (hooks) => hooks
  .filter(([event, handler]) => (event === 'tool_call' || event === 'tool_result') && handler.toString().includes('runCodegraphPieces'))
  .map(([event]) => event);

// A chain no card of this package claims, handed to a renderer the way Pi hands it one: the chain's
// own renderers come back by reference for every tool the resolver does not answer for.
const UNCLAIMED_CHAIN = Object.freeze({
  renderShell: 'self',
  renderCall: () => ({ render: () => [], invalidate() {} }),
  renderResult: () => ({ render: () => [], invalidate() {} }),
});

describe('the CodeGraph wiring is its own entry (S4)', () => {
  test('the core declares none of the wiring, and the entry declares all of it', () => {
    const core = fs.readFileSync(CORE_ENTRY, 'utf8');
    const entry = fs.readFileSync(CODEGRAPH_ENTRY, 'utf8');
    for (const name of CODEGRAPH_NAMES) {
      assert.equal(core.includes(name), false, `the core declares no ${name}`);
      assert.ok(entry.includes(name), `extensions/codegraph.ts declares ${name}`);
    }
    // The POSITIONS are the core's, and they are the whole of what it keeps: one observation per
    // shared event, which runs the pieces the entry registers, behind the switch read at registration.
    assert.ok(core.includes('runCodegraphPieces("tool_call"'), 'the core keeps the tool_call position for the index join');
    assert.ok(core.includes('runCodegraphPieces("tool_result"'), 'and the tool_result position for the edit and write sync');
    // The entry registers the two pieces and the two surfaces the switch does not gate, reads its lib
    // modules at registration, and imports the shell API's published slot so the gate answers the same
    // way whatever order Pi loaded the entries in.
    assert.equal(entry.split('registerPiece(`odd-worktree/codegraph/${event}`').length - 1, 1,
      'the two shared events are pieces of the core\u2019s observations, never registrations of the entry\u2019s own');
    assert.equal(entry.split('registerPiece("odd-worktree/prompt/codegraph"').length - 1, 1,
      'and the prompt section is a piece of the block the core asks for at its own position');
    assert.equal(entry.split('registerPiece("odd-worktree/modules/switch"').length - 1, 1,
      'the `Tools` page\u2019s flip asks the group that owns the wiring');
    assert.ok(entry.includes('import "../lib/shell-api/api.ts";'), 'the entry publishes the slot it gates on at module load');
    assert.equal(entry.split('registerCodegraphCard(').length - 1, 1, 'the card is registered once, and outside the switch');
  });

  test('the package still registers the same tools, the same card and the same prompt text', async () => {
    const resolvers = [];
    const { tools, hooks } = await loadExtension({ registerToolRenderer: (resolver) => resolvers.push(resolver) });
    assert.deepEqual([...tools.keys()].sort(), AGENT_TOOLS,
      'the two worktree tools, the image tool and the two video tools, beside the six native ones where the CLI is installed');
    // The card claims `codegraph` on every answer, and it is the only renderer that does: the file,
    // jobs, message and image cards hand that row back to the chain.
    assert.equal(resolvers.filter((resolver) => resolver('codegraph', () => UNCLAIMED_CHAIN) !== UNCLAIMED_CHAIN).length, 1,
      'exactly one renderer answers for the codegraph tool');
    // The prompt section is appended once, in a checkout that holds a CodeGraph tool, after the ODD
    // worktrees block the core still writes itself.
    const repo = scratch('odd-codegraph-prompt-');
    fs.mkdirSync(path.join(repo, '.git'));
    const options: any = { selectedTools: ['explore_code', 'symbol_search', 'callers_of', 'impact_of', 'bash', 'read'] };
    for (const [event, handler] of hooks) {
      if (event === 'before_agent_start') await handler({ systemPromptOptions: options }, { cwd: repo });
    }
    assert.equal(String(options.appendSystemPrompt).split('## Code exploration').length - 1, 1, 'the section is appended once');
    assert.ok(String(options.appendSystemPrompt).includes('## ODD worktrees'), 'the worktrees block is still there');
  });

  // The other half of the same claim: the wiring is the ENTRY's. With the entry out of the load — which
  // is what Pi does when it is not there — the core still holds the positions a later load lands in, and
  // registers neither the native tools nor the card. (The prompt text is a piece of a channel the core
  // asks behind its own gate, which is why the claim there is the source's, pinned above.)
  test('with the entry absent the core keeps the positions and registers none of the wiring', async () => {
    process.env.GENTLE_WORKTREE_LIB_DIR = LIB_DIR;
    const previous = globalThis[SHELL_SLOT];
    installDefaultShellApi();
    const tools = new Map();
    const resolvers = [];
    const hooks = [];
    const dir = scratch('odd-codegraph-core-only-');
    try {
      const copy = path.join(dir, 'core.mts');
      fs.writeFileSync(copy, stubbedSource(CORE_ENTRY));
      const factory = (await import(pathToFileURL(copy).href)).default;
      factory({
        registerCommand: () => {},
        registerShortcut: () => {},
        registerTool: (tool) => tools.set(tool.name, tool),
        registerToolRenderer: (resolver) => resolvers.push(resolver),
        registerMessageRenderer: () => {},
        registerEntryRenderer: () => {},
        appendEntry: () => {},
        sendMessage: () => {},
        registerProvider: () => {},
        events: { emit: () => true, on: () => {}, off: () => {} },
        on: (event, handler) => hooks.push([event, handler]),
      });
      assert.deepEqual([...tools.keys()].sort(), [],
        'no tool is registered without the entry: both worktree tools are extensions/worktree.ts\u2019s now');
      const cardClaims = resolvers.filter((resolver) => ['codegraph', 'explore_code', 'symbol_search', 'callers_of', 'impact_of', 'changed_tests', 'run_tests']
        .some((tool) => resolver(tool, () => UNCLAIMED_CHAIN) !== UNCLAIMED_CHAIN));
      assert.deepEqual(cardClaims, [], 'and no CodeGraph card: that registration is the entry\u2019s, outside the switch');
      assert.deepEqual(codegraphPositions(hooks), ['tool_call', 'tool_result'],
        'the positions stay, so the entry lands where the monolith ran it whenever the host loads it');
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
  });
});

// ---- the card and design registrations are their own entry ----
//
// S4: the surfaces this package contributes to the shell API's pages leave the monolith — the `Card tool`
// activity design the bash drawing is, the `Card file` colour design, the `Card message` line the prompt
// card follows, the `Tools` page's module switches and the `Alert` page's switches — beside the user's
// own prompt card, which the shell API has no surface for at all. None of them is a piece of a shared
// host event, so NOTHING stays behind as a position: the prompt card's one lifecycle pair moves with
// the card, and the core keeps only its rails. These cases pin that split: the core declares none of the
// group, the composed package still offers the same three designs and both pages, and the core alone
// registers none of them.
const CARDS_NAMES = [
  'registerBashDesignRows',
  'bashActivityRegistered',
  'installUserPromptCard',
  'requestPromptCardRepaint',
  'registerUserPromptCardLifecycle',
  'setUserPromptCardHostLoader',
  'uninstallUserPromptCard',
  'registerDiffDesignRows',
  'registerModuleRows',
  'registerCardMessageRows',
  'registerAlertRows',
  'runModuleSwitchPieces',
];

/** The pages the shell API receives, by the id each provider names itself with. */
const pageIds = (shellApi) => shellApi.rows.map((provider) => provider.id).sort();

/** The designs the shell API received, one row per `Cards` line. */
const designLines = (shellApi) => shellApi.designs.map((design) => [design.line, design.id, design.label]);

async function loadCoreAlone(host) {
  process.env.GENTLE_WORKTREE_LIB_DIR = LIB_DIR;
  const dir = scratch('odd-cards-core-only-');
  const copy = path.join(dir, 'core.mts');
  fs.writeFileSync(copy, stubbedSource(CORE_ENTRY));
  const factory = (await import(pathToFileURL(copy).href)).default;
  factory(host);
}

describe('the card and design registrations are their own entry (S4)', () => {
  test('the core declares none of the group, and the entry declares all of it', () => {
    const core = fs.readFileSync(CORE_ENTRY, 'utf8');
    const entry = fs.readFileSync(CARDS_ENTRY, 'utf8');
    for (const name of CARDS_NAMES) {
      assert.equal(core.includes(name), false, `the core declares no ${name}`);
      assert.ok(entry.includes(name), `extensions/cards.ts declares ${name}`);
    }
    // One registration per design and per page: the count is what a second, drifting wire would break.
    assert.equal(entry.split('design.registerBashDesign(').length - 1, 1, 'one bash activity design');
    assert.equal(entry.split('design.registerDiffDesign(').length - 1, 1, 'one colour design for the file line');
    assert.equal(entry.split('registerCardMessageDesign(').length - 1, 1, 'one Card message line');
    assert.equal(entry.split('moduleRowsProvider(').length - 1, 1, 'one Tools page');
    assert.equal(entry.split('alertRowsProvider(').length - 1, 1, 'one Alert page');
    // The highlighter facade both designs paint through is a process-wide seam, and each entry reads it
    // through its OWN copy: the core keeps the one its file card hands in, and a module of one entry
    // cannot reach the other's scope.
    assert.ok(entry.includes('function cardsDiffDesignSeamFacade('), 'the entry reads the seam through its own copy');
    assert.equal(core.includes('cardsDiffDesignSeamFacade'), false, 'and the core never names that copy');
    assert.ok(core.includes('function diffDesignSeamFacade('), 'the core keeps the file card\u2019s facade');
    // The one repaint `/identity` asks for is decided by the prompt card, so the seam moves with it.
    assert.ok(entry.includes('setPromptRepaint(requestPromptCardRepaintNow);'), 'the prompt card decides what a repaint is');
    assert.equal(core.includes('setPromptRepaint'), false, 'and the core no longer fills that seam');
    // The entry gates on the published slot itself, and imports the package's own publication so its gate
    // answers the same way whatever order Pi loaded the entries in — and no design or page is registered
    // for a host that published nothing.
    assert.ok(entry.includes('import "../lib/shell-api/api.ts";'), 'the entry publishes the slot it gates on at module load');
    assert.ok(entry.includes('if (issuesSidebarShellApi() === null) return;'), 'and registers nothing without a compatible published object');
    // The pages are read at registration, never from a row's callback: the first lib read purges this
    // load's lib subtree from the require cache, and a first read from a paint would purge mid-session.
    assert.ok(entry.includes('cardsLib("modules.js");'), 'the load\u2019s first lib read is at registration');
  });

  test('the composed package still offers the three designs, both pages and the prompt card\u2019s seam', async () => {
    const shellApi = defaultShellApi();
    shellApi.api.VERSION = '0.9.0';
    const previous = globalThis[SHELL_SLOT];
    globalThis[SHELL_SLOT] = shellApi.api;
    try {
      await loadExtension({});
      assert.deepEqual(designLines(shellApi),
        [['message', 'odd-worktree.chat', 'chat'], ['tool', 'odd-worktree.bash-activity', 'activity'], ['file', 'odd-worktree.file', 'color']],
        'one design per Card line, once each, in the order the monolith registered them');
      assert.deepEqual(pageIds(shellApi), ['odd-worktree.alert.peak', 'odd-worktree.tools'],
        'the Tools page and the Alert page arrive from the same load');
    } finally {
      globalThis[SHELL_SLOT] = previous;
    }
    // The prompt card has no shell API surface, so what a load must still offer is the module seam its own
    // suite drives end to end (tests/cards/user-prompt-card.test.ts). Read through the loader's own copy of
    // the composed package, which is the module the host would receive.
    const dir = scratch('odd-cards-composed-');
    const copy = path.join(dir, 'composed.mts');
    fs.writeFileSync(copy, stubbedSource());
    const namespace = await import(pathToFileURL(copy).href);
    assert.equal(typeof namespace.setUserPromptCardHostLoader, 'function',
      'the prompt card\u2019s deferred-install seam is exported, so the card is still installable');
  });

  // The other half of the same claim: the surfaces are the ENTRY's. With the entry out of the load —
  // which is what Pi does when it is not there — the core registers no design on any `Cards` line and no
  // page at all, and it fills no repaint seam.
  test('with the entry absent the core registers none of the group', async () => {
    const previous = globalThis[SHELL_SLOT];
    const shellApi = defaultShellApi();
    shellApi.api.VERSION = '0.9.0';
    globalThis[SHELL_SLOT] = shellApi.api;
    const { promptRepaintSeam } = require('../../lib/extension-support/prompt-repaint.ts');
    const before = promptRepaintSeam().request;
    try {
      await loadCoreAlone({
        registerCommand: () => {},
        registerShortcut: () => {},
        registerTool: () => {},
        registerToolRenderer: () => {},
        registerMessageRenderer: () => {},
        registerEntryRenderer: () => {},
        appendEntry: () => {},
        sendMessage: () => {},
        registerProvider: () => {},
        events: { emit: () => true, on: () => {}, off: () => {} },
        on: () => {},
      });
      assert.deepEqual(designLines(shellApi), [],
        'no design of any line without the entry: the activity, colour and message lines are its registrations');
      assert.deepEqual(pageIds(shellApi), [], 'and neither the Tools page nor the Alert page');
      assert.equal(promptRepaintSeam().request, before,
        'and the repaint seam is left as it was: what a repaint is belongs to the prompt card');
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
  });
});

// ---- the worktree group is its own entry ----
//
// S4: the two agent tools, the resolution behind them and the two refusals leave the monolith. What the
// core keeps is the POSITION of `tool_call` — ONE observation, registered before every other entry's
// pieces, because the guards must refuse before anything else decides — and Pi loads entries in
// `readdirSync` order with separate module instances, so a handler of the group's own could not promise
// that place. The checkout lifecycle has TWO callers: the two tools and the `/warp` panel's own create
// and delete. A module of one entry cannot reach another's scope, so the front both run is `lib/`'s —
// `lib/worktree/worktree-create-front.ts` and `lib/worktree/worktree-close-front.ts`, moved out of the
// core verbatim. These cases pin the split: the core declares none of the group, the entry and its two
// fronts declare all of it, the composed package offers the same two tools and the same refusals in the
// same order, and the core alone offers neither.
const WORKTREE_ENTRY = path.join(ROOT, 'extensions', 'worktree.ts');
const CREATE_FRONT = path.join(ROOT, 'lib', 'worktree', 'worktree-create-front.ts');
const CLOSE_FRONT = path.join(ROOT, 'lib', 'worktree', 'worktree-close-front.ts');

// What the ENTRY declares: the two tool definitions, their two handlers, the renderers they carry and
// the two refusals — the surface `Worktrees+` gates.
const WORKTREE_ENTRY_NAMES = [
  'executePortedWorktreeCreate',
  'executePortedWorktreeList',
  'worktreeCreateTool',
  'worktreeListTool',
  'worktreeToolRenderers',
  'guardWorktreeBashCall',
  'guardWorktreeWriteCall',
  'WRITE_GUARD_TOOLS',
];
// What each front declares: the create the panel and the tool both run, and the close both remove with.
const CREATE_FRONT_NAMES = ['executeWorktreeCreate', 'runPortedWorktreeCreate', 'planPortedWorktreeSetup', 'planPortedWorktreeCodegraph', 'resolveCreateBase', 'panelChangesSelection'];
const CLOSE_FRONT_NAMES = ['executeWorktreeClose', 'resolveCheckoutByName', 'principalForName', 'checkoutSessionGuard', 'liveIdentities', 'warpDeleteIdentity'];

// The docs the two fronts read their lib neighbours with: a plain relative `require`, because a lib
// module may not reach the entry-side seam.
const frontRequiresLib = (source) => /libRequire\s*\(/.test(source) === false;

// The observation the core keeps for the guards' pieces: one per shared event, found by the call the
// core's own handler makes, never by the name of a function another entry declares.
const worktreePositions = (hooks) => hooks
  .filter(([event, handler]) => event === 'tool_call' && handler.toString().includes('runWorktreePieces'))
  .map(([event]) => event);

// `git worktree add` is refused from the command TEXT alone, in any cwd and with nothing on disk, so a
// case can prove the composed chain still refuses through the one observation the core keeps.
const WORKTREE_ADD = '`git worktree add` did not run: create the ODD\'s checkout with `worktree_create`.';
const addInvocation = { toolName: 'bash', input: { command: 'git worktree add ../odd-b' } };

// The host's own round trip over a composed load: every `tool_call` handler in turn, the first answer
// being the answer the host sees.
async function callToolThrough(hooks, event, cwd) {
  for (const [name, handler] of hooks) {
    if (name !== 'tool_call') continue;
    const answer = await handler(event, { cwd });
    if (answer !== undefined) return answer;
  }
  return undefined;
}

// A name a module DECLARES: the core still calls the fronts' functions by name (that is how its own
// `/warp` reaches them), so the claim of the split is that the declarations left, not the mentions.
const declares = (source, name) => new RegExp(`(?:^|\\n)\\s*(?:async\\s+)?(?:function|const|let|var)\\s+${name}\\b`).test(source);

describe('the worktree group is its own entry (S4)', () => {
  test('the core declares none of the group, and the entry and its two fronts declare all of it', () => {
    const core = fs.readFileSync(CORE_ENTRY, 'utf8');
    const entry = fs.readFileSync(WORKTREE_ENTRY, 'utf8');
    const create = fs.readFileSync(CREATE_FRONT, 'utf8');
    const close = fs.readFileSync(CLOSE_FRONT, 'utf8');
    for (const name of WORKTREE_ENTRY_NAMES) {
      assert.equal(declares(core, name), false, `the core declares no ${name}`);
      assert.ok(entry.includes(name), `extensions/worktree.ts declares ${name}`);
    }
    for (const name of CREATE_FRONT_NAMES) {
      assert.equal(declares(core, name), false, `the core declares no ${name}`);
      assert.ok(create.includes(name), `lib/worktree/worktree-create-front.ts declares ${name}`);
    }
    for (const name of CLOSE_FRONT_NAMES) {
      assert.equal(declares(core, name), false, `the core declares no ${name}`);
      assert.ok(close.includes(name), `lib/worktree/worktree-close-front.ts declares ${name}`);
    }
    // The POSITION is the core's, and it is the whole of what it keeps: one observation, which runs the
    // pieces the entry registers in priority order.
    assert.ok(core.includes('runWorktreePieces("tool_call"'), 'the core keeps the tool_call position for the two refusals');
    // The entry registers the two tools and two pieces, reads its lib modules at registration, and
    // registers no host observation of its own: a second `pi.on` would be a position Pi could load
    // anywhere, and the guards must refuse before any other entry's pieces.
    assert.equal(entry.split('pi.registerTool(worktreeCreateTool)').length - 1, 1, 'the entry registers worktree_create once');
    assert.equal(entry.split('pi.registerTool(worktreeListTool)').length - 1, 1, 'and worktree_list once');
    assert.equal(entry.split("registerPiece('odd-worktree/worktree/tool_call'").length - 1, 2,
      'the bash refusal and the write refusal are pieces of the core\u2019s one observation');
    assert.equal(/pi\.on\("tool_call"/.test(entry), false, 'the entry registers no `tool_call` observation of its own');
    assert.equal(entry.split('pi.on("session_start"').length - 1, 1,
      'the one host event it does own is the startup discovery scan, which nobody else\u2019s answer depends on');
    // The order of the two refusals is the order the monolith registered them in: the destructive command
    // first, the write second, so a call that would break both shows the command refusal.
    const bashAt = entry.indexOf("id: 'worktree-bash-guard'");
    const writeAt = entry.indexOf("id: 'worktree-write-guard'");
    assert.ok(bashAt > 0 && writeAt > bashAt, 'the bash refusal is registered before the write refusal');
    // The fronts carry moved code, not an entry-side reach: no `libRequire` in either.
    assert.ok(frontRequiresLib(create), 'the create front reaches its lib neighbours with a relative require');
    assert.ok(frontRequiresLib(close), 'and so does the close front');
  });

  test('the composed package offers the same two tools and the same refusals, from one position', async () => {
    const { tools, hooks } = await loadExtension({});
    for (const name of ['worktree_create', 'worktree_list']) {
      assert.equal(typeof (tools.get(name) || {}).execute, 'function', `${name} is registered, and it is the worktree handler`);
      assert.equal(tools.get(name).renderShell, 'self', `${name} still frames its own card`);
    }
    assert.deepEqual(worktreePositions(hooks), ['tool_call'],
      'the core keeps one observation for the two refusals, and the entry adds none of its own');
    // The pieces the entry contributed, in the order they run: the command refusal first.
    const { piecesOf } = require('../../lib/extension-support/process-slot.ts');
    assert.deepEqual(piecesOf('odd-worktree/worktree/tool_call').map((piece) => [piece.id, piece.priority]),
      [['worktree-bash-guard', 10], ['worktree-write-guard', 20]],
      'the one channel holds both refusals, in the monolith\u2019s order');
    // And the refusal itself, through the composed chain: the same sentence, from the same text rule.
    assert.deepEqual(await callToolThrough(hooks, addInvocation, ROOT), { block: true, reason: WORKTREE_ADD },
      'the composed package still refuses `git worktree add` with the worktree sentence');
    assert.equal(await callToolThrough(hooks, { toolName: 'bash', input: { command: 'git status' } }, ROOT), undefined,
      'and lets an ordinary command through');
  });

  // The other half of the same claim: the group is the ENTRY's. With the entry out of the load — which is
  // what Pi does when it is not there — the core still holds the position a later load lands in, and
  // registers neither tool and no refusal of its own.
  test('with the entry absent the core registers neither tool and adds no refusal', async () => {
    // The channel is process-wide and outlives the load that filled it, so what this case can claim is
    // no ADDITION: the pieces an earlier load registered are still there, and this load adds none.
    const { piecesOf } = require('../../lib/extension-support/process-slot.ts');
    const channel = 'odd-worktree/worktree/tool_call';
    const before = piecesOf(channel).map((piece) => [piece.id, piece.priority]);
    assert.ok(before.length > 0, 'an earlier load in this process registered the two refusals');
    const previous = globalThis[SHELL_SLOT];
    installDefaultShellApi();
    const tools = new Map();
    const hooks = [];
    const dir = scratch('odd-worktree-core-only-');
    try {
      const copy = path.join(dir, 'core.mts');
      fs.writeFileSync(copy, stubbedSource(CORE_ENTRY));
      const factory = (await import(pathToFileURL(copy).href)).default;
      factory({
        registerCommand: () => {},
        registerShortcut: () => {},
        registerTool: (tool) => tools.set(tool.name, tool),
        registerToolRenderer: () => {},
        registerMessageRenderer: () => {},
        registerEntryRenderer: () => {},
        appendEntry: () => {},
        sendMessage: () => {},
        registerProvider: () => {},
        events: { emit: () => true, on: () => {}, off: () => {} },
        on: (event, handler) => hooks.push([event, handler]),
      });
      assert.deepEqual([...tools.keys()].sort(), [], 'neither worktree tool without the entry');
      assert.deepEqual(worktreePositions(hooks), ['tool_call'],
        'the position stays, so the entry lands where the monolith ran it whenever the host loads it');
      // The core registers no refusal of its own: the channel it asks holds what an earlier load in
      // this process left there, and this load added nothing to it.
      assert.deepEqual(piecesOf(channel).map((piece) => [piece.id, piece.priority]), before,
        'and it registers no refusal of its own: every piece on the channel is the entry\u2019s');
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
  });
});

// ---- the warp group is its own entry ----
//
// `/warp` moves the SESSION, and everything it needs for that leaves the monolith together: the
// handoff token and the queue that re-dispatches it, the busy state it waits for, the pending-changes
// question, `performWorktreeWarp`, the selector and the create panel, the delete confirmation, and the
// queued line's own entry renderer. What the core keeps is the POSITION of the two moments the group
// shares with another surface — `turn_end`, where the issues rail already re-syncs, and
// `session_shutdown`, where the session's own state is torn down — beside the one host API the queue
// dispatches through, which is `lib/extension-support/warp-handoff.ts`.
const WARP_ENTRY = path.join(ROOT, 'extensions', 'warp.ts');

// What the ENTRY declares: the move, the token it is queued as, the queue and its row, the question,
// the selector, the create and the delete.
const WARP_ENTRY_NAMES = [
  'performWorktreeWarp',
  'executeWorktreeWarp',
  'registerWarpCommand',
  'registerWarpMessageRenderer',
  'registerWarpQueueEntryRenderer',
  'runWarpSelectorLoop',
  'warpCreateAndEnter',
  'warpDeleteCheckout',
  'prepareWarpHandoff',
  'decodeWarpHandoff',
  'dispatchWarpHandoff',
  'warpPendingGate',
  'warpQueuePending',
  'warpNoteToolExecution',
  'forgetPendingWarp',
  'forgetInFlightWarpTools',
  'askWarpDirtyChoice',
  'setWarpDirtyAsker',
  'warpOfferedCheckouts',
  'warpSteeringPainter',
  'warpAppendQueueEntry',
  'noteWarpDiscovery',
  'warpDiscoveryCache',
];

// The checkout LIFECYCLE the warp runs is `lib/worktree/`'s, reached by name: the entry holds no copy
// of what the two agent tools run, and the two fronts are called where they sit.
const WARP_FRONTS = ['worktreeCreateFront', 'worktreeCloseFront'];
const WARP_LIFECYCLE_NAMES = ['executeWorktreeCreate', 'executeWorktreeClose', 'runPortedWorktreeCreate', 'checkoutSessionGuard'];

// The position the core keeps for one shared event, found by the call the core's own handler makes —
// never by the name of a function another entry declares.
const warpPositions = (hooks, event) => hooks
  .filter(([name, handler]) => name === event && handler.toString().includes('runWarpPieces'))
  .map(([name]) => name);

// The core alone, as the host would run it with the warp entry absent: the fake host carries every
// member this package registers through, and what came back is what the host received.
async function loadCoreWithoutWarp() {
  const commands = new Map();
  const tools = new Map();
  const messageRenderers = new Map();
  const entryRenderers = new Map();
  const hooks = [];
  const copy = path.join(scratch('odd-warp-core-only-'), 'core.mts');
  fs.writeFileSync(copy, stubbedSource(CORE_ENTRY));
  const factory = (await import(pathToFileURL(copy).href)).default;
  factory({
    registerCommand: (name, handler) => { commands.set(name, handler); },
    registerShortcut: () => {},
    registerTool: (tool) => { tools.set(tool.name, tool); },
    registerToolRenderer: () => {},
    registerMessageRenderer: (type, renderer) => { messageRenderers.set(type, renderer); },
    registerEntryRenderer: (type, renderer) => { entryRenderers.set(type, renderer); },
    appendEntry: () => {},
    sendMessage: () => {},
    registerProvider: () => {},
    events: { emit: () => true, on: () => {}, off: () => {} },
    on: (event, handler) => { hooks.push([event, handler]); },
  });
  return { commands, tools, messageRenderers, entryRenderers, hooks };
}

describe('the warp group is its own entry (S4)', () => {
  test('the core declares none of the group, and the entry declares all of it', () => {
    const core = fs.readFileSync(CORE_ENTRY, 'utf8');
    const entry = fs.readFileSync(WARP_ENTRY, 'utf8');
    for (const name of WARP_ENTRY_NAMES) {
      assert.equal(declares(core, name), false, `the core declares no ${name}`);
      assert.ok(entry.includes(name), `extensions/warp.ts declares ${name}`);
    }
    for (const name of WARP_LIFECYCLE_NAMES) {
      assert.equal(declares(entry, name), false, `the entry holds no copy of ${name}`);
    }
    for (const name of WARP_FRONTS) {
      assert.ok(entry.includes(`${name}()`), `the entry reaches the checkout lifecycle through ${name}()`);
    }
    // The POSITIONS are the core's and they are the whole of what it keeps: one `runWarpPieces` call per
    // event the group shares with another surface. A handler of the entry's own could not promise the
    // place it has to land in, because Pi loads entries in `readdirSync` order.
    assert.equal(declares(core, 'runWarpPieces'), true, 'the core runs the pieces in its own positions');
    assert.ok(core.includes('runWarpPieces("turn_end"'), 'the turn boundary keeps the core\u2019s turn_end position');
    assert.ok(core.includes('runWarpPieces("session_shutdown"'), 'and the teardown the core\u2019s shutdown position');
    // The entry registers the surfaces and the pieces, and NO observation of either shared event.
    assert.equal(entry.split('pi.registerCommand("warp"').length - 1, 1, 'the entry registers /warp once');
    assert.equal(entry.split('pi.registerMessageRenderer("worktree-warp"').length - 1, 1,
      'and the one visible confirmation, the warp card, once');
    assert.equal(entry.split('pi.registerEntryRenderer(WARP_QUEUE_ENTRY_TYPE').length - 1, 1,
      'and the durable queued line\u2019s renderer once');
    assert.equal(entry.split('registerPiece("odd-worktree/warp/turn_end"').length - 1, 1,
      'the turn boundary is a piece of the core\u2019s `turn_end` observation');
    assert.equal(entry.split('registerPiece("odd-worktree/warp/session_shutdown"').length - 1, 1,
      'and the teardown a piece of the core\u2019s shutdown');
    assert.equal(/pi\.on\("turn_end"/.test(entry), false, 'the entry registers no `turn_end` observation of its own');
    assert.equal(/pi\.on\("session_shutdown"/.test(entry), false, 'and no shutdown of its own');
    // The one host API two entries share travels through the slot the core no longer holds: the queue
    // re-dispatches `/warp` through the host that registered the surface, and that is the entry.
    assert.equal(entry.split('setWarpHandoffHost(pi)').length - 1, 1, 'the entry hands the host to the queue');
    assert.equal(core.includes('setWarpHandoffHost'), false, 'and the core hands it nothing');
  });

  test('the composed package offers the same warp surface, from the core\u2019s positions', async () => {
    const loaded = await loadExtension({});
    assert.ok(loaded.commands.has('warp'), 'one /warp command');
    assert.equal(typeof loaded.commands.get('warp').handler, 'function', 'and it is the warp handler');
    assert.deepEqual([...loaded.tools.keys()].filter((name) => /warp/i.test(name)), [],
      'no agent surface moves the session: the command is the only front');
    assert.ok(loaded.messageRenderers.has('worktree-warp'), 'the one visible confirmation is still the warp card');
    assert.deepEqual([...loaded.entryRenderers.keys()].filter((type) => /warp/i.test(type)), ['odd-worktree-warp-queue'],
      'the durable queued line keeps its own renderer, and nothing else of the warp is an entry');
    // The pieces the entry contributes, and the positions the core asks them in.
    const { piecesOf } = require('../../lib/extension-support/process-slot.ts');
    assert.deepEqual(piecesOf('odd-worktree/warp/turn_end').map((piece) => [piece.id, piece.priority]),
      [['warp-turn-boundary', 10]], 'the turn boundary is one piece of the core\u2019s turn_end');
    assert.deepEqual(piecesOf('odd-worktree/warp/session_shutdown').map((piece) => [piece.id, piece.priority]),
      [['warp-session-teardown', 10]], 'and the teardown one piece of its shutdown');
    assert.deepEqual(warpPositions(loaded.hooks, 'turn_end'), ['turn_end'],
      'the core keeps one turn_end observation for it, beside the issues rail\u2019s own work');
    assert.deepEqual(warpPositions(loaded.hooks, 'session_shutdown'), ['session_shutdown'],
      'and one shutdown observation, in the boundary that tears the session down');
    // The moments nobody else answers are the entry\u2019s own registrations on the host.
    assert.equal(loaded.hooks.filter(([name]) => name === 'agent_settled').length, 1,
      'the settle tick is one observation, the entry\u2019s own');
    assert.equal(loaded.hooks.filter(([name]) => name === 'tool_execution_start').length, 1,
      'the in-flight tool counter is fed by one observation, the entry\u2019s own');
    assert.equal(loaded.hooks.filter(([name]) => name === 'tool_execution_end').length, 1, 'and closed by one');
    // The host the queue re-dispatches through is this load\u2019s: it crossed the entry boundary through
    // the slot, not through a module variable one entry cannot read from another.
    const { warpHandoffHost } = require('../../lib/extension-support/warp-handoff.ts');
    assert.equal(warpHandoffHost(), loaded.host, 'the queue re-dispatches through the host that registered the surface');
  });

  // The other half of the same claim: the group is the ENTRY's. With the entry out of the load — which
  // is what Pi does when it is not there — the core still holds both positions a later load lands in,
  // and registers no warp surface and no warp observation of its own.
  test('with the entry absent the core registers nothing of the warp, and keeps its two positions', async () => {
    // The channel is process-wide and outlives the load that filled it, so what this case can claim is
    // no ADDITION: the pieces an earlier load registered are still there, and this load adds none.
    const { piecesOf } = require('../../lib/extension-support/process-slot.ts');
    const channel = (name) => piecesOf(`odd-worktree/warp/${name}`).map((piece) => [piece.id, piece.priority]);
    const before = { turn: channel('turn_end'), shutdown: channel('session_shutdown') };
    assert.deepEqual(before.turn, [['warp-turn-boundary', 10]], 'an earlier load in this process registered the turn boundary');
    const previous = globalThis[SHELL_SLOT];
    installDefaultShellApi();
    try {
      const core = await loadCoreWithoutWarp();
      assert.equal(core.commands.has('warp'), false, 'no /warp without the entry');
      assert.equal(core.messageRenderers.has('worktree-warp'), false, 'and no warp card');
      assert.equal(core.entryRenderers.has('odd-worktree-warp-queue'), false, 'and no queued-line renderer');
      assert.equal(core.hooks.some(([name]) => name === 'agent_settled'), false, 'and no settle tick');
      assert.equal(core.hooks.some(([name]) => name === 'tool_execution_start'), false, 'and no tool counter');
      assert.equal(core.hooks.some(([name]) => name === 'tool_execution_end'), false, 'and nothing closing it');
      assert.deepEqual(warpPositions(core.hooks, 'turn_end'), ['turn_end'],
        'the turn_end position stays, so the entry lands where the monolith ran it whenever the host loads it');
      assert.deepEqual(warpPositions(core.hooks, 'session_shutdown'), ['session_shutdown'],
        'and so does the shutdown position');
      assert.deepEqual({ turn: channel('turn_end'), shutdown: channel('session_shutdown') }, before,
        'and it registers no piece of its own: every piece on the channels is the entry\u2019s');
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
  });
});

// ---- the ODD group is its own entry ----
//
// S4: `/odd` with its two-pane viewer, the ODD rail and the session's ODD attribution leave the monolith
// together, because they are one session's odd state: the attribution records what the session wrote or
// edited, the rail draws the documents that session is ASSOCIATED with, and the viewer is the one way
// into a document. What the core keeps is the POSITION of the two moments the group shares with another
// surface — `session_start`, where the GITHUB section is rebound and the previous checkout's cache is
// cut, and `session_shutdown`, where the whole session's state is torn down — because Pi loads entries in
// `readdirSync` order with separate module instances, so a handler of the group's own could not promise
// that place. The `tool_result` that registers a touch and the `message_end` that follows a subagent's
// report are nobody else's, and the entry registers those itself.
//
// The odd state a second entry reads is `lib/extension-support/odd-session.ts`'s: the record, the
// association Set and the rail's refresh request, all on one process-wide slot. The core names none of
// them any more; the entry reads them off the slot and re-exports the three the suites read.
const ODD_ENTRY = path.join(ROOT, 'extensions', 'odd.ts');

// What the ENTRY declares: the viewer and the command, the rail with its register/dispatch/refresh, and
// the attribution with the models it reads.
const ODD_ENTRY_NAMES = [
  'executeOdd',
  'registerOddCommand',
  'registerOddRail',
  'mountOddRail',
  'teardownOddRail',
  'loadOddRailRows',
  'dispatchOddRailOpen',
  'refreshOddRailNow',
  'invalidateOddRail',
  'noteOddSessionTouch',
  'restoreOddSession',
  'syncOddAssociation',
  'applyOddAssociation',
  'createOddSession',
  'oddAssociated',
  'oddDocsFor',
  'oddListingFor',
  'oddMenuListing',
  'oddGroupsFor',
  'oddPrincipalRootAsync',
  'oddMainCheckoutOf',
  'oddTargetRequest',
  'oddTaskDocument',
  'runOddFallback',
  'filesSessionWorktreeRoots',
];

// The positions the core keeps for the two moments, found by the call the core's own handler makes —
// never by the name of a function another entry declares.
const oddPositions = (hooks, event) => hooks
  .filter(([name, handler]) => name === event && handler.toString().includes('runOddPieces'))
  .map(([name]) => name);

// The rail's id, as the section names itself on the published object.
const ODD_RAIL_ID = 'odd-worktree.odd-rail';

describe('the ODD group is its own entry (S4)', () => {
  test('the core declares none of the group, and the entry declares all of it', () => {
    const core = fs.readFileSync(CORE_ENTRY, 'utf8');
    const entry = fs.readFileSync(ODD_ENTRY, 'utf8');
    for (const name of ODD_ENTRY_NAMES) {
      assert.equal(declares(core, name), false, `the core declares no ${name}`);
      assert.ok(entry.includes(name), `extensions/odd.ts declares ${name}`);
    }
    // The odd state a second entry reads is the SLOT's, and the core names none of it any more: the
    // record, the association and the refresh cross entry boundaries only there.
    assert.equal(core.includes('extension-support/odd-session.ts'), false, 'the core reads none of the ODD session slot');
    assert.ok(entry.includes('from "../lib/extension-support/odd-session.ts"'), 'and the entry reads all of it there');
    // The POSITIONS are the core's, and they are the whole of what it keeps: one observation per shared
    // event, which runs the pieces the entry registers.
    assert.ok(core.includes('runOddPieces("session_start"'), 'the core keeps the session_start position for the resume boundary');
    assert.ok(core.includes('runOddPieces("session_shutdown"'), 'and the shutdown position for the teardown');
    // The entry registers the surfaces, the two pieces and no observation of either shared event: a
    // second `pi.on` would be a position Pi could load anywhere.
    assert.equal(entry.split('pi.registerCommand("odd"').length - 1, 1, 'the entry registers /odd once');
    assert.equal(entry.split('registerPiece("odd-worktree/odd/session_start"').length - 1, 1,
      'the resume boundary and the section rebind are ONE piece of the core\u2019s session_start');
    assert.equal(entry.split('registerPiece("odd-worktree/odd/session_shutdown"').length - 1, 1,
      'and the teardown one piece of its shutdown');
    assert.equal(/pi\.on\("session_start"/.test(entry), false, 'the entry registers no session_start of its own');
    assert.equal(/pi\.on\("session_shutdown"/.test(entry), false, 'and no shutdown of its own');
    // The two events nobody else answers are the entry's, and each is ONE observation.
    assert.equal(entry.split('pi.on("tool_result"').length - 1, 1, 'one tool_result observation records a touch');
    assert.equal(entry.split('pi.on("message_end"').length - 1, 1, 'and one message_end follows a subagent report');
    assert.equal(core.includes('noteOddSessionTouch'), false, 'the core records no touch of its own');
    assert.equal(core.includes('"message_end"'), false, 'and registers nothing for message_end');
    // The entry gates on the published slot itself, and imports the package's own publication so its gate
    // answers the same way whatever order Pi loaded the entries in.
    assert.ok(entry.includes('import "../lib/shell-api/api.ts";'), 'the entry publishes the slot it gates on at module load');
    assert.ok(entry.includes('if (issuesSidebarShellApi() === null) return;'), 'and registers nothing without a compatible published object');
    // The three names the suites read off the composed package are the entry's now, exactly as the
    // monolith exported them, and the core's own export list no longer names one.
    assert.ok(entry.includes('export { setOddTuiLoader, oddSession, oddAssociated, setOddSessionRefresh };'),
      'the record, its association, the refresh the section binds and the TUI seam are exported');
    const coreExports = /export \{([^}]*)\};/.exec(core)[1].split(',').map((name) => name.trim());
    for (const name of ['setOddTuiLoader', 'oddSession', 'oddAssociated', 'setOddSessionRefresh']) {
      assert.equal(coreExports.includes(name), false, `the core no longer exports ${name}`);
    }
  });

  test('the composed package offers the same /odd, the same rail and the same association', async () => {
    const shellApi = defaultShellApi();
    const previous = globalThis[SHELL_SLOT];
    globalThis[SHELL_SLOT] = shellApi.api;
    try {
      const loaded = await loadExtension({ gh: false });
      assert.ok(loaded.commands.has('odd'), 'one /odd command');
      assert.equal(typeof loaded.commands.get('odd').handler, 'function', 'and it is the ODD viewer\u2019s handler');
      const rail = shellApi.sections.find((section) => section && section.id === ODD_RAIL_ID);
      assert.ok(rail, 'the ODD section is still registered on the published object');
      assert.equal(rail.title, 'ODD', 'under the title it always had');
      assert.deepEqual(rail.placement, { after: 'agents' }, 'and in the place it always had');
      assert.equal(typeof rail.lines, 'function', 'the section draws its rows from its own read');
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
    // The attribution, through the composed module the host would receive: what a session wrote and what
    // a resumed session already had are the SAME record and the SAME association the rail filters by.
    process.env.GENTLE_WORKTREE_LIB_DIR = LIB_DIR;
    const copy = path.join(scratch('odd-group-composed-'), 'composed.mts');
    fs.writeFileSync(copy, stubbedSource());
    const namespace = await import(pathToFileURL(copy).href);
    const hooks = [];
    const entries = [];
    namespace.default({
      registerCommand: () => {},
      registerShortcut: () => {},
      registerTool: () => {},
      registerToolRenderer: () => {},
      registerMessageRenderer: () => {},
      registerEntryRenderer: () => {},
      appendEntry: (customType, data) => { entries.push({ customType, data }); },
      sendMessage: () => {},
      registerProvider: () => {},
      events: { emit: () => true, on: () => {}, off: () => {} },
      on: (event, handler) => { hooks.push([event, handler]); },
    });
    assert.ok(namespace.oddSession, 'the record exists once the package loaded');
    assert.equal(typeof namespace.setOddSessionRefresh, 'function', 'the refresh the section binds is the module\u2019s');
    assert.equal(typeof namespace.setOddTuiLoader, 'function', 'and the TUI seam the viewer resolves through');
    // A resumed session: the branch holds a write on `alpha`, so the association carries it back.
    const cwd = '/odd-group/checkout';
    const tasks = path.join(cwd, 'odd', 'tasks');
    const write = (id, name) => [
      {
        type: 'message',
        id: `call-${id}`,
        parentId: null,
        message: { role: 'assistant', content: [{ type: 'toolCall', id, name: 'write', arguments: { path: path.join(tasks, `${name}.md`) } }] },
      },
      {
        type: 'message',
        id: `result-${id}`,
        parentId: `call-${id}`,
        message: { role: 'toolResult', toolCallId: id, toolName: 'write', isError: false, content: [] },
      },
    ];
    const branch = write('a', 'alpha');
    const ctx: any = {
      cwd,
      hasUI: false,
      ui: { notify: () => {}, setWidget: () => {} },
      sessionManager: {
        getSessionId: () => 'session-1',
        getBranch: () => branch,
        getEntries: () => branch,
      },
    };
    for (const [name, handler] of hooks) if (name === 'session_start') await handler({}, ctx);
    assert.deepEqual([...namespace.oddAssociated], ['alpha'],
      'the association a resumed session restores is the slot\u2019s live Set, which the rail reads');
    for (const [name, handler] of hooks) {
      if (name === 'tool_result') await handler({ toolName: 'write', isError: false, input: { path: path.join(tasks, 'beta.md') } }, ctx);
    }
    assert.deepEqual(namespace.oddSession.touched().map((touch) => touch.name), ['beta'],
      'a finished write on an odd/tasks document is THIS session\u2019s touch, one tool_result observation later');
    assert.deepEqual([...namespace.oddAssociated].sort(), ['alpha', 'beta'],
      'and the live record grows the same association the rail filters by');
    assert.deepEqual(entries.filter((entry) => entry.customType === 'odd-worktree.odd-touch').map((entry) => entry.data.path),
      [path.join(tasks, 'beta.md')], 'the touch is persisted as the one entry type the monolith wrote');
  });

  // The other half of the same claim: the group is the ENTRY's. With the entry out of the load — which is
  // what Pi does when it is not there — the core still holds both positions a later load lands in, and
  // registers no command, no section and no touch of its own.
  test('with the entry absent the core registers neither /odd, nor the rail, nor a touch', async () => {
    // The channels are process-wide and outlive the load that filled them, so what this case can claim is
    // no ADDITION: the pieces an earlier load registered are still there, and this load adds none.
    const { piecesOf } = require('../../lib/extension-support/process-slot.ts');
    const channel = (name) => piecesOf(`odd-worktree/odd/${name}`).map((piece) => [piece.id, piece.priority]);
    const before = { start: channel('session_start'), shutdown: channel('session_shutdown') };
    assert.deepEqual(before.start, [['odd-session-boundary', 10]], 'an earlier load in this process registered the resume boundary');
    const previous = globalThis[SHELL_SLOT];
    const shellApi = defaultShellApi();
    globalThis[SHELL_SLOT] = shellApi.api;
    const commands = new Map();
    const hooks = [];
    const entries = [];
    try {
      const copy = path.join(scratch('odd-group-core-only-'), 'core.mts');
      fs.writeFileSync(copy, stubbedSource(CORE_ENTRY));
      const factory = (await import(pathToFileURL(copy).href)).default;
      factory({
        registerCommand: (name, handler) => { commands.set(name, handler); },
        registerShortcut: () => {},
        registerTool: () => {},
        registerToolRenderer: () => {},
        registerMessageRenderer: () => {},
        registerEntryRenderer: () => {},
        appendEntry: (customType, data) => { entries.push({ customType, data }); },
        sendMessage: () => {},
        registerProvider: () => {},
        events: { emit: () => true, on: () => {}, off: () => {} },
        on: (event, handler) => { hooks.push([event, handler]); },
      });
      assert.equal(commands.has('odd'), false, 'no /odd without the entry');
      assert.deepEqual(shellApi.sections.filter((section) => section && section.id === ODD_RAIL_ID), [],
        'and no ODD section on the published object');
      assert.deepEqual(oddPositions(hooks, 'session_start'), ['session_start'],
        'the session_start position stays, so the entry lands where the monolith ran it whenever the host loads it');
      assert.deepEqual(oddPositions(hooks, 'session_shutdown'), ['session_shutdown'],
        'and so does the shutdown position');
      assert.deepEqual({ start: channel('session_start'), shutdown: channel('session_shutdown') }, before,
        'and it registers no piece of its own: every piece on the channels is the entry\u2019s');
      // A finished write on an `odd/tasks` document reaches the core's observations and records nothing:
      // the touch is the entry's, and a core alone has no record to write it to.
      for (const [name, handler] of hooks) {
        if (name === 'tool_result') await handler({ toolName: 'write', isError: false, input: { path: '/odd-group-core-only/checkout/odd/tasks/alpha.md' } }, { cwd: '/odd-group-core-only/checkout', ui: {} });
      }
      assert.deepEqual(entries.filter((entry) => entry.customType === 'odd-worktree.odd-touch'), [],
        'the core persists no touch of its own');
      assert.equal(hooks.some(([name]) => name === 'message_end'), false, 'and registers nothing for message_end');
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
  });
});

// ---- the issues and prs group is its own entry ----
//
// S4: `/issues` with its reader, `/prs` with its own, the GITHUB rail with the pull-request count and the
// `gh` gate that decides whether either command exists leave the monolith together, because they are one
// answer about one repository: the same gate, the same pinned identity, the same client and the same read
// cache. The `/issues` key goes with the command it opens. What the core keeps is the POSITION of each of
// the five moments the group shares with another surface — `session_start`, where the context every
// entry's read belongs to is remembered and the section is rebound; `session_shutdown`, the one boundary
// that ends a session's state; `turn_end` and `before_agent_start`, which keep the rail current only while
// it is drawn; and `tool_result`, where the forced refresh after a `bash` write must land ahead of the
// tasks captures — because Pi loads entries in `readdirSync` order with separate module instances, so a
// handler of the group's own could not promise any of those places. The entry registers no observation.
const ISSUES_ENTRY = path.join(ROOT, 'extensions', 'issues.ts');

// What the ENTRY declares: the two readers and their panels, the PRS rail store, the gate with its probe
// and its message, the section with its mount and teardown, the two dispatches, the refusal line and the
// key.
const ISSUES_ENTRY_NAMES = [
  'executeIssues',
  'openIssuesPanel',
  'registerIssuesCommand',
  'executePrs',
  'openPrsPanel',
  'registerPrsCommand',
  'loadIssuesSidebar',
  'loadIssuesRailPullRequests',
  'mountIssuesSidebar',
  'teardownIssuesSidebar',
  'registerIssuesSidebar',
  'dispatchIssuesPanel',
  'dispatchPrsPanel',
  'probeIssuesGate',
  'dispatchIssuesGate',
  'applyIssuesGateStatus',
  'issuesGateMessage',
  'prsGateMessage',
  'issuesGhCliMissing',
  'registerIssuesRefusalEntryRenderer',
  'issuesRefusalLine',
  'githubItemOpenInBrowser',
  'issuesOpenInBrowser',
  'prsOpenInBrowser',
  'issuesSidebarGeneration',
  'bindIssuesShortcut',
  'invalidateIssuesSidebarAssignment',
  'preloadIssuesSidebar',
  'forceIssuesSidebarRefreshForBash',
  'mergeRailIssues',
];

// The observations the core keeps for the group's pieces: one per shared event, found by the call the
// core's own handler makes, never by the name of a function another entry declares.
const issuesPositions = (hooks, event) => hooks
  .filter(([name, handler]) => name === event && handler.toString().includes('runIssuesPieces'))
  .map(([name]) => name);

// The rail's id and heading, as the section names itself on the published object.
const ISSUES_RAIL_ID = 'odd-worktree.issues';

// Every channel the entry contributes to, in the order the core asks them.
const ISSUES_CHANNELS = ['session_start', 'session_shutdown', 'turn_end', 'before_agent_start', 'tool_result'];

// The key the host receives for the panel, named by the description it carries.
const isIssuesKey = (shortcut) => /open the issues panel/i.test(String(shortcut && shortcut.options && shortcut.options.description));

describe('the issues and prs group is its own entry (S4)', () => {
  test('the core declares none of the group, and the entry declares all of it', () => {
    const core = fs.readFileSync(CORE_ENTRY, 'utf8');
    const entry = fs.readFileSync(ISSUES_ENTRY, 'utf8');
    for (const name of ISSUES_ENTRY_NAMES) {
      assert.equal(declares(core, name), false, `the core declares no ${name}`);
      assert.ok(entry.includes(name), `extensions/issues.ts declares ${name}`);
    }
    // The POSITIONS are the core's, and they are the whole of what it keeps: `runIssuesPieces` at the five
    // places the monolith ran the group's work.
    assert.equal(declares(core, 'runIssuesPieces'), true, 'the core runs the pieces in its own positions');
    for (const event of ISSUES_CHANNELS) {
      assert.ok(core.includes(`runIssuesPieces("${event}"`), `the core keeps the ${event} position`);
    }
    // The entry contributes a piece to each channel and registers no observation of its own: a second
    // `pi.on` would be a position Pi could load anywhere.
    for (const event of ISSUES_CHANNELS) {
      assert.equal(entry.split(`registerPiece("odd-worktree/issues/${event}"`).length - 1, 1,
        `the ${event} moment is ONE piece of the core\u2019s observation`);
    }
    assert.equal(/pi\.on\(/.test(entry), false, 'the entry registers no observation of its own');
    // One registration per surface the group owns, and each is a named step.
    assert.equal(entry.split('pi.registerCommand("issues"').length - 1, 1, 'the entry registers /issues once');
    assert.equal(entry.split('pi.registerCommand("prs"').length - 1, 1, 'and /prs once');
    assert.equal(entry.split('api.registerSection(').length - 1, 1, 'one section, the GITHUB rail');
    assert.equal(entry.split('pi.registerEntryRenderer(').length - 1, 1, 'one entry type, the refusal\u2019s visible line');
    // The rail's pull-request count is a SECOND READ of that one section, never a second section.
    assert.equal(entry.split('loadPullRequests:').length - 1, 1, 'the one section reads its pull requests');
    // Neither command depends on a worktree: `gh` is the only switch, and it is read ONCE, at registration.
    assert.equal(entry.split('const ISSUES_GH_CLI_ABSENT = ').length - 1, 1, 'the presence probe is one registration-time answer');
    assert.equal(entry.includes('readModules('), false, 'and no module switch gates the group');
    // The entry gates on the published slot itself, and imports the package's own publication so its gate
    // answers the same way whatever order Pi loaded the entries in.
    assert.ok(entry.includes('import "../lib/shell-api/api.ts";'), 'the entry publishes the slot it gates on at module load');
    assert.ok(entry.includes('if (issuesSidebarShellApi() === null) return;'), 'and registers nothing without a compatible published object');
    // The deferred work crosses on the two process-wide slots, never on a module variable the core could
    // not see: the gate is tracked startup work and the context is the one every entry's read belongs to.
    assert.ok(entry.includes('from "../lib/extension-support/startup-tasks.ts"'), 'the gate and the preload ride the startup slot');
    assert.ok(entry.includes('from "../lib/extension-support/session-context.ts"'), 'and the session context is the process-wide one');
    // The five names the suites read off the composed package are the entry's now, exactly as the monolith
    // exported them, and the core's own export list no longer names one.
    for (const name of ['setIssuesTuiLoader', 'dispatchIssuesPanel', 'issuesSidebarGeneration', 'issuesOpenInBrowser', 'awaitPendingStartupTasks']) {
      assert.ok(new RegExp(`export \\{[^}]*\\b${name}\\b`).test(entry), `extensions/issues.ts exports ${name}`);
      const coreExports = /export \{([^}]*)\};/.exec(core)[1].split(',').map((exported) => exported.trim());
      assert.equal(coreExports.includes(name), false, `the core no longer exports ${name}`);
    }
  });

  test('the composed package offers both commands, the rail, the gate and the sidebar exactly as before', async () => {
    const shellApi = defaultShellApi();
    const previous = globalThis[SHELL_SLOT];
    globalThis[SHELL_SLOT] = shellApi.api;
    const shortcuts = [];
    try {
      const loaded = await loadExtension({ registerShortcut: (key, options) => shortcuts.push({ key, options }) });
      assert.equal(typeof (loaded.commands.get('issues') || {}).handler, 'function', '/issues is registered, and it is the issues handler');
      assert.equal(typeof (loaded.commands.get('prs') || {}).handler, 'function', 'and /prs with its own');
      // The rail: ONE GITHUB section on the published object, under the heading and row label it always
      // had, drawing its rows from its own read.
      const rails = shellApi.sections.filter((section) => section && section.id === ISSUES_RAIL_ID);
      assert.equal(rails.length, 1, 'the GITHUB section is registered once');
      assert.equal(rails[0].title, 'GITHUB', 'under the title it always had');
      assert.equal(rails[0].rowLabel, 'github', 'and the row label the human named in customize');
      assert.deepEqual(rails[0].placement, 'end', 'where the shell API places it: after every native card');
      assert.equal(typeof rails[0].lines, 'function', 'the section draws its rows from its own read');
      assert.equal(typeof rails[0].meta, 'function', 'and its count from the same read');
      // The key the panel opens from, beside the picker's.
      assert.equal(shortcuts.filter(isIssuesKey).length, 1, 'the issues panel has exactly one key');
      // The refusal\u2019s one visible fallback line, and nothing else of the group, is an entry renderer.
      assert.deepEqual([...loaded.entryRenderers.keys()].filter((type) => /issues/.test(type)), ['odd-worktree-issues-refusal'],
        'the fallback line for a host that cannot dispatch keeps its own renderer');
      // The pieces the entry contributes, on the channels the core asks them.
      const { piecesOf } = require('../../lib/extension-support/process-slot.ts');
      for (const event of ISSUES_CHANNELS) {
        assert.deepEqual(piecesOf(`odd-worktree/issues/${event}`).map((piece) => [piece.id, piece.priority]).length, 1,
          `the ${event} channel holds ONE piece, the entry\u2019s`);
      }
      // The gate, through the surface a person sees: outside a repository the command refuses with the one
      // sentence every surface of this package says for that state, at info, and starts no `gh` child.
      const notices = [];
      const ctx = { cwd: os.tmpdir(), ui: { notify: (text, level) => notices.push([text, level]) } };
      await loaded.commands.get('issues').handler('', ctx);
      assert.deepEqual(notices, [[require('../../lib/extension-support/checkouts.ts').notGitRepositoryLine(os.tmpdir()), 'info']],
        'the gate refuses a directory outside a repository with the shared sentence');
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
  });

  // The other half of the same claim: the group is the ENTRY's. With the entry out of the load — which is
  // what Pi does when it is not there — the core keeps the five positions a later load lands in, and
  // registers neither command, nor the rail, nor the refusal line, nor a piece of its own.
  test('with the entry absent the core registers nothing of the group, and keeps its five positions', async () => {
    // The channels are process-wide and outlive the load that filled them, so what this case can claim is
    // no ADDITION: the pieces an earlier load registered are still there, and this load adds none.
    const { piecesOf } = require('../../lib/extension-support/process-slot.ts');
    const channel = (event) => piecesOf(`odd-worktree/issues/${event}`).map((piece) => [piece.id, piece.priority]);
    const before = Object.fromEntries(ISSUES_CHANNELS.map((event) => [event, channel(event)]));
    assert.deepEqual(before.session_start, [['issues-session-boundary', 10]], 'an earlier load in this process registered the session boundary');
    const previous = globalThis[SHELL_SLOT];
    const shellApi = defaultShellApi();
    globalThis[SHELL_SLOT] = shellApi.api;
    const commands = new Map();
    const entryRenderers = new Map();
    const shortcuts = [];
    const hooks = [];
    try {
      const copy = path.join(scratch('odd-issues-core-only-'), 'core.mts');
      fs.writeFileSync(copy, stubbedSource(CORE_ENTRY));
      const factory = (await import(pathToFileURL(copy).href)).default;
      factory({
        registerCommand: (name, handler) => { commands.set(name, handler); },
        registerShortcut: (key, options) => shortcuts.push({ key, options }),
        registerTool: () => {},
        registerToolRenderer: () => {},
        registerMessageRenderer: () => {},
        registerEntryRenderer: (type, renderer) => { entryRenderers.set(type, renderer); },
        appendEntry: () => {},
        sendMessage: () => {},
        registerProvider: () => {},
        events: { emit: () => true, on: () => {}, off: () => {} },
        on: (event, handler) => { hooks.push([event, handler]); },
      });
      assert.equal(commands.has('issues'), false, 'no /issues without the entry');
      assert.equal(commands.has('prs'), false, 'and no /prs');
      assert.deepEqual(shellApi.sections.filter((section) => section && section.id === ISSUES_RAIL_ID), [],
        'and no GITHUB section on the published object');
      assert.equal(entryRenderers.has('odd-worktree-issues-refusal'), false, 'and no refusal renderer');
      assert.deepEqual(shortcuts.filter(isIssuesKey), [], 'and no issues key');
      for (const event of ISSUES_CHANNELS) {
        assert.deepEqual(issuesPositions(hooks, event), [event],
          `the ${event} position stays, so the entry lands where the monolith ran it whenever the host loads it`);
      }
      assert.deepEqual(Object.fromEntries(ISSUES_CHANNELS.map((event) => [event, channel(event)])), before,
        'and it registers no piece of its own: every piece on the channels is the entry\u2019s');
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
  });
});
