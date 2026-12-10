'use strict';
// The host package, installed where the HOST is running from: a
// `node_modules/@earendil-works/pi-coding-agent/` tree whose own launcher file is what
// `process.argv[1]` points at, exactly as Pi launches from inside its own package. The seam under
// test finds the package by walking up from that launcher to the directory whose `package.json` names
// the specifier and reading the entry that package declares (Pi's own `exports` carries the `import`
// condition only, which is why a bare `require.resolve` finds nothing there).
//
// TWO copies, like the real install: `dist/index.mjs` is the DECLARED entry (the package's own
// module, `fake-host-module.mjs`), and `dist/bundle/index.mjs` is what the running CLI loads
// (`fake-bundle-module.mjs`) — a different module with a different class object. On Pi 1.9.0 the
// live `UserMessageComponent` is the bundle's, so a test can tell which one the extension patched /
// which highlighter the file card paints with.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SPECIFIER = '@earendil-works/pi-coding-agent';
const MODULE = path.join(__dirname, 'fake-host-module.mjs');
const BUNDLE_MODULE = path.join(__dirname, 'fake-bundle-module.mjs');

/**
 * Install one fake host package in a fresh temp directory and point the process's launcher at it.
 * `restore()` puts `process.argv[1]` back and removes the tree; a test calls it in its own teardown.
 */
function installFakeHost() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-fake-host-'));
  const root = path.join(dir, 'node_modules', '@earendil-works', 'pi-coding-agent');
  fs.mkdirSync(path.join(root, 'dist', 'bundle'), { recursive: true });
  // Pi's own package shape: an `exports` map with no `require` condition, and `main` for the rest.
  fs.writeFileSync(
    path.join(root, 'package.json'),
    `${JSON.stringify({
      name: SPECIFIER,
      version: '0.0.0-test',
      main: './dist/index.mjs',
      exports: { '.': { import: './dist/index.mjs' }, './rpc-entry': { import: './dist/bundle/rpc-entry.mjs' } },
    }, null, 2)}\n`,
  );
  const entry = path.join(root, 'dist', 'index.mjs');
  fs.copyFileSync(MODULE, entry);
  // The RUNNING bundle: what `dist/bundle/cli.js` loads, with its OWN copy of the classes. Pi's CLI
  // is the bundle, so this is the class the live conversation instantiates; the declared entry above
  // is a DIFFERENT module and a different class object (measured on Pi 1.9.0).
  const bundleEntry = path.join(root, 'dist', 'bundle', 'index.mjs');
  fs.copyFileSync(BUNDLE_MODULE, bundleEntry);
  // The launch file: what a host's `process.argv[1]` names, one directory deeper than the entry.
  const launcher = path.join(root, 'dist', 'bundle', 'cli.mjs');
  fs.writeFileSync(launcher, '// the host launcher a session starts from\n');
  const previous = process.argv[1];
  process.argv[1] = launcher;
  return {
    dir,
    entry,
    bundleEntry,
    launcher,
    href: pathToFileURL(entry).href,
    bundleHref: pathToFileURL(bundleEntry).href,
    restore() {
      if (previous === undefined) process.argv.splice(1, 1);
      else process.argv[1] = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

module.exports = { SPECIFIER, installFakeHost };
