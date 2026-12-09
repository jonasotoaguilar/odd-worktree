'use strict';
// tasks-board T5 (S6, S7, S10, D5): `lib/tasks/tasks-sessions.ts` — which sessions exist,
// what to call them, and which ones are the same work after a `/warp` fork.
//
// Contract under test: the index answers a name or "gone" per id, never throws,
// and the lineage of a session is itself plus its ancestors by the parent link
// in each session file's header — bounded, cycle-proof, and stopped (never
// failed) by an unreadable ancestor.

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sessions = require('../../lib/tasks/tasks-sessions.ts');

describe('createSessionIndex', () => {
  const index = sessions.createSessionIndex([
    { id: 'a', name: 'Odd dedupe', path: '/s/a.jsonl' },
    { id: 'b', path: '/s/b.jsonl' },
    { id: 'c', name: '   ', path: '/s/c.jsonl' },
  ]);

  test('a listed session answers its id and its name when it has one', () => {
    assert.deepEqual(index.sessionOf('a'), { id: 'a', name: 'Odd dedupe' });
    assert.deepEqual(index.sessionOf('b'), { id: 'b' });
    assert.deepEqual(index.sessionOf('c'), { id: 'c' });
  });

  test('an id that is not listed is gone (null), never unknown', () => {
    assert.equal(index.sessionOf('zzz'), null);
    assert.equal(index.isAlive('a'), true);
    assert.equal(index.isAlive('zzz'), false);
  });

  test('a malformed list is an empty index, and an empty index is not trusted', () => {
    for (const bad of [undefined, null, 'x', [null, 7, { id: '' }]]) {
      const empty = sessions.createSessionIndex(bad);
      assert.equal(empty.size, 0);
    }
    assert.equal(index.size, 3);
  });
});

describe('sessionLineage', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-sessions-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  function writeSession(name, id, parent?) {
    const file = path.join(dir, `${name}.jsonl`);
    const header = { type: 'session', id, ...(parent ? { parentSession: parent } : {}) };
    fs.writeFileSync(file, `${JSON.stringify(header)}\n{"type":"message"}\n`);
    return file;
  }

  test('is the session, its parent and its grandparent, nearest first', () => {
    const root = writeSession('root', 'sess-root');
    const mid = writeSession('mid', 'sess-mid', root);
    assert.deepEqual(sessions.sessionLineage('sess-leaf', mid), ['sess-leaf', 'sess-mid', 'sess-root']);
  });

  test('a session with no parent is only itself', () => {
    assert.deepEqual(sessions.sessionLineage('sess-a', undefined), ['sess-a']);
    assert.deepEqual(sessions.sessionLineage('sess-a', ''), ['sess-a']);
  });

  test('an unreadable or malformed ancestor stops the walk without failing', () => {
    assert.deepEqual(sessions.sessionLineage('leaf', path.join(dir, 'missing.jsonl')), ['leaf']);
    const bad = path.join(dir, 'bad.jsonl');
    fs.writeFileSync(bad, '{nope\n');
    assert.deepEqual(sessions.sessionLineage('leaf', bad), ['leaf']);
  });

  test('a cycle stops at the first repeat', () => {
    const a = path.join(dir, 'a.jsonl');
    const b = path.join(dir, 'b.jsonl');
    fs.writeFileSync(a, `${JSON.stringify({ type: 'session', id: 'A', parentSession: b })}\n`);
    fs.writeFileSync(b, `${JSON.stringify({ type: 'session', id: 'B', parentSession: a })}\n`);
    assert.deepEqual(sessions.sessionLineage('leaf', a), ['leaf', 'A', 'B']);
  });

  test('the walk is bounded', () => {
    let parent;
    for (let at = 0; at < 60; at += 1) parent = writeSession(`n${at}`, `id-${at}`, parent);
    assert.ok(sessions.sessionLineage('leaf', parent).length <= 26);
  });
});
