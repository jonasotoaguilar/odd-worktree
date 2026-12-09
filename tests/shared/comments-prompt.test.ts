'use strict';
// S1-S6 (comments-plus): the `## Code comments` section, its append-only injection, and the two
// sessions it reaches — the primary one and the `gentle-ai-worker` children. The text is the
// contract, so it is asserted verbatim, against the block the user approved in the feature
// document and not against whatever the file happens to say today.
const { test, describe, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const prompt = require('../../lib/shared/comments-prompt.ts');
const { SHELL_SLOT, defaultShellApi, loadExtension } = require('../fixtures/load-extension.ts');

const PROMPT_DIR = path.resolve(__dirname, '..', '..', 'assets', 'prompts', 'comments');
const SECTION_FILE = path.join(PROMPT_DIR, 'code-comments.md');

// S1, byte for byte.
const SPEC_SECTION = [
  '## Code comments',
  '',
  '1. Add a comment only if omitting it would hide a non-obvious fact needed to use or change the code correctly.',
  '2. State that fact next to the code. Keep task IDs, request quotes, and decision history in the project records. A comment must make sense without opening a reference.',
].join('\n');

const MARKER = '## Code comments';

// The two prompt switches the extension reads from the ambient environment. They are cleared for
// the length of this suite, so a run inside a subagent child, or under `ODD_WORKTREE_PROMPT=0`,
// asserts the same cases as any other.
const savedEnv = { child: process.env.GENTLE_PI_AGENTS_CHILD, prompt: process.env.ODD_WORKTREE_PROMPT };
delete process.env.GENTLE_PI_AGENTS_CHILD;
delete process.env.ODD_WORKTREE_PROMPT;
after(() => {
  for (const [key, value] of [['GENTLE_PI_AGENTS_CHILD', savedEnv.child], ['ODD_WORKTREE_PROMPT', savedEnv.prompt]]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const savedSlot = globalThis[SHELL_SLOT];
afterEach(() => {
  if (savedSlot === undefined) delete globalThis[SHELL_SLOT];
  else globalThis[SHELL_SLOT] = savedSlot;
});

// The argv a delegated child carries: the subagent directory its own process was started in.
const CHILD_ENV = Object.freeze({ GENTLE_PI_AGENTS_CHILD: '1' });

// The directory the host makes for one child (mkdtemp: the agent name, then one random token),
// and the argument list it builds for it (lib/agents-runner.ts, childArguments).
const childDirs = [];
after(() => {
  for (const dir of childDirs) fs.rmSync(dir, { recursive: true, force: true });
});
const promptFileOf = (agent) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `gentle-pi-subagent-${agent}-`));
  childDirs.push(dir);
  return path.join(dir, 'instructions.md');
};
const argvOf = (agent) => ['node', '--mode', 'rpc', '--append-system-prompt', promptFileOf(agent)];

const primaryEvent = (options) => ({ systemPromptOptions: options });
const run = (event, deps = {}) => prompt.appendCommentsSection(event, deps);

describe('the section text (S1)', () => {
  test('the injected block is exactly the specified text', () => {
    const options: any = {};
    assert.equal(run(primaryEvent(options), { env: {} }), undefined);
    assert.equal(options.appendSystemPrompt, SPEC_SECTION);
  });

  test('the text is prose on disk, and the module injects what the file holds', () => {
    assert.ok(fs.existsSync(SECTION_FILE), 'the section file exists');
    assert.equal(fs.readFileSync(SECTION_FILE, 'utf8').trim(), SPEC_SECTION);
    assert.equal(prompt.SECTION, SPEC_SECTION);
  });

  test('the file opens with the heading that makes the injection idempotent', () => {
    assert.ok(SPEC_SECTION.startsWith(MARKER));
    assert.equal(prompt.SECTION_MARKER, MARKER);
  });
});

describe('the heading-only fallback (S5)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comments-prompt-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('a missing, empty, unreadable or foreign file falls back to the heading alone', () => {
    assert.equal(prompt.FALLBACK, MARKER, 'the fallback is the heading and nothing else');
    const empty = path.join(dir, 'empty.md');
    fs.writeFileSync(empty, '\n');
    const foreign = path.join(dir, 'foreign.md');
    fs.writeFileSync(foreign, '# Something else\n\nNo heading here.');
    for (const file of [path.join(dir, 'missing.md'), empty, foreign, dir]) {
      assert.doesNotThrow(() => prompt.readPromptFile(file));
      assert.equal(prompt.readPromptFile(file), null, file);
      assert.equal(prompt.sectionFromFile(file, prompt.FALLBACK), MARKER, file);
    }
  });
});

describe('append-only injection (S3)', () => {
  test('an empty option receives the block and nothing is assigned elsewhere', () => {
    const options = {};
    run(primaryEvent(options), { env: {} });
    assert.deepEqual(options, { appendSystemPrompt: SPEC_SECTION });
  });

  test('a harness text without the ODD worktrees block stays the verbatim prefix', () => {
    const harness = 'You are Pi.\n\nUse the tools.';
    const options = { appendSystemPrompt: harness };
    run(primaryEvent(options), { env: {} });
    assert.ok(options.appendSystemPrompt.startsWith(harness), 'every existing byte is the prefix');
    assert.equal(options.appendSystemPrompt, `${harness}\n\n${SPEC_SECTION}`);
  });

  test('the ODD worktrees block, already there, stays the verbatim prefix', () => {
    const worktrees = '## ODD worktrees\n\nEvery ODD is always worked in its own worktree.';
    const options = { appendSystemPrompt: worktrees };
    run(primaryEvent(options), { env: {} });
    assert.ok(options.appendSystemPrompt.startsWith(worktrees), 'the earlier block is untouched');
    assert.equal(options.appendSystemPrompt, `${worktrees}\n\n${SPEC_SECTION}`);
  });

  test('a trailing newline keeps the separator minimal, and a blank line adds none', () => {
    for (const existing of ['You are Pi.\n', 'You are Pi.\n\n']) {
      const options = { appendSystemPrompt: existing };
      run(primaryEvent(options), { env: {} });
      // One separator only: the newline the text has, or the newline pair it lacks.
      assert.equal(options.appendSystemPrompt, `${existing}${existing.endsWith('\n\n') ? '' : '\n'}${SPEC_SECTION}`, JSON.stringify(existing));
    }
  });

  test('never returns or assigns systemPrompt', () => {
    const event = { systemPromptOptions: {}, systemPrompt: 'harness-owned' };
    const returned = run(event, { env: {} });
    assert.equal(returned, undefined);
    assert.equal(event.systemPrompt, 'harness-owned');
    assert.ok(!('systemPrompt' in event.systemPromptOptions));
  });
});

describe('the sessions it reaches (S4)', () => {
  test('the primary session gets the block', () => {
    const options: any = {};
    run(primaryEvent(options), { env: {} });
    assert.equal(options.appendSystemPrompt, SPEC_SECTION);
  });

  test('a named-agent event gets nothing', () => {
    for (const event of [
      { agentName: 'worker', systemPromptOptions: {} },
      { agent: 'worker', systemPromptOptions: {} },
      { agent: { name: 'worker' }, systemPromptOptions: {} },
      { name: 'worker', systemPromptOptions: {} },
      { subagent: { name: 'worker' }, systemPromptOptions: {} },
    ] as any[]) {
      run(event, { env: {} });
      assert.equal(event.systemPromptOptions.appendSystemPrompt, undefined, JSON.stringify(event));
    }
  });

  test('a gentle-ai-worker child gets the block', () => {
    const options: any = {};
    run(primaryEvent(options), { env: CHILD_ENV, argv: argvOf('gentle-ai-worker') });
    assert.equal(options.appendSystemPrompt, SPEC_SECTION);
  });

  test('every other child agent gets nothing', () => {
    for (const agent of ['gentle-ai-explore', 'gentle-ai-verify', 'jd-fix-agent', 'jd-judge-a', 'review-1', 'unknown-agent']) {
      const options: any = {};
      run(primaryEvent(options), { env: CHILD_ENV, argv: argvOf(agent) });
      assert.equal(options.appendSystemPrompt, undefined, agent);
    }
  });

  test('a child named after the worker is not the worker', () => {
    // The shared role parser matches by prefix on purpose; this block reaches the worker alone.
    for (const agent of ['gentle-ai-worker-review', 'gentle-ai-worker2', 'gentle-ai-worker-fix']) {
      const options: any = {};
      run(primaryEvent(options), { env: CHILD_ENV, argv: argvOf(agent) });
      assert.equal(options.appendSystemPrompt, undefined, agent);
    }
    assert.equal(prompt.workerChildOf(argvOf('gentle-ai-worker')), true);
  });

  test('an argument that only mentions a worker path is not the child identity', () => {
    const explore = promptFileOf('gentle-ai-explore');
    const worker = promptFileOf('gentle-ai-worker');
    for (const extra of [
      'Read /tmp/gentle-pi-subagent-gentle-ai-worker-a1B2c3/agent.md for context.',
      worker,
      '/tmp/gentle-pi-subagent-gentle-ai-worker-a1B2c3/instructions.md',
      'instructions.md',
    ]) {
      const options: any = {};
      const argv = ['node', '--append-system-prompt', explore, extra];
      run(primaryEvent(options), { env: CHILD_ENV, argv });
      assert.equal(options.appendSystemPrompt, undefined, extra);
      assert.equal(prompt.workerChildOf(argv), false, extra);
    }
  });

  test('a worker-shaped prompt the host never made is not a child', () => {
    const missing = path.join(os.tmpdir(), 'gentle-pi-subagent-gentle-ai-worker-Z9yX8w', 'instructions.md');
    assert.equal(prompt.workerChildOf(['node', '--append-system-prompt', missing]), false);
  });

  test('the flag is what carries the identity, not the shape of any argument', () => {
    const worker = promptFileOf('gentle-ai-worker');
    assert.equal(prompt.workerChildOf(['node', worker]), false, 'no flag');
    assert.equal(prompt.workerChildOf(['node', '--append-system-prompt', 'You are a worker.']), false, 'inline text');
    assert.equal(prompt.workerChildOf(['node', '--append-system-prompt']), false, 'flag with no value');
    assert.equal(prompt.workerChildOf(['node', '--append-system-prompt', worker]), true);
  });

  test('a child whose agent cannot be read from its argv gets nothing', () => {
    for (const argv of [undefined, [], ['node', '/tmp/elsewhere/instructions.md'], ['node', '/tmp/gentle-pi-subagent-/x']]) {
      const options: any = {};
      run(primaryEvent(options), { env: CHILD_ENV, argv });
      assert.equal(options.appendSystemPrompt, undefined, JSON.stringify(argv));
    }
  });

  test('a child worker in an ODD worktree is still the primary session\'s switch, not its own', () => {
    const options = { appendSystemPrompt: 'You are Pi.' };
    run(primaryEvent(options), { env: CHILD_ENV, argv: argvOf('gentle-ai-worker') });
    assert.ok(options.appendSystemPrompt.startsWith('You are Pi.'), 'the child text stays the prefix');
  });
});

describe('idempotency and fail-safety (S5)', () => {
  test('two runs leave exactly one occurrence', () => {
    const options: any = {};
    run(primaryEvent(options), { env: {} });
    const once = options.appendSystemPrompt;
    run(primaryEvent(options), { env: {} });
    assert.equal(options.appendSystemPrompt, once);
    assert.equal(once.split(MARKER).length - 1, 1, 'one occurrence');
  });

  test('a block already in the text is not added again, whatever precedes it', () => {
    const existing = `## ODD worktrees\n\nx\n\n${SPEC_SECTION}\n`;
    const options = { appendSystemPrompt: existing };
    run(primaryEvent(options), { env: {} });
    assert.equal(options.appendSystemPrompt, existing);
  });

  test('a block the host already carries in systemPrompt is not appended again', () => {
    const replacement = `## Identity\n\n${SPEC_SECTION}\n`;
    const options = { appendSystemPrompt: 'You are Pi.' };
    run({ systemPrompt: replacement, systemPromptOptions: options }, { env: {} });
    assert.equal(options.appendSystemPrompt, 'You are Pi.', 'nothing is appended');
    const assembled = replacement + options.appendSystemPrompt;
    assert.equal(assembled.split(MARKER).length - 1, 1, 'one occurrence in the assembled prompt');
  });

  test('no event, no options and a malformed option never throw', () => {
    for (const event of [undefined, null, {}, { systemPromptOptions: null }, { systemPromptOptions: 'text' }, { systemPromptOptions: [] }, { systemPromptOptions: { appendSystemPrompt: 42 } }]) {
      assert.doesNotThrow(() => run(event, { env: {} }), JSON.stringify(event));
      assert.doesNotThrow(() => run(event), JSON.stringify(event));
    }
    assert.doesNotThrow(() => run(primaryEvent({}), null));
  });
});

describe('no environment escape (S6)', () => {
  test('ODD_WORKTREE_PROMPT=0 keeps disabling only the blocks that honour it', () => {
    const options: any = {};
    run(primaryEvent(options), { env: { ODD_WORKTREE_PROMPT: '0' } });
    assert.equal(options.appendSystemPrompt, SPEC_SECTION);
  });
});

// S2/S4: the switch is the only control, and the extension wires the block under it.
describe('the extension under the switch (S2)', () => {
  /** A shell API whose own-store `modules` document is the one handed in. */
  async function load(modules) {
    const shellApi = defaultShellApi();
    const document = modules === undefined ? undefined : { ...modules };
    shellApi.api.createStore = () => ({
      get: (key, fallback) => (key === 'modules' && document !== undefined ? document : fallback),
      set: () => {},
      delete: () => {},
    });
    globalThis[SHELL_SLOT] = shellApi.api;
    return loadExtension({});
  }

  async function promptOf(loaded) {
    const options: any = {};
    for (const [name, handler] of loaded.hooks) {
      if (name === 'before_agent_start') await handler({ systemPromptOptions: options }, { cwd: os.tmpdir() });
    }
    return options.appendSystemPrompt ?? '';
  }

  test('On: the primary session gets the block, once', async () => {
    const text = await promptOf(await load({ comments: true }));
    assert.equal(text, SPEC_SECTION);
    assert.equal(text.split(MARKER).length - 1, 1, 'one occurrence');
  });

  test('Off, unset or a value that is not exactly true: no occurrence anywhere', async () => {
    for (const modules of [undefined, {}, { comments: false }, { comments: 'yes' }, { comments: 1 }, { codegraph: true, worktrees: true, skills: true }]) {
      const text = await promptOf(await load(modules));
      assert.doesNotMatch(text, /## Code comments/, JSON.stringify(modules));
    }
  });
});
