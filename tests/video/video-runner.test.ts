'use strict';
// video-generation: the child-process seam. Real children, fixed argv, no shell.

const assert = require('node:assert/strict');
const { describe, test } = require('node:test');

const { createRunner } = require('../../lib/video-generation/runner.ts');

const run = createRunner();
const node = process.execPath;

describe('the process seam', () => {
  test('a clean exit resolves with status 0 and its output', async () => {
    const result = await run(node, ['-e', 'process.stdout.write("out");process.stderr.write("err")'], { timeoutMs: 20_000 });
    assert.deepEqual({ status: result.status, stdout: result.stdout, stderr: result.stderr, error: result.error }, {
      status: 0, stdout: 'out', stderr: 'err', error: null,
    });
  });

  test('stdin carries the input and the argument list does not', async () => {
    const result = await run(node, ['-e', 'process.stdin.pipe(process.stdout)'], { timeoutMs: 20_000, input: 'hola mundo' });
    assert.equal(result.stdout, 'hola mundo');
    assert.equal(result.status, 0);
  });

  test('there is no shell: a metacharacter in an argument stays a literal argument', async () => {
    const result = await run(node, ['-e', 'process.stdout.write(process.argv[1])', '$(echo injected); ls'], { timeoutMs: 20_000 });
    assert.equal(result.stdout, '$(echo injected); ls');
  });

  test('a non-zero exit is a result, never a throw', async () => {
    const result = await run(node, ['-e', 'process.exit(3)'], { timeoutMs: 20_000 });
    assert.equal(result.status, 3);
    assert.equal(result.error, null);
  });

  test('a missing binary resolves with an error and no status', async () => {
    const result = await run('definitely-not-a-binary-xyz', [], { timeoutMs: 20_000 });
    assert.equal(result.status, null);
    assert.equal(result.error.code, 'ENOENT');
  });

  test('a child that outlives the timeout is killed and reported as a timeout', async () => {
    const started = Date.now();
    const result = await run(node, ['-e', 'setTimeout(()=>{},60000)'], { timeoutMs: 300 });
    assert.equal(result.status, null);
    assert.equal(result.error.message, 'timeout');
    assert.ok(Date.now() - started < 10_000);
  });

  test('output is capped to the last bytes so a runaway child cannot fill memory', async () => {
    const small = createRunner({ maxOutputBytes: 16 });
    const result = await small(node, ['-e', 'process.stdout.write("a".repeat(1000)+"END")'], { timeoutMs: 20_000 });
    assert.equal(result.stdout.length, 16);
    assert.ok(result.stdout.endsWith('END'));
  });

  test('every malformed call resolves with an error and starts nothing', async () => {
    const bad = [
      ['', [], { timeoutMs: 1000 }],
      ['x\0y', [], { timeoutMs: 1000 }],
      [node, 'not-an-array', { timeoutMs: 1000 }],
      [node, [1], { timeoutMs: 1000 }],
      [node, [], {}],
      [node, [], { timeoutMs: 0 }],
      [node, [], { timeoutMs: 3_600_001 }],
      [node, [], { timeoutMs: 1000, input: 5 }],
      [node, [], { timeoutMs: 1000, cwd: '' }],
    ];
    for (const [bin, argv, options] of bad) {
      const result = await run(bin, argv, options);
      assert.equal(result.status, null);
      assert.ok(result.error instanceof Error);
    }
  });

  test('an abort kills the child and resolves as aborted, never as a timeout or a failure', async () => {
    const controller = new AbortController();
    const started = Date.now();
    const pending = run(node, ['-e', 'setTimeout(()=>{},60000)'], { timeoutMs: 60000, signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    const result = await pending;

    assert.equal(result.status, null);
    assert.equal(result.error.message, 'aborted');
    assert.ok(Date.now() - started < 10_000, 'the child was killed instead of being waited out');
  });

  test('a signal that already aborted starts no child at all', async () => {
    const controller = new AbortController();
    controller.abort();
    // The script would create a file if it ever ran, so the file's absence is the proof.
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const marker = path.join(os.tmpdir(), `odd-runner-aborted-${process.pid}-${Date.now()}`);
    const result = await run(node, ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`], {
      timeoutMs: 60_000,
      signal: controller.signal,
    });

    assert.equal(result.status, null);
    assert.equal(result.error.message, 'aborted');
    assert.equal(require('node:fs').existsSync(marker), false, 'nothing ran behind a cancelled caller');
  });
});
