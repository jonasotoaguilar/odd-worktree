'use strict';
// S1/T8: separate processes, each paused right before its append, must never lose an
// acknowledged create. This is the release blocker the publish gate reproduced.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const store = require('../../lib/tasks/tasks-board-store.ts');

test('S1/T8: 16 pre-append snapshots cannot lose acknowledged creates', { timeout: 20_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-process-'));
  const file = path.join(dir, store.BOARD_FILE_NAME);
  const children = [];
  t.after(() => {
    for (const child of children) child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const worker = `
    const fs = require('node:fs');
    const store = require('./lib/tasks/tasks-board-store.ts');
    const board = require('./lib/tasks/tasks-board.ts');
    const [file, title] = process.argv.slice(1);
    const append = fs.appendFileSync;
    let first = true;
    fs.appendFileSync = (target, ...args) => {
      if (first && target === file) {
        first = false;
        fs.writeSync(1, 'ready\\n');
        fs.readSync(0, Buffer.alloc(1), 0, 1, null);
      }
      return append(target, ...args);
    };
    store.updateBoard(file, b => board.createTask(b, { title }, Date.now()))
      .then(result => console.log(JSON.stringify(result)));
  `;
  const writers = Array.from({ length: 16 }, (_, i) => {
    const child = spawn(process.execPath, ['-e', worker, file, `task ${i}`], {
      cwd: path.join(__dirname, '..', '..'),
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    children.push(child);
    return { child, done: once(child, 'close'), lines: createInterface({ input: child.stdout })[Symbol.asyncIterator]() };
  });
  for (const { lines } of writers) assert.equal((await lines.next()).value, 'ready');
  const acknowledged = [];
  for (const { child, done, lines } of writers) {
    child.stdin.end('x');
    const text = (await lines.next()).value;
    const result = JSON.parse(text);
    assert.deepEqual(await done, [0, null]);
    assert.equal(result.ok, true, result.error);
    acknowledged.push([result.board.tasks.find((task) => task.title.startsWith('task ')).title, result.board.tasks.length]);
  }
  const final = store.readBoard(file);
  assert.equal(final.ok, true, final.error);
  assert.equal(final.board.tasks.length, 16, 'every acknowledged create is readable');
  assert.equal(new Set(final.board.tasks.map((task) => task.id)).size, 16, 'under a distinct id');
});
