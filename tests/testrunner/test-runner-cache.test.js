'use strict';
// S2: the per-project runner record — where it lives, what it survives, and when it is stale. Every case here answers
// from seams, so no test writes into a real home or a real checkout.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const nodePath = require('node:path');
const { runnerRecordFile, readRunnerRecord, writeRunnerRecord, recordIsCurrent, RECORD_FILE } = require('../../lib/testrunner/test-runner-cache.ts');

const RECORD = { version: 2, status: 'identified', runner: 'node-test', fingerprint: 'abc', command: ['node', '--test'] };

test('S2: a relative git-common-dir resolves against the project, and the record sits under gentle-ai', async () => {
  const git = async () => ({ ok: true, stdout: '.git\n' });
  const found = await runnerRecordFile({ project: '/repo', runGit: git, agentDir: '/agent' });
  assert.deepEqual(found, { file: nodePath.join('/repo', '.git', 'gentle-ai', RECORD_FILE), from: 'git-common-dir' });
});

test('S2: an absolute git-common-dir is used as it comes, so a worktree shares the clone record', async () => {
  const git = async () => ({ ok: true, stdout: '/clone/.git\n' });
  const found = await runnerRecordFile({ project: '/repo/wt', runGit: git, agentDir: '/agent' });
  assert.equal(found.file, nodePath.join('/clone/.git', 'gentle-ai', RECORD_FILE));
});

test('S2: outside git the record falls back to the agent directory, keyed by the project', async () => {
  const git = async () => ({ ok: false, stdout: '' });
  const found = await runnerRecordFile({ project: '/repo', runGit: git, agentDir: '/agent' });
  assert.equal(found.from, 'agent-dir');
  assert.ok(found.file.startsWith(nodePath.join('/agent', 'test-runners')));
  const other = await runnerRecordFile({ project: '/another', runGit: git, agentDir: '/agent' });
  assert.notEqual(found.file, other.file, 'two projects never share one key');
});

test('S2: with neither git nor an agent directory there is no path to write', async () => {
  const found = await runnerRecordFile({ project: '/repo', runGit: async () => ({ ok: false }) });
  assert.deepEqual(found, { file: null, from: 'none' });
});

test('S2: a missing, unreadable or malformed record is null, never a throw', async () => {
  assert.equal(await readRunnerRecord({ file: '/x.json', readFile: () => 'not json' }), null);
  assert.equal(await readRunnerRecord({ file: '/x.json', readFile: () => { throw new Error('nope'); } }), null);
  assert.equal(await readRunnerRecord({ file: '/x.json', readFile: () => JSON.stringify({ fingerprint: 'abc' }) }), null);
  assert.equal(await readRunnerRecord({ file: null, readFile: () => '{}' }), null);
});

test('S2: a well formed record comes back whole, and a write creates its directory first', async () => {
  const written = [];
  const made = [];
  const ok = await writeRunnerRecord({
    file: '/repo/.git/gentle-ai/test-runner.json',
    record: RECORD,
    mkdir: async (dir) => made.push(dir),
    writeFile: async (file, body) => written.push({ file, body }),
  });
  assert.equal(ok, true);
  assert.deepEqual(made, ['/repo/.git/gentle-ai']);
  assert.equal(JSON.parse(written[0].body).runner, 'node-test');
  assert.deepEqual(await readRunnerRecord({ file: '/x.json', readFile: () => written[0].body }), RECORD);
});

test('S2: a write that fails is false, and no record is no write at all', async () => {
  assert.equal(await writeRunnerRecord({ file: null, record: RECORD, writeFile: async () => {} }), false);
  assert.equal(await writeRunnerRecord({ file: '/x.json', record: null, writeFile: async () => {} }), false);
  assert.equal(await writeRunnerRecord({ file: '/x.json', record: RECORD, writeFile: async () => { throw new Error('disk'); } }), false);
});

test('S2: a record is current only when the same runner answers the same fingerprint', () => {
  const detected = { status: 'identified', runner: 'node-test', fingerprint: 'abc' };
  assert.equal(recordIsCurrent(RECORD, detected), true);
  assert.equal(recordIsCurrent(RECORD, { ...detected, fingerprint: 'other' }), false, 'the project changed');
  assert.equal(recordIsCurrent(RECORD, { ...detected, runner: 'cargo' }), false, 'another runner answered');
  assert.equal(recordIsCurrent(RECORD, { status: 'unidentified' }), false);
  assert.equal(recordIsCurrent(null, detected), false);
  assert.equal(recordIsCurrent({ ...RECORD, version: 1 }, detected), false, 'a record from another table version is no record');
});
