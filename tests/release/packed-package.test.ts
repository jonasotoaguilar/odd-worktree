'use strict';
// The published ARTIFACT, not the repository: what `npm pack` writes, extracted where Pi installs it.
//
// Node refuses to strip types for any file under a `node_modules` directory, so a tarball that ships
// `extensions/*.ts` never loads from an install. Everything here reads the extracted package —
// `prepack` is what proves it, because the pack runs it — and loads entries from that path with the
// fixtures' fake host and with Pi's own discovery.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
// The same fake shell API the repository's own entry loads run against: a host with no published
// shell API gets an entry that registers nothing, so the slot is the fixture's, not a thin shim.
const { SHELL_SLOT, defaultShellApi } = require('../fixtures/load-extension.ts');

const ROOT = path.resolve(__dirname, '..', '..');
const PACKAGE_NAME = 'pi-odd-worktree';
// The entry the installation failure this suite answers was reported from: its source has top-level
// `import`/`export`, so the build emits it as ESM, which is why the published file is `.mjs`.
const ENTRY = 'settings.mjs';
const ENTRY_COMMAND = 'odd-settings';
const ENTRY_COUNT = 16;
const HOST_PACKAGE = '@earendil-works/pi-coding-agent';

function run(command, args, options) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: 'pipe', ...options });
  } catch (err) {
    throw new Error(`${command} ${args.join(' ')} failed in ${options.cwd}\n${err.stdout}\n${err.stderr}`);
  }
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

// A manifest entry is a pattern: Pi expands it against the package root, so the artifact is asked the
// same way, never by listing a directory by hand.
function expand(patterns, dir) {
  return patterns.flatMap((pattern) => fs.globSync(pattern, { cwd: dir }).map((match) => path.resolve(dir, match)));
}

// The host package's directory, found the ways Node finds a package — an ancestor's `node_modules`,
// then `NODE_PATH` — because `@earendil-works/pi-coding-agent` exports an `import` target only, so it
// is entered by its own file URL rather than by `require`.
function hostPackageDir() {
  const moduleRoots = (process.env.NODE_PATH ?? '').split(path.delimiter).filter((entry) => entry.length > 0);
  for (let dir = ROOT; ; dir = path.dirname(dir)) {
    moduleRoots.push(path.join(dir, 'node_modules'));
    if (path.dirname(dir) === dir) break;
  }
  for (const root of moduleRoots) {
    const candidate = path.join(root, ...HOST_PACKAGE.split('/'));
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
  }
  return null;
}

function hostEntryPoint(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const exported = manifest.exports?.['.'];
  const target = typeof exported === 'string' ? exported : exported?.import ?? manifest.main;
  return path.resolve(dir, target);
}

// `npm pack` runs `prepack`, which needs the TypeScript compiler. It is a devDependency, and a
// checkout without an install (the CI test jobs install nothing) cannot build the tarball at all.
const withoutToolchain = (() => {
  try {
    require.resolve('typescript', { paths: [ROOT] });
    return null;
  } catch {
    return 'typescript (a devDependency) is not installed, so `npm pack` cannot run prepack';
  }
})();

// Pi is a peer dependency the host supplies: its own discovery can only be asked where one is
// installed, and the skip says so where none is.
const hostDir = withoutToolchain === null ? hostPackageDir() : null;
const withoutHost = hostDir !== null && fs.existsSync(hostEntryPoint(hostDir))
  ? null
  : `${HOST_PACKAGE} is a peer dependency the host supplies, and no host install is resolvable from this checkout`;

let scratch = null;
let installed = null;
let manifest = null;
let entries = [];

before(() => {
  if (withoutToolchain !== null) return;
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-worktree-pack-'));
  // `npm pack` runs `prepack`, so this tarball is exactly what a release would publish.
  run('npm', ['pack', '--pack-destination', scratch], { cwd: ROOT });
  const tarball = fs.readdirSync(scratch).find((name) => name.endsWith('.tgz'));
  assert.ok(tarball, `npm pack wrote a tarball into ${scratch}`);
  // Where Pi installs the package: the extraction path is part of what this proves.
  installed = path.join(scratch, 'node_modules', PACKAGE_NAME);
  fs.mkdirSync(installed, { recursive: true });
  run('tar', ['-xzf', path.join(scratch, tarball), '-C', installed, '--strip-components=1'], { cwd: scratch });
  manifest = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8'));
  entries = expand(manifest.pi.extensions, installed);
});

after(() => {
  if (scratch !== null) fs.rmSync(scratch, { recursive: true, force: true });
});

test('the packed tarball ships JavaScript that loads from node_modules', async (t) => {
  if (withoutToolchain !== null) return t.skip(withoutToolchain);
  assert.equal(manifest.name, PACKAGE_NAME, `the tarball extracted at ${installed} is this package`);

  // (a) Nothing under `dist/` is TypeScript: a `.ts` file would meet the node_modules rule at load.
  const emitted = walk(path.join(installed, 'dist'));
  assert.ok(emitted.length > 0, 'the tarball ships the compiled tree');
  assert.deepEqual(emitted.filter((file) => file.endsWith('.ts')).map((file) => path.relative(installed, file)), [],
    'no compiled path is a TypeScript source');
  // The sources stay in the repository; `files` ships the build's output in their place.
  assert.equal(fs.existsSync(path.join(installed, 'lib')), false, 'the tarball ships no TypeScript lib/ tree');
  assert.equal(fs.existsSync(path.join(installed, 'extensions')), false, 'the tarball ships no TypeScript extensions/ tree');

  // (b) `pi.extensions` reaches the entries as FILES, outside the repository. A directory is what Pi
  // walks by hand, and that walk accepts only `.ts` and `.js` — every `.mjs` entry is invisible to
  // it, which is how the tarball once installed and registered nothing.
  assert.ok(Array.isArray(manifest.pi.extensions) && manifest.pi.extensions.length > 0,
    'the manifest declares its Pi entry point');
  for (const pattern of manifest.pi.extensions) {
    assert.ok(pattern.includes('*'), `pi.extensions names ${pattern}: a file pattern, not a directory`);
    // `*.mjs` reaches the sixteen entries today; `*.js` reaches an entry the day the build emits one
    // as CommonJS, so it may match nothing here — what it may never do is match a directory or a path
    // outside the package.
    for (const match of expand([pattern], installed)) {
      assert.ok(match.startsWith(`${installed}${path.sep}`), `pi.extensions matches ${match}, outside the package`);
      assert.ok(fs.statSync(match).isFile(), `pi.extensions names ${pattern}, which matched the directory ${match}`);
    }
  }
  const shipped = walk(path.join(installed, 'dist', 'extensions'));
  assert.equal(shipped.length, ENTRY_COUNT, `the build emitted ${ENTRY_COUNT} entries`);
  assert.deepEqual([...new Set(entries)].sort(), shipped.sort(),
    'the configured patterns reach every shipped entry and nothing else');

  // (c) The entry loads from that path: no type stripping, a real factory, a registration.
  const entry = entries.find((file) => path.basename(file) === ENTRY);
  assert.ok(entry, `the tarball ships ${ENTRY}`);
  if (globalThis[SHELL_SLOT] === undefined) globalThis[SHELL_SLOT] = defaultShellApi().api;
  const commands = new Map();
  const host = {
    registerCommand: (name, options) => commands.set(name, options),
    registerTool: () => {},
    on: () => {},
    appendEntry: () => {},
  };
  const module = await import(pathToFileURL(entry).href);
  assert.equal(typeof module.default, 'function', `${ENTRY} default-exports a factory function`);
  module.default(host);
  assert.deepEqual([...commands.keys()], [ENTRY_COMMAND],
    `${ENTRY} registers /${ENTRY_COMMAND} from the extracted package`);
  // The entry reaches `lib/` through the seam, which resolves it from ITS OWN location: the module the
  // command reads has to be the tarball's, never the repository's.
  const reached = Object.keys(require.cache).filter((file) => file.startsWith(`${installed}${path.sep}`));
  assert.ok(reached.some((file) => file.endsWith(path.join('dist', 'lib', 'settings', 'settings-panel.js'))),
    `the entry reached the extracted lib/ tree: ${reached.length} modules cached under ${installed}`);
});

// The failure this suite exists to catch: the tarball installed and registered nothing, because the
// manifest named a directory the host's walk cannot see into. The count is asserted, so a silent zero
// fails here instead of in a session.
// The source suites load `.ts`, where every lib stem resolves; the tarball ships `.mjs` for the ESM
// modules, which the entries' `libRequire` index does not list. A live binding that reaches the
// captured tui through such a lookup is silently inert in the published package, so this loads the
// PACKED `cards` entry and shows it binds the conversation the shell API captured.
test('the packed cards entry binds the captured conversation on session start', async (t) => {
  if (withoutToolchain !== null) return t.skip(withoutToolchain);
  const url = (file) => pathToFileURL(path.join(installed, 'dist', file)).href;
  const { setRepaintHost } = await import(url('lib/shell-api/repaint.mjs'));
  const { default: loadCards } = await import(url('extensions/cards.mjs'));
  const handlers = new Map();
  const original = function (child) { this.children.push(child); };
  // A prompt the conversation already holds, shaped like Pi's `UserMessageComponent`: a container
  // with the text it holds and, as its first child, the Markdown it draws (padding and theme).
  class Markdown {
    paddingX = 1;
    theme = {};
  }
  class Prompt {
    text = 'a prompt';
    children = [new Markdown()];
    render() { return ['native']; }
  }
  const nativeRender = Prompt.prototype.render;
  const chat = { children: [new Prompt()], addChild: original };
  setRepaintHost({ children: [{ children: [null, null, chat] }] });
  try {
    loadCards({ on: (event, handler) => handlers.set(event, handler) });
    handlers.get('session_start')?.({}, { hasUI: true, ui: {} });
    assert.notEqual(chat.addChild, original, 'the packed entry hooked the conversation it was handed');
    assert.notEqual(Prompt.prototype.render, nativeRender, 'and patched the class of the prompt it already held');
  } finally {
    handlers.get('session_shutdown')?.({}, {});
    setRepaintHost(undefined);
  }
  assert.equal(chat.addChild, original, 'and gave it back on shutdown');
});

test('Pi discovers every entry the tarball ships', async (t) => {
  if (withoutToolchain !== null) return t.skip(withoutToolchain);
  if (withoutHost !== null) return t.skip(withoutHost);
  const { discoverAndLoadExtensions } = await import(pathToFileURL(hostEntryPoint(hostDir)).href);
  const result = await discoverAndLoadExtensions(entries, scratch, path.join(scratch, 'agent'), undefined);
  t.diagnostic(`discoverAndLoadExtensions: ${result.extensions.length} extensions, ${result.errors.length} errors`);
  assert.deepEqual(result.errors, [], 'every entry loads');
  assert.equal(result.extensions.length, ENTRY_COUNT, `the host discovers all ${ENTRY_COUNT} entries the tarball ships`);
  for (const extension of result.extensions) {
    assert.ok(path.resolve(extension.path).startsWith(`${installed}${path.sep}`),
      `the host loaded ${extension.path}, which is not the extracted package`);
  }
});
