'use strict';
// S11: which languages this package can pick tests for. A change in a language that has no runner row is not "a change
// no test reaches": it is a change this tool cannot answer, and the two must never share a sentence.
//
// One list, read two ways: `languageOf` answers what a file is, and each language names the runner rows that can drive
// its tests, so a language cannot claim a runner the table does not have.

const nodePath = require('node:path');

/** A language a runner row can drive, with the extensions that mark its source files. */
const LANGUAGES = Object.freeze([
  { name: 'JavaScript and TypeScript', extensions: ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.vue', '.svelte', '.astro'], runners: ['node-test', 'vitest', 'jest', 'mocha', 'ava', 'playwright', 'bun', 'deno'] },
  { name: 'Python', extensions: ['.py', '.pyi'], runners: ['pytest', 'unittest'] },
  { name: 'Rust', extensions: ['.rs'], runners: ['cargo'] },
  { name: 'Go', extensions: ['.go'], runners: ['go-test'] },
  { name: 'Java, Kotlin and Scala', extensions: ['.java', '.kt', '.kts', '.scala', '.sc'], runners: ['maven', 'gradle', 'sbt'] },
  { name: 'C#', extensions: ['.cs'], runners: ['dotnet'] },
  { name: 'Ruby', extensions: ['.rb', '.rake'], runners: ['rspec'] },
  { name: 'PHP', extensions: ['.php'], runners: ['phpunit'] },
  { name: 'Elixir', extensions: ['.ex', '.exs'], runners: ['mix'] },
  { name: 'Swift', extensions: ['.swift'], runners: ['swift'] },
  { name: 'Dart', extensions: ['.dart'], runners: ['dart'] },
  { name: 'Lua', extensions: ['.lua'], runners: ['busted'] },
  { name: 'Perl', extensions: ['.pl', '.pm', '.t'], runners: ['prove'] },
  { name: 'OCaml', extensions: ['.ml', '.mli'], runners: ['dune'] },
  { name: 'R', extensions: ['.R', '.r'], runners: ['testthat'] },
  { name: 'Solidity', extensions: ['.sol'], runners: ['forge-test'] },
  { name: 'C and C++', extensions: ['.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh', '.hxx'], runners: ['ctest', 'bazel'] },
]);

/** Code languages this package has no runner for: naming them is what turns "no tests" into "cannot answer". */
const UNSUPPORTED = Object.freeze([
  { name: 'Zig', extensions: ['.zig'] },
  { name: 'Haskell', extensions: ['.hs', '.lhs'] },
  { name: 'Clojure', extensions: ['.clj', '.cljs', '.cljc'] },
  { name: 'Julia', extensions: ['.jl'] },
  { name: 'Nim', extensions: ['.nim'] },
  { name: 'Crystal', extensions: ['.cr'] },
  { name: 'Erlang', extensions: ['.erl', '.hrl'] },
  { name: 'F#', extensions: ['.fs', '.fsx', '.fsi'] },
  { name: 'Visual Basic', extensions: ['.vb'] },
  { name: 'Groovy', extensions: ['.groovy'] },
  { name: 'Objective-C', extensions: ['.m', '.mm'] },
  { name: 'V', extensions: ['.v'] },
  { name: 'Gleam', extensions: ['.gleam'] },
  { name: 'Elm', extensions: ['.elm'] },
  { name: 'PureScript', extensions: ['.purs'] },
  { name: 'Racket', extensions: ['.rkt'] },
  { name: 'Common Lisp', extensions: ['.lisp', '.lsp'] },
  { name: 'Fortran', extensions: ['.f90', '.f95', '.f'] },
  { name: 'Ada', extensions: ['.adb', '.ads'] },
  { name: 'D', extensions: ['.d'] },
  { name: 'Shell', extensions: ['.sh', '.bash', '.zsh'] },
  { name: 'PowerShell', extensions: ['.ps1', '.psm1'] },
  { name: 'Terraform', extensions: ['.tf'] },
]);

const BY_EXTENSION = new Map();
for (const language of LANGUAGES) for (const extension of language.extensions) BY_EXTENSION.set(extension, { name: language.name, supported: true, runners: [...language.runners] });
for (const language of UNSUPPORTED) for (const extension of language.extensions) if (!BY_EXTENSION.has(extension)) BY_EXTENSION.set(extension, { name: language.name, supported: false, runners: [] });

/** What a file is: `{ name, supported, runners }` for a source file, `null` for anything that is not code. */
function languageOf(file) {
  const extension = nodePath.posix.extname(String(file));
  return BY_EXTENSION.has(extension) ? { ...BY_EXTENSION.get(extension), runners: [...BY_EXTENSION.get(extension).runners] } : null;
}

module.exports = { languageOf, LANGUAGES, UNSUPPORTED };
