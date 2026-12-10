'use strict';
// The host package, installed where the HOST is running from: a
// `node_modules/@earendil-works/pi-coding-agent/` tree whose own launcher file is what
// `process.argv[1]` points at, exactly as Pi launches from inside its own package. The seam under
// test finds the package by walking up from that launcher to the directory whose `package.json` names
// the specifier and reading the entry that package declares (Pi's own `exports` carries the `import`
// condition only, which is why a bare `require.resolve` finds nothing there).
//
// The entry itself is `fake-host-module.mjs`, copied in as the package's declared main, so the module
// a test imports by URL and the module the extension resolves are ONE instance — the property the
// real resolution has to have, because Pi's highlighter paints with the live theme of the host that
// loaded it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SPECIFIER = '@earendil-works/pi-coding-agent';
const MODULE = path.join(__dirname, 'fake-host-module.mjs');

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
  // The launch file: what a host's `process.argv[1]` names, one directory deeper than the entry.
  const launcher = path.join(root, 'dist', 'bundle', 'cli.mjs');
  fs.writeFileSync(launcher, '// the host launcher a session starts from\n');
  const previous = process.argv[1];
  process.argv[1] = launcher;
  return {
    dir,
    entry,
    launcher,
    href: pathToFileURL(entry).href,
    restore() {
      if (previous === undefined) process.argv.splice(1, 1);
      else process.argv[1] = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

module.exports = { SPECIFIER, installFakeHost };
