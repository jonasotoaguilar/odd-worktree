'use strict';
// T6 (S2, S5c, S7, S9): what `bash` is FOR, said in the two places a session reads it — the declaration
// description built here and the `<tools>` line (the guideline it replaces is emptied, not rewritten). The
// sentence that names the exploration tools and the editing one is built from the names the session really
// holds, so a session never reads the name of a tool it does not have (the explorer holds no `ls`), and no
// prohibition appears: S5c forbids that form, and a prohibition blocks the combined commands that are valid.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { bashDescription, applyBashPrompt, BASH_SNIPPET } = require('../../lib/bash/bash-description.ts');

// The one sentence every session reads, whatever it declares.
const FIRST = 'Run a shell command in the working directory: git and gh (status, diff, log, show, branches, pull requests), tests, builds, linters, package managers and other command-line programs. Returns stdout and stderr, truncated to the last 2000 lines or 50KB, the full output saved to a temp file when it is truncated; optional timeout in seconds.';

// The read group, in the order the text names it: the four native exploration tools, then the native reader.
const READERS = ['explore_code', 'symbol_search', 'callers_of', 'impact_of', 'read'];

const readSentence = (...names) => `Code is found and read with ${names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`}.`;

test('the first sentence is one fixed text, whatever the session declares', () => {
  assert.equal(bashDescription([]), FIRST);
  assert.equal(bashDescription(['bash']), FIRST);
  assert.equal(bashDescription(['bash', 'write', 'todo_write']), FIRST);
});

test('every group appears exactly when the names it needs are declared', () => {
  const all = ['bash', ...READERS, 'edit', 'codemode'];
  assert.equal(bashDescription(all), `${FIRST} ${readSentence(...READERS)} Files are changed with edit, and several files at once with codemode.`);
  // Only the gate: a session with no `read`, no `edit` and no `codemode` reads only that one.
  assert.equal(bashDescription(['bash', 'explore_code']), `${FIRST} ${readSentence('explore_code')}`);
  // The native reader alone, with nothing to edit with.
  assert.equal(bashDescription(['bash', 'read']), `${FIRST} ${readSentence('read')}`);
  // Editing alone, and editing with `codemode` beside it.
  assert.equal(bashDescription(['bash', 'edit']), `${FIRST} Files are changed with edit.`);
  assert.equal(bashDescription(['bash', 'edit', 'codemode']), `${FIRST} Files are changed with edit, and several files at once with codemode.`);
  // `codemode` without `edit` is no sentence about editing at all.
  assert.equal(bashDescription(['bash', 'codemode']), FIRST);
  // A reader of the group that is not the gate still earns the group.
  assert.equal(bashDescription(['bash', 'impact_of']), `${FIRST} ${readSentence('impact_of')}`);
});

test('the names keep the group order, never the declaration order', () => {
  const text = bashDescription(['read', 'edit', 'impact_of', 'bash', 'callers_of', 'symbol_search', 'explore_code']);
  assert.ok(text.includes(readSentence(...READERS)), text);
  assert.ok(text.includes('Files are changed with edit.'), text);
});

test('no description names grep, find, cat, codegraph or a prohibition', () => {
  const groups = [...READERS, 'edit', 'codemode'];
  // Every combination of the seven names, with and without `bash` declared: 256 texts.
  for (let mask = 0; mask < 2 ** groups.length; mask += 1) {
    const declared = ['bash', ...groups.filter((_, index) => (mask & (1 << index)) !== 0)];
    const text = bashDescription(declared);
    for (const word of ['grep', 'find', 'cat', 'never']) {
      assert.doesNotMatch(text, new RegExp(`\\b${word}\\b`, 'i'), `${word} in: ${text}`);
    }
    for (const phrase of ['codegraph', 'do not', 'not for']) {
      assert.equal(text.toLowerCase().includes(phrase), false, `${phrase} in: ${text}`);
    }
    assert.ok(text.length < 900, `${text.length} characters: ${text}`);
  }
});

test('the snippet is the one line <tools> shows', () => {
  assert.equal(BASH_SNIPPET, 'Run git, gh, tests, builds and other command-line programs');
});

test('applyBashPrompt rewrites the bash line and empties a bash guideline, and nothing else', () => {
  const event = () => ({ systemPromptOptions: { toolSnippets: { bash: 'Execute bash commands (ls, grep, find, etc.)', read: 'Read a file' }, toolGuidelines: { bash: ['Use bash for file operations'], read: ['Read before you edit'] } } });

  const on = event();
  assert.equal(applyBashPrompt(on, ['bash', 'read', 'explore_code']), undefined);
  assert.equal(on.systemPromptOptions.toolSnippets.bash, BASH_SNIPPET);
  assert.equal(on.systemPromptOptions.toolSnippets.read, 'Read a file', 'another tool\'s line is untouched');
  assert.deepEqual(on.systemPromptOptions.toolGuidelines.bash, [], 'the bash guideline is emptied, not rewritten');
  assert.deepEqual(on.systemPromptOptions.toolGuidelines.read, ['Read before you edit'], 'and another tool\'s guideline stays');

  // Without the gate tool the session keeps Pi's own text: `bash` alone is not this package's business.
  const gated = event();
  applyBashPrompt(gated, ['bash', 'read', 'edit']);
  assert.equal(gated.systemPromptOptions.toolSnippets.bash, 'Execute bash commands (ls, grep, find, etc.)');
  assert.deepEqual(gated.systemPromptOptions.toolGuidelines.bash, ['Use bash for file operations']);
});

test('applyBashPrompt adds no key that was not there', () => {
  const event = { systemPromptOptions: { toolSnippets: { read: 'Read a file' } } };
  applyBashPrompt(event, ['bash', 'explore_code']);
  assert.deepEqual(event.systemPromptOptions.toolSnippets, { read: 'Read a file' }, 'no bash line is invented');
  assert.equal('toolGuidelines' in event.systemPromptOptions, false, 'and no guideline table either');
});

test('a hostile event never throws and never invents a key', () => {
  for (const hostile of [
    null,
    undefined,
    {},
    { systemPromptOptions: null },
    { systemPromptOptions: {} },
    Object.freeze({ systemPromptOptions: Object.freeze({ toolSnippets: Object.freeze({ bash: 'x' }), toolGuidelines: Object.freeze({ bash: [] }) }) }),
    { systemPromptOptions: { toolSnippets: 'not an object', toolGuidelines: 7 } },
  ]) {
    assert.doesNotThrow(() => applyBashPrompt(hostile, ['bash', 'explore_code']));
    assert.doesNotThrow(() => applyBashPrompt(hostile, null));
    assert.doesNotThrow(() => applyBashPrompt(hostile, undefined));
  }
  const frozen = Object.freeze({ systemPromptOptions: Object.freeze({ toolSnippets: Object.freeze({ bash: 'x' }) }) });
  applyBashPrompt(frozen, ['bash', 'explore_code']);
  assert.equal(frozen.systemPromptOptions.toolSnippets.bash, 'x', 'a frozen loadout keeps what it had');
  assert.deepEqual(Object.keys(frozen.systemPromptOptions.toolSnippets), ['bash'], 'and gains nothing');
});
