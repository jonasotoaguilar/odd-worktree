'use strict';
// S10 (video-generation): where a production's three roots live.

const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { describe, test } = require('node:test');

const { videoRoots, MESSAGES } = require('../../lib/video-generation/roots.js');

describe('the roots of a video production', () => {
  test('the project holds the workspace and the agent dir holds the cache and the models', () => {
    const roots = videoRoots({ ctx: { cwd: '/work/app' }, env: { PI_CODING_AGENT_DIR: '/home/p/.pi/agent' } });
    assert.deepEqual({ ...roots }, {
      workspaceRoot: path.join('/work/app', '.pi', 'video'),
      cacheRoot: path.join('/home/p/.pi/agent', 'video', 'cache'),
      installRoot: path.join('/home/p/.pi/agent', 'video', 'models'),
    });
  });

  test('without PI_CODING_AGENT_DIR the agent dir is the same default image-generation uses', () => {
    const roots = videoRoots({ ctx: { cwd: '/work/app' }, env: {} });
    assert.equal(roots.cacheRoot, path.join(os.homedir(), '.pi', 'agent', 'video', 'cache'));
  });

  test('the roots are frozen', () => {
    const roots = videoRoots({ ctx: { cwd: '/work/app' }, env: { PI_CODING_AGENT_DIR: '/a' } });
    assert.equal(Object.isFrozen(roots), true);
  });

  test('a missing or relative project directory is refused with one fixed sentence', () => {
    for (const ctx of [undefined, null, {}, { cwd: 'relative/dir' }, { cwd: 7 }]) {
      assert.throws(
        () => videoRoots({ ctx, env: { PI_CODING_AGENT_DIR: '/a' } }),
        (error) => error.code === 'cwd_invalid' && error.message === MESSAGES.cwd_invalid,
      );
    }
  });
});
