'use strict';
// The index role of a session: which roles may start an index write at all.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { indexRole, sessionIndexRole, requestedTools, mayInitiateIndexWrite } = require('../../lib/codegraph/codegraph-role.ts');

// T2/S6: the four native names; `explore_code` is what marks a list as an explorer.
const EXPLORE = 'explore_code';
const ALL_NATIVE_TOOLS = ['explore_code', 'symbol_search', 'callers_of', 'impact_of'];

test('the role is read from the declared tools: a file-writing tool wins, then a command tool, then the native tool', () => {
  assert.equal(indexRole(['read', 'grep', 'find', EXPLORE]), 'explorer');
  assert.equal(indexRole(['read', 'grep', 'find', ...ALL_NATIVE_TOOLS]), 'explorer');
  assert.equal(indexRole(['read', 'grep', 'find', 'bash', EXPLORE]), 'read-only');
  assert.equal(indexRole(['read', 'grep', 'find', 'bash', 'edit', EXPLORE]), 'writer');
  assert.equal(indexRole(['read', 'grep', 'find']), 'unknown');
  assert.equal(indexRole([]), 'unknown');
  assert.equal(indexRole(undefined), 'unknown');
});

// T5: the old spellings are gone from detection, so a list carrying only those is not an explorer.
test('only the native names mark an explorer, and `explore_code` is the gate', () => {
  assert.equal(indexRole(['read', 'grep', 'find', 'codegraph']), 'unknown');
  assert.equal(indexRole(['read', 'mcp__codegraph__codegraph_explore']), 'unknown');
  assert.equal(indexRole(['read', 'mcp__codegraph__*']), 'unknown');
  assert.equal(indexRole(['read', 'symbol_search', 'callers_of', 'impact_of']), 'unknown', 'no gate, no explorer');
});

test('only a read-only role may not start an index write', () => {
  assert.equal(mayInitiateIndexWrite('read-only'), false);
  for (const role of ['explorer', 'writer', 'unknown', undefined]) assert.equal(mayInitiateIndexWrite(role), true, String(role));
});

test('the primary session has no subagent role; a child gets the role of its requested tools', () => {
  assert.equal(sessionIndexRole({}), undefined);
  assert.equal(sessionIndexRole({ GENTLE_PI_AGENTS_CHILD: '0', GENTLE_PI_AGENTS_REQUESTED_TOOLS: 'read' }), undefined);
  assert.equal(sessionIndexRole({ GENTLE_PI_AGENTS_CHILD: '1', GENTLE_PI_AGENTS_REQUESTED_TOOLS: 'read,bash' }), 'read-only');
  assert.equal(sessionIndexRole({ GENTLE_PI_AGENTS_CHILD: '1', GENTLE_PI_AGENTS_REQUESTED_TOOLS: 'read, explore_code ' }), 'explorer');
  assert.deepEqual(requestedTools({ GENTLE_PI_AGENTS_REQUESTED_TOOLS: ' a, ,b ' }), ['a', 'b']);
});
