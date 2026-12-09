'use strict';
// T6 (L9, S23 — video-providers-local): the ONE npm binding both slices install.
//
// Contract under test:
// - `lib/shared/sd-binding.ts` states the package, the version, the prefix, the automation's fixed argv and
//   the exact command a person runs by hand, ONCE, outside both slices.
// - `lib/image-generation/local/runtime-install.ts` re-exports the SAME names from it, so every text
//   and every existing image test stays identical.
// - The argv and the manual command both carry `--ignore-scripts` (S23).
// - Neither slice is required by the shared module, and the video modules this task adds never
//   require the image slice.
//
// Nothing here runs npm, reads the network or writes a file.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test } = require('node:test');

const binding = require('../../lib/shared/sd-binding.ts');
const imageInstall = require('../../lib/image-generation/local/runtime-install.ts');
const imageRuntime = require('../../lib/image-generation/local/runtime.ts');

const ROOT = path.resolve(__dirname, '..', '..');

const requiresOf = (source) => [...source.matchAll(/require\('([^']+)'\)/g)].map((match) => match[1]);

describe('the shared binding module', () => {
  test('states the one package, version and spec both slices pin (L2)', () => {
    assert.equal(binding.BINDING_MODULE, 'stable-diffusion-cpp-node-api');
    assert.equal(binding.BINDING_VERSION, '0.15.0');
    assert.equal(binding.BINDING_SPEC, 'stable-diffusion-cpp-node-api@0.15.0');
    assert.equal(binding.BINDING_MODULE, imageRuntime.BINDING_MODULE, 'the module the image runtime loads');
  });

  test('the image slice re-exports the same names, value for value', () => {
    for (const name of [
      'BINDING_MODULE',
      'BINDING_SPEC',
      'BINDING_VERSION',
      'NPM_DIRECTORY',
      'manualCommand',
      'npmArgv',
    ]) {
      assert.equal(imageInstall[name], binding[name], `runtime-install.ts exports the shared ${name}`);
    }
    const prefix = binding.bindingPrefix({ agentDir: '/home/someone/.pi/agent' });
    assert.equal(imageInstall.manualCommand(prefix), binding.manualCommand(prefix), 'one manual command text');
    assert.deepEqual(imageInstall.npmArgv(prefix), binding.npmArgv(prefix), 'one argv');
  });

  test('the prefix is <agent dir>/npm, the one directory both slices install into (L9)', () => {
    const agentDir = path.join(path.sep, 'home', 'someone', '.pi', 'agent');
    assert.equal(binding.bindingPrefix({ agentDir }), path.join(agentDir, 'npm'));
    assert.equal(binding.NPM_DIRECTORY, 'npm');
    assert.equal(binding.bindingPrefix({}), null, 'no agent directory is no prefix, never a relative one');
    assert.equal(binding.bindingPrefix(), null);
  });

  test('the argv and the manual command are the same fixed text, with --ignore-scripts (S23)', () => {
    const prefix = path.join(path.sep, 'agent', 'npm');
    assert.deepEqual(binding.npmArgv(prefix), [
      'install',
      '--prefix',
      prefix,
      'stable-diffusion-cpp-node-api@0.15.0',
      '--no-audit',
      '--no-fund',
      '--loglevel',
      'error',
      '--ignore-scripts',
    ]);
    assert.equal(
      binding.manualCommand(prefix),
      `npm install --prefix ${prefix} stable-diffusion-cpp-node-api@0.15.0 --ignore-scripts`,
    );
    assert.ok(binding.npmArgv(prefix).includes('--ignore-scripts'), 'the run refuses lifecycle scripts');
    assert.ok(binding.manualCommand(prefix).includes('--ignore-scripts'), 'and so does the copyable command');
  });

  test('it requires no slice, and the video modules this task adds require no image slice', () => {
    const shared = path.join(ROOT, 'lib', 'shared', 'sd-binding.ts');
    for (const target of requiresOf(fs.readFileSync(shared, 'utf8'))) {
      assert.ok(target.startsWith('node:'), `sd-binding.ts requires only Node built-ins, not ${target}`);
    }
    for (const relative of [
      path.join('lib', 'shared', 'sd-binding.ts'),
      path.join('lib', 'video-generation', 'wan', 'engine.ts'),
      path.join('lib', 'video-generation', 'wan', 'install.ts'),
      path.join('lib', 'video-generation', 'readiness.ts'),
      path.join('lib', 'video-generation', 'sections.ts'),
      path.join('lib', 'video-generation', 'command.ts'),
    ]) {
      const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
      for (const target of requiresOf(source)) {
        assert.equal(target.includes('image-generation'), false, `${relative} requires the image slice through ${target}`);
      }
    }
  });
});
