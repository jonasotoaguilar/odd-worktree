'use strict';
// L23: `commonDirFromFs` — the git common dir from pure synchronous `fs` reads.
//
// The tasks board's PR capture must read the journal the instant a `gh pr create` result
// arrives, before any await, and `spawnSync('git')` there would freeze the host's event
// loop. This helper follows what git itself writes: a checkout has a `.git` directory, a
// linked worktree has a `.git` file naming its git dir, and that git dir carries a
// `commondir` file naming the common dir. Real repositories only; every assertion goes
// through the exported function and is compared against `git rev-parse`'s own answer.

const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const git = require('../../lib/worktree/worktree-git.ts');

const roots = [];
after(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
});

function scratch(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  roots.push(dir);
  return dir;
}

function run(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function makeRepo(name) {
  const dir = scratch(`worktree-git-${name}-`);
  run(dir, ['init', '-q']);
  run(dir, ['config', 'user.email', 'test@example.com']);
  run(dir, ['config', 'user.name', 'Test']);
  run(dir, ['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  run(dir, ['add', '.']);
  run(dir, ['commit', '-q', '-m', 'init']);
  return dir;
}

// What git itself answers, resolved the way `--git-common-dir` documents it: a relative
// answer is relative to the invocation's cwd.
function gitCommonDir(cwd) {
  const raw = run(cwd, ['rev-parse', '--git-common-dir']);
  return fs.realpathSync(path.isAbsolute(raw) ? raw : path.resolve(cwd, raw));
}

describe('commonDirFromFs', { concurrency: false }, () => {
  test('a plain checkout answers its .git directory, from the root and from a subdirectory', () => {
    const root = makeRepo('plain');
    assert.equal(git.commonDirFromFs(root), gitCommonDir(root));
    assert.equal(git.commonDirFromFs(root), fs.realpathSync(path.join(root, '.git')));

    const sub = path.join(root, 'src', 'deep');
    fs.mkdirSync(sub, { recursive: true });
    assert.equal(git.commonDirFromFs(sub), gitCommonDir(sub), 'a subdirectory walks up to its checkout');
  });

  test('a linked worktree answers the main checkout\'s common dir, from the root and a subdirectory', () => {
    const main = makeRepo('linked');
    const worktree = path.join(scratch('worktree-git-linked-wt-'), 'wt');
    run(main, ['worktree', 'add', '-q', '-b', 'linked-branch', worktree]);
    assert.equal(git.commonDirFromFs(worktree), gitCommonDir(worktree));
    assert.equal(git.commonDirFromFs(worktree), gitCommonDir(main), 'both checkouts meet on the same journal');
    assert.notEqual(git.commonDirFromFs(worktree), fs.realpathSync(path.join(worktree, '.git')));

    const sub = path.join(worktree, 'nested');
    fs.mkdirSync(sub, { recursive: true });
    assert.equal(git.commonDirFromFs(sub), gitCommonDir(worktree));
  });

  test('a directory outside every repository is an error, never a guess', () => {
    const outside = scratch('worktree-git-outside-');
    assert.throws(() => git.commonDirFromFs(outside), /not a git repository/);
  });
});

// L24: `sameCommonDir` — the PR capture confirms with git the repository its arrival snapshot
// located, and the two spellings are one repository only after both resolve through the
// filesystem: a symlinked checkout is the same board, another checkout is not.
describe('sameCommonDir', { concurrency: false }, () => {
  test('two spellings of one repository agree and another checkout does not', () => {
    const root = makeRepo('same-common');
    const other = makeRepo('same-common-other');
    const link = path.join(scratch('worktree-git-same-common-link-'), 'linked');
    fs.symlinkSync(root, link);
    assert.equal(git.sameCommonDir(git.commonDirFromFs(link), gitCommonDir(root)), true);
    assert.equal(git.sameCommonDir(path.join(root, '.git'), fs.realpathSync(path.join(link, '.git'))), true);
    assert.equal(git.sameCommonDir(git.commonDirFromFs(other), gitCommonDir(root)), false);
  });

  test('a value that is not a path is never the same repository', () => {
    const root = makeRepo('same-common-bad');
    for (const bad of [null, undefined, '', 7, {}]) {
      assert.equal(git.sameCommonDir(bad, git.commonDirFromFs(root)), false);
      assert.equal(git.sameCommonDir(git.commonDirFromFs(root), bad), false);
    }
  });
});
