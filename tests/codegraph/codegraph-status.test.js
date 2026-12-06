'use strict';
// The index's own verdict (S3) through the public surface: one read of `codegraph status -j`, and the pure
// classification of what it printed. No real codegraph and no daemon runs here: the command is injected.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  STATUS_ARGS,
  classifyStatus,
  describeEngines,
  parseStatusReport,
  readStatus,
} = require('../../lib/codegraph/codegraph-status.ts');

/** A report shaped like the CLI's: the fields this decision reads, plus what it must ignore. */
function report(index, extra = {}) {
  return {
    initialized: true,
    version: '1.6.5',
    projectPath: '/repo',
    index: {
      builtWithVersion: '1.6.0',
      builtWithExtractionVersion: 25,
      currentExtractionVersion: 29,
      reindexRecommended: false,
      state: 'complete',
      pendingRefs: 0,
      ...index,
    },
    worktreeMismatch: null,
    ...extra,
  };
}

test('S3: an index built by an older extraction is rebuilt, and the verdict names both engines', () => {
  const verdict = classifyStatus(report({ reindexRecommended: true }));
  assert.equal(verdict.action, 'rebuild');
  assert.equal(verdict.reason, 'older-extraction');
  assert.deepEqual(verdict.engine, {
    builtWithVersion: '1.6.0',
    runningVersion: '1.6.5',
    builtExtraction: 25,
    currentExtraction: 29,
  });
});

test('S3: a build that died mid-index is rebuilt even when its stamp looks current', () => {
  assert.equal(classifyStatus(report({ state: 'failed' })).action, 'rebuild');
  assert.equal(classifyStatus(report({ state: 'partial' })).reason, 'index-not-complete');
});

test('S4: an index whose extraction is current is only synced', () => {
  const verdict = classifyStatus(report({ builtWithExtractionVersion: 29 }));
  assert.equal(verdict.action, 'sync');
  assert.equal(verdict.reason, 'current');
});

test('S3: a package version difference alone never rebuilds: upstream rebuilds for extraction, not for semver', () => {
  const verdict = classifyStatus(report({ builtWithVersion: '1.5.0', builtWithExtractionVersion: 29 }));
  assert.equal(verdict.action, 'sync');
  assert.equal(verdict.engine.builtWithVersion, '1.5.0');
});

test('S5: an index another process is writing is never touched', () => {
  assert.deepEqual(classifyStatus(report({ state: 'indexing' })).action, 'busy');
  assert.equal(classifyStatus(report({ reindexRecommended: true }, { rebuildInProgress: true })).action, 'busy');
});

test('S3: a report without an index object is not a verdict', () => {
  assert.equal(classifyStatus(undefined).action, 'unknown');
  assert.equal(classifyStatus({ initialized: true }).action, 'unknown');
  assert.equal(classifyStatus({ index: 'nope' }).action, 'unknown');
});

test('S3: only the JSON the command printed is a report', () => {
  assert.equal(parseStatusReport(''), undefined);
  assert.equal(parseStatusReport('not json'), undefined);
  assert.equal(parseStatusReport('null'), undefined);
  assert.equal(parseStatusReport('[]'), undefined);
  assert.deepEqual(parseStatusReport('{"index":{"state":"complete"}}'), { index: { state: 'complete' } });
});

test('S6: the two engines read as one clause, and nothing when the report carried neither', () => {
  assert.equal(describeEngines({ builtWithVersion: '1.6.0', runningVersion: '1.6.5', builtExtraction: 25, currentExtraction: 29 }),
    'built by 1.6.0 (extraction 25), running 1.6.5 (extraction 29)');
  assert.equal(describeEngines({}), '');
  assert.equal(describeEngines(undefined), '');
});

test('S3: a read that fails, times out or prints garbage is unknown, never a rebuild and never a current index', async () => {
  const cases = [
    { name: 'failed run', answer: { ok: false, stdout: '' } },
    { name: 'unreadable output', answer: { ok: true, stdout: 'boom' } },
    { name: 'empty output', answer: { ok: true, stdout: '' } },
  ];
  for (const each of cases) {
    const verdict = await readStatus({ cwd: '/repo', run: async () => each.answer });
    assert.equal(verdict.action, 'unknown', each.name);
  }
  const thrown = await readStatus({
    cwd: '/repo',
    run: async () => {
      throw new Error('boom');
    },
  });
  assert.equal(thrown.action, 'unknown');
});

test('S3: the read asks for the one command it needs, and answers with its verdict', async () => {
  const calls = [];
  const verdict = await readStatus({
    cwd: '/repo',
    run: async (args, cwd, timeoutMs) => {
      calls.push({ args, cwd, timeoutMs });
      return { ok: true, stdout: JSON.stringify(report({ reindexRecommended: true })) };
    },
  });
  assert.deepEqual(calls.map((call) => call.args), [STATUS_ARGS]);
  assert.deepEqual(calls.map((call) => call.cwd), ['/repo']);
  assert.equal(calls[0].timeoutMs > 0, true);
  assert.equal(verdict.action, 'rebuild');
});

test('S3: without a command seam or a project there is nothing to read', async () => {
  assert.equal((await readStatus({ cwd: '/repo' })).action, 'unknown');
  assert.equal((await readStatus({ run: async () => ({ ok: true, stdout: '{}' }) })).action, 'unknown');
});

test('S3: a report that carries only the two extraction stamps still asks for a rebuild', () => {
  // The sparse case: an older CLI prints built/current extraction but no verdict of its own.
  const sparse = report({ builtWithExtractionVersion: 25, currentExtractionVersion: 29 });
  delete sparse.index.reindexRecommended;
  assert.equal(classifyStatus(sparse).action, 'rebuild');

  // An index that predates stamping at all is stale, the way upstream treats a null stamp.
  const unstamped = report({ builtWithExtractionVersion: null });
  delete unstamped.index.reindexRecommended;
  assert.equal(classifyStatus(unstamped).action, 'rebuild');

  // An explicit verdict from the report is never second-guessed.
  const explicit = report({ builtWithExtractionVersion: 25, currentExtractionVersion: 29, reindexRecommended: false });
  assert.equal(classifyStatus(explicit).action, 'sync');
});
