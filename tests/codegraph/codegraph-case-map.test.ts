'use strict';
// S2/S4: the case map — a test file's source in, its cases and local helpers out, each with the names it calls.
// Pure: no fs, no index, no child process. The shapes here are the ones the orchestrator attributes changes to.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseCaseMap } = require('../../lib/codegraph/codegraph-case-map.ts');

const IMPORT = "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { rate, price, unrelated } = require('../../lib/money.js');\n";

/** The case whose title starts with `prefix`, so an assertion names what it means. */
function caseOf(map, prefix) {
  const found = map.cases.find((entry) => entry.title.startsWith(prefix));
  assert.ok(found, `no case titled "${prefix}" among ${map.cases.map((entry) => entry.title).join(' | ')}`);
  return found;
}

test('S2: an inline arrow case is one case, with its title, its line and the symbols it calls', () => {
  const source = `${IMPORT}test('rate returns 21%', () => {\n  rate();\n});\ntest('price adds VAT', async () => {\n  assert.equal(price(100), 121);\n});\n`;
  const map = parseCaseMap(source);
  assert.equal(map.cases.length, 2);
  assert.equal(map.unresolved, 0);
  const first = caseOf(map, 'rate returns');
  assert.equal(first.title, 'rate returns 21%');
  assert.equal(first.line, 4);
  assert.deepEqual(first.suites, []);
  assert.ok(first.calls.includes('rate'), 'the case calls the imported symbol');
  assert.ok(!first.calls.includes('price'), 'and never the one it does not call');
  assert.ok(caseOf(map, 'price adds').calls.includes('price'));
});

test('S2: a case handed a named const is that function, and its calls are the case calls', () => {
  const source = `${IMPORT}const rateCase = () => {\n  rate();\n};\ntest('rate via const', rateCase);\n`;
  const map = parseCaseMap(source);
  const found = caseOf(map, 'rate via const');
  assert.ok(found.calls.includes('rate'), 'the callback name resolves through the local const');
  assert.equal(map.helpers.length, 1);
  assert.equal(map.helpers[0].name, 'rateCase');
});

test('S2: a case handed a declared function resolves the same way', () => {
  const source = `${IMPORT}function priceCase() {\n  price(100);\n}\ntest('price via function', priceCase);\n`;
  const map = parseCaseMap(source);
  assert.ok(caseOf(map, 'price via function').calls.includes('price'));
  assert.equal(map.helpers[0].name, 'priceCase');
});

test('S2: a nested describe reaches the case as a suite path, outer first', () => {
  const source = `${IMPORT}describe('money', () => {\n  describe('vat', () => {\n    test('rate', () => { rate(); });\n  });\n});\n`;
  const map = parseCaseMap(source);
  assert.deepEqual(caseOf(map, 'rate').suites, ['money', 'vat']);
});

test('S2: a brace inside a string or a template does not end the case early', () => {
  const source = `${IMPORT}test('braces', () => {\n  const text = '{ not the end }';\n  const value = \`\${price(2)} } \`;\n  rate();\n});\ntest('after', () => {});\n`;
  const map = parseCaseMap(source);
  assert.equal(map.cases.length, 2);
  const braces = caseOf(map, 'braces');
  assert.ok(braces.calls.includes('rate'), 'the body after both literals is still this case');
  assert.equal(braces.endLine, 8, 'the call ends on its closing line');
  assert.equal(caseOf(map, 'after').line, 9);
});

test('S2: a test call inside a comment is no case', () => {
  const source = `${IMPORT}// test('ghost', () => { rate(); });\n/* test('ghost two', () => {}); */\ntest('real', () => {});\n`;
  const map = parseCaseMap(source);
  assert.equal(map.cases.length, 1);
  assert.equal(caseOf(map, 'real').line, 6);
});

test('S2: a generated case is counted as unresolved, never invented', () => {
  const source = `${IMPORT}for (const name of ['a', 'b']) {\n  test(name, () => { rate(); });\n}\ntest.each([[1], [2]])('n %i', () => {});\ntest('real', () => {});\n`;
  const map = parseCaseMap(source);
  assert.equal(map.unresolved, 2, 'the loop case and the each case are both unresolved');
  assert.equal(map.cases.length, 1);
  assert.equal(caseOf(map, 'real').line, 8);
});

test('S2: every call in the body is reported once, in source order', () => {
  const source = `${IMPORT}test('both', () => {\n  price(rate());\n  price(rate());\n});\n`;
  const calls = caseOf(parseCaseMap(source), 'both').calls;
  assert.deepEqual(calls, ['price', 'rate']);
});

test('S4: the local helpers carry their own spans and calls, so a helper change is attributable', () => {
  const source = `${IMPORT}function helper(n) {\n  return rate() + n;\n}\nconst other = (n) => price(n);\ntest('one', () => { helper(1); });\ntest('two', () => { other(2); });\n`;
  const map = parseCaseMap(source);
  assert.deepEqual(map.helpers.map((entry) => entry.name), ['helper', 'other']);
  assert.ok(map.helpers[0].calls.includes('rate'));
  assert.equal(map.helpers[0].startLine, 4);
  assert.equal(map.helpers[1].startLine, 7);
  assert.ok(caseOf(map, 'one').calls.includes('helper'));
  assert.ok(caseOf(map, 'two').calls.includes('other'));
});

test('S2: a `test` that is not a call is no case site and no unresolved count', () => {
  // A Rust #[test] attribute carries the word and no call: the map must not read the next `(` as its arguments.
  const source = "#[test]\nfn first() {}\n#[test]\nfn second() {}\n";
  const map = parseCaseMap(source);
  assert.deepEqual(map.cases, []);
  assert.equal(map.unresolved, 0);
});

test('S2: a source with no case answers empty lists and no unresolved count', () => {
  const map = parseCaseMap(`${IMPORT}module.exports = { rate };\n`);
  assert.deepEqual(map.cases, []);
  assert.deepEqual(map.helpers, []);
  assert.equal(map.unresolved, 0);
});
