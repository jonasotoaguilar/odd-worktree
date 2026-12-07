'use strict';
// S7: the `## ODD worktrees` section and its append-only injection. The text is the
// contract, so it is asserted verbatim. There is exactly ONE section, for the primary
// session only: a child gets none of it.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');

const prompt = require('../../lib/odd/odd-worktrees-prompt.ts');

const fs = require('node:fs');
const path = require('node:path');

const PROMPT_DIR = path.resolve(__dirname, '..', '..', 'assets', 'prompts', 'worktree');
const SECTION_FILE = path.join(PROMPT_DIR, 'odd-worktrees.md');
const SECTION = fs.readFileSync(SECTION_FILE, 'utf8').trim();

// The argv-free child switch: a subagent child runs with this environment.
const CHILD_ENV = { GENTLE_PI_AGENTS_CHILD: '1' };

const savedEnv = { ...process.env };
after(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(savedEnv)) process.env[key] = value;
});

function clearEnv() {
  delete process.env.ODD_WORKTREE_PROMPT;
  delete process.env.GENTLE_PI_AGENTS_CHILD;
}

function run(event, deps = {}) {
  return prompt.appendOddWorktreesSection(event, deps);
}

const primaryEvent = (options) => ({ systemPromptOptions: options });

describe('section text', () => {
  test('the section is exactly the specified text', () => {
    const options: any = {};
    assert.equal(run(primaryEvent(options), { env: {} }), undefined);
    assert.equal(options.appendSystemPrompt, SECTION);
  });
});

describe('append-only injection', () => {
  test('existing harness text is preserved verbatim and the block follows it', () => {
    const harness = 'You are Pi.\n\nUse the tools.';
    const options = { appendSystemPrompt: harness };
    run(primaryEvent(options), { env: {} });
    assert.ok(options.appendSystemPrompt.startsWith(harness), 'existing text is the prefix');
    assert.equal(options.appendSystemPrompt, `${harness}\n\n${SECTION}`);
  });

  test('a trailing newline in the existing text keeps the separator minimal', () => {
    const harness = 'You are Pi.\n';
    const options = { appendSystemPrompt: harness };
    run(primaryEvent(options), { env: {} });
    assert.equal(options.appendSystemPrompt, `${harness}\n${SECTION}`);
  });

  test('never returns or assigns systemPrompt', () => {
    const event = { systemPromptOptions: {}, systemPrompt: 'harness-owned' };
    const returned = run(event, { env: {} });
    assert.equal(returned, undefined);
    assert.equal(event.systemPrompt, 'harness-owned');
    assert.ok(!('systemPrompt' in event.systemPromptOptions));
  });

  test('idempotent across two calls', () => {
    const options: any = {};
    run(primaryEvent(options), { env: {} });
    const once = options.appendSystemPrompt;
    run(primaryEvent(options), { env: {} });
    assert.equal(options.appendSystemPrompt, once);
    assert.equal(options.appendSystemPrompt, SECTION);
  });
});

describe('session gating', () => {
  test('a named agent gets nothing', () => {
    for (const event of [
      { agentName: 'worker', systemPromptOptions: {} },
      { agent: 'worker', systemPromptOptions: {} },
      { agent: { name: 'worker' }, systemPromptOptions: {} },
      { name: 'worker', systemPromptOptions: {} },
      { subagent: { name: 'worker' }, systemPromptOptions: {} },
    ] as any) {
      run(event, { env: {} });
      assert.equal(event.systemPromptOptions.appendSystemPrompt, undefined);
    }
  });

  test('a GENTLE_PI_AGENTS_CHILD session gets nothing, whatever agent it is', () => {
    clearEnv();
    process.env.GENTLE_PI_AGENTS_CHILD = '1';
    for (const argv of [undefined, ['node', '/tmp/gentle-pi-subagent-gentle-ai-worker-ab12cd/instructions.md']]) {
      const options: any = {};
      run(primaryEvent(options), { env: process.env, argv });
      assert.equal(options.appendSystemPrompt, undefined);
    }
    const options: any = {};
    run(primaryEvent(options), { env: CHILD_ENV });
    assert.equal(options.appendSystemPrompt, undefined);
  });

  test('ODD_WORKTREE_PROMPT=0 suppresses the block entirely', () => {
    clearEnv();
    process.env.ODD_WORKTREE_PROMPT = '0';
    const options: any = {};
    run(primaryEvent(options), { env: process.env });
    assert.equal(options.appendSystemPrompt, undefined);
  });

  test('missing systemPromptOptions is a no-op that never throws', () => {
    assert.doesNotThrow(() => run({}, { env: {} }));
    assert.doesNotThrow(() => run(undefined, { env: {} }));
    assert.doesNotThrow(() => run({ systemPromptOptions: null }, { env: {} }));
  });
});

describe('extension wiring (T3)', () => {
  test('before_agent_start appends the section to the prompt options', async () => {
    clearEnv();
    const { loadExtension } = require('../fixtures/load-extension.ts');
    const { hooks } = await loadExtension({});
    const handlers = hooks.filter(([name]) => name === 'before_agent_start').map(([, handler]) => handler);
    assert.ok(handlers.length >= 1, 'the section has a before_agent_start handler');
    const options: any = {};
    for (const handler of handlers) await handler({ systemPromptOptions: options }, { cwd: os.tmpdir() });
    assert.equal(options.appendSystemPrompt, SECTION, 'the injected block is the one exact section, appended once');
    for (const handler of handlers) assert.doesNotThrow(() => handler({}, {}));
  });
});

describe('the section is prose on disk', () => {
  test('the section lives in its own Markdown file and is what gets injected', () => {
    assert.ok(fs.existsSync(SECTION_FILE), 'the section file exists');
    assert.equal(prompt.SECTION, SECTION);
  });

  test('the file opens with the section heading that makes injection idempotent', () => {
    assert.ok(SECTION.startsWith('## ODD worktrees'), SECTION.split('\n')[0]);
  });

  test('the one section promises no CodeGraph work', () => {
    assert.doesNotMatch(SECTION, /codegraph/i);
  });

  test('the section leaves the worktree path and the ODD rule to the tools', () => {
    const prose = SECTION.replace(/\s+/g, ' ');
    // `worktree_list` says each row's last segment is the ODD and
    // `worktree_create` says where it puts the checkout, so the prompt never
    // spends a token on either.
    assert.doesNotMatch(SECTION, /<repo-parent>/);
    assert.doesNotMatch(prose, /directory IS the ODD/);
    assert.doesNotMatch(prose, /worktrees\//);
    assert.doesNotMatch(prose, /defaults to the branch/i);
    assert.doesNotMatch(prose, /first segment/i);
    assert.doesNotMatch(prose, /<name>/);
  });

  test('the section stays inside the token budget it was shortened to', () => {
    // 1,000 B is the budget this block holds. It moved from 900 B for two rules the human
    // asked for: the scope of each root (`workspace_root` only for a worktree of this clone,
    // `repository_root` for another repository, neither for the same checkout) and the
    // concrete pull step in the primary checkout instead of updating the default branch.
    // Both are stated once, in the paragraph that owns them; nothing else grew. A scope or a
    // gate a tool already declares is not repeated here, so this is the whole of the increase
    // and anything above it is a rule that has to be argued for.
    const bytes = Buffer.byteLength(SECTION, 'utf8');
    assert.ok(bytes <= 1000, `${bytes} B, at most 1000 B`);
  });

  test('the section never instructs the agent to warp', () => {
    assert.doesNotMatch(SECTION, /worktree_warp/);
    assert.doesNotMatch(SECTION, /move the session/i);
  });
});

// The policy the block states, in its four paragraphs.
describe('the section states the worktree policy', () => {
  const prose = () => SECTION.replace(/\s+/g, ' ');

  test('the work happens in a worktree, and the rule is the first write, the session\'s or an agent\'s', () => {
    const text = prose();
    assert.match(text, /Every write goes in a worktree, whatever the size of the task, a one-line fix included\. Never write in the primary checkout or on the default branch\./, text);
    assert.doesNotMatch(text, /An ODD writes/, 'no task size decides whether the rule applies');
    assert.match(text, /Reading anywhere is fine; a request that stays read-only needs no worktree\./, text);
    // The condition is the first write, whoever makes it: in full delegation the
    // primary session never calls `edit` or `write` itself.
    assert.match(text, /Before the first write, yours or an agent's:/, text);
    assert.doesNotMatch(text, /Before your first `edit` or `write`/, text);
    // The rule is the premise: it opens the section, before the steps that apply it.
    assert.ok(text.indexOf('Never write in the primary checkout') < text.indexOf('Before the first write'), text);
  });

  test('the two steps find the worktree and create it, and delegation names where the work lives', () => {
    const text = prose();
    assert.match(text, /1\. `worktree_list`: if the ODD has a worktree, work there\./, text);
    assert.match(text, /2\. If not, `worktree_create` \(`copy_changes: true` when the current checkout's pending changes belong to that work\)\./, text);
    assert.match(text, /Delegate to where the work lives: `workspace_root` for a worktree of this clone, `repository_root` for another repository, neither for the same checkout\./, text);
    // What each parameter accepts, and the consent `repository_root` needs, are that
    // tool's own declaration and the runtime gate behind it: the block names the choice.
    assert.doesNotMatch(text, /confirmation/, 'the prompt states the choice, not the gate');
    assert.doesNotMatch(text, /and its worktrees/, 'the scope of `workspace_root` is its declaration\'s');
    // The rule is where the work lives, never the worktree list: an independent
    // repository is not one of this clone's checkouts.
    assert.doesNotMatch(text, /reading or writing/, 'the reason for the delegation decides nothing');
    assert.doesNotMatch(text, /3\. Pass that worktree/, 'delegation is not a step of the write path');
  });

  test('one ODD, one worktree, and the independent units run in parallel agents', () => {
    const text = prose();
    assert.match(text, /One ODD, one worktree: a request and its follow-ups share it, an unrelated request gets its own\./, text);
    assert.match(text, /Independent units run in parallel agents, never two on the same file\./, text);
    assert.doesNotMatch(text, /area of work/i, 'the unit is a request, never an area of the code');
    assert.doesNotMatch(text, /same or different worktrees/, 'one ODD has one worktree, so the choice does not exist');
  });

  test('after the merge the pull lands in the primary checkout; only the removal waits for a dirty tree or a session standing there', () => {
    const text = prose();
    assert.match(text, /After the merge, `git pull` the default branch in the primary checkout \(usually main\), then remove the worktree \(keep its branch\) unless its tree is dirty or a session is standing in it\./, text);
    assert.doesNotMatch(text, /never remove/i);
  });

  // The rule only: no removal mechanism reaches the agent, because none is the
  // agent's. This is the whole point of the paragraph.
  test('the section names no removal mechanism', () => {
    assert.doesNotMatch(SECTION, /ctrl\+d|git worktree remove|worktree_remove|\/warp/);
  });
});
