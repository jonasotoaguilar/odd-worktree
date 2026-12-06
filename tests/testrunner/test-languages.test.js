'use strict';
// S11: a change in a language no runner here can drive must be told apart from a change nothing tests. The first is
// "this tool cannot answer", the second is "no test reaches it", and the two never share a sentence.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { languageOf, LANGUAGES } = require('../../lib/testrunner/test-languages.ts');
const { RUNNERS } = require('../../lib/testrunner/test-runner-detect.ts');

test('S11: a language with a runner row is supported and names its runners', () => {
  assert.deepEqual({ ...languageOf('src/a.rs') }, { name: 'Rust', supported: true, runners: ['cargo'] });
  assert.equal(languageOf('lib/x.ts').name, 'JavaScript and TypeScript');
  assert.ok(languageOf('lib/x.ts').runners.includes('vitest'));
  assert.equal(languageOf('pkg/a.go').supported, true);
  assert.equal(languageOf('a/b/c.py').supported, true);
});

test('S11: a code language with no runner row is named and unsupported', () => {
  for (const [file, name] of [['src/main.zig', 'Zig'], ['app/Main.hs', 'Haskell'], ['src/core.clj', 'Clojure'], ['a.jl', 'Julia'], ['lib/x.erl', 'Erlang'], ['Program.fs', 'F#']]) {
    const language = languageOf(file);
    assert.equal(language.name, name, file);
    assert.equal(language.supported, false, file);
  }
});

test('S11: a file that is not code says nothing about support', () => {
  for (const file of ['README.md', 'package.json', 'docs/guide.txt', 'assets/logo.png', 'Cargo.lock', '.github/workflows/ci.yml']) {
    assert.equal(languageOf(file), null, file);
  }
});

test('S11: every runner of every supported language is a row of the table', () => {
  // The language list and the runner table are two views of one fact: a language cannot claim a runner that is not a row.
  for (const language of LANGUAGES) {
    for (const runner of language.runners) assert.ok(Object.hasOwn(RUNNERS, runner), `${language.name} names ${runner}`);
  }
});

test('S11: every runner row is claimed by some language, so none is unreachable', () => {
  const claimed = new Set(LANGUAGES.flatMap((language) => language.runners));
  for (const runner of Object.keys(RUNNERS)) assert.ok(claimed.has(runner), `${runner} belongs to no language`);
});
