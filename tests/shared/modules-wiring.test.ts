'use strict';
// S1/S2 (modular-tools): what the extension registers for each setting of the two module
// switches. The switches are read ONCE, when the extension registers, from the shell API's
// store, and a missing document leaves all three out. The shared test bridge
// (`fixtures/load-extension.js`) stores them On, so every other suite in this package loads the
// whole thing; the cases here hand their own document in.
const { test, describe, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { SHELL_SLOT, defaultShellApi, loadExtension } = require('../fixtures/load-extension.ts');
// The channel the two worktree refusals are pieces of (`lib/extension-support/process-slot.ts`): what a
// load contributes is read here, because the pieces live on a process-wide slot rather than on the host.
const { piecesOf } = require('../../lib/extension-support/process-slot.ts');

// The prompt assertions below read the extension's own `before_agent_start`, which honors these
// two switches from the ambient environment: a suite that ran inside a subagent child (or under
// `ODD_WORKTREE_PROMPT=0`) would otherwise assert against a prompt the extension was told to keep
// empty. They are cleared once here, so the cases are the same in every environment.
const savedPromptEnv = {
  child: process.env.GENTLE_PI_AGENTS_CHILD,
  prompt: process.env.ODD_WORKTREE_PROMPT,
};
delete process.env.GENTLE_PI_AGENTS_CHILD;
delete process.env.ODD_WORKTREE_PROMPT;
after(() => {
  for (const [key, value] of [['GENTLE_PI_AGENTS_CHILD', savedPromptEnv.child], ['ODD_WORKTREE_PROMPT', savedPromptEnv.prompt]]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const saved = globalThis[SHELL_SLOT];
afterEach(() => {
  if (saved === undefined) delete globalThis[SHELL_SLOT];
  else globalThis[SHELL_SLOT] = saved;
});

// A shell API whose own-store `modules` document is the one handed in; everything else the
// default shell API does stays as it is.
async function load(modules, { selection, host }: any = {}) {
  const shellApi = defaultShellApi();
  const document = modules === undefined ? undefined : { ...modules };
  shellApi.api.createStore = () => ({
    get: (key, fallback) => (key === 'modules' && document !== undefined ? document : fallback),
    set: () => {},
    delete: () => {},
  });
  // S11: the `Card tool` reader the CodeGraph card follows, when a case needs one.
  if (typeof selection === 'function') shellApi.api.resolveToolDesignSelection = selection;
  globalThis[SHELL_SLOT] = shellApi.api;
  const loaded = await loadExtension(host || {});
  return { ...loaded, shellApi };
}

const BOTH = { codegraph: true, worktrees: true };

/** The activity design, as the shell API answers it while `Card tool` is on `activity`. */
const ACTIVITY = () => ({ kind: 'design', design: { id: 'odd-worktree.bash-activity' } });

const toolCallHandlers = (loaded) => loaded.hooks.filter(([name]) => name === 'tool_call').length;

// The CodeGraph text is only added inside a git checkout or an indexed project, so the prompt runs in one.
const REPO = fs.mkdtempSync(path.join(os.tmpdir(), 'modules-wiring-repo-'));
fs.mkdirSync(path.join(REPO, '.git'));
after(() => fs.rmSync(REPO, { recursive: true, force: true }));

async function promptOf(loaded, selectedTools) {
  const options: any = { selectedTools };
  for (const [name, handler] of loaded.hooks) {
    if (name === 'before_agent_start') await handler({ systemPromptOptions: options }, { cwd: REPO });
  }
  return options.appendSystemPrompt ?? '';
}

describe('the Tools page', () => {
  test('the extension registers one provider on the `Tools` page, whatever the switches say', async () => {
    for (const modules of [undefined, { codegraph: false }, { worktrees: false }, { codegraph: false, worktrees: false }]) {
      const { shellApi } = await load(modules);
      const tools = shellApi.rows.filter((provider) => provider.category === 'Tools');
      assert.equal(tools.length, 1, JSON.stringify(modules));
      assert.deepEqual(
        tools[0].rows({}).map((row) => `${row.choice.setting} ${row.choice.value}`),
        ['Codegraph+ Off', 'Codegraph+ On', 'Worktrees+ Off', 'Worktrees+ On', 'Skills+ Off', 'Skills+ On', 'Comments+ Off', 'Comments+ On'],
      );
      assert.deepEqual(
        tools[0].categoryPlacement,
        { after: 'Sections' },
        'the page is placed by the shell API, right after the host Sections page',
      );
    }
  });
});

describe('Worktrees+', () => {
  test('on: the two tools, /warp, its card and every worktree guard and text', async () => {
    const loaded = await load(BOTH);
    assert.deepEqual([...loaded.tools.keys()].filter((name) => name.startsWith('worktree_')).sort(), ['worktree_create', 'worktree_list']);
    assert.ok(loaded.commands.has('warp'));
    assert.ok(loaded.messageRenderers.has('worktree-warp'));
    assert.match(await promptOf(loaded, []), /## ODD worktrees/);
  });

  test('off: no tools, no /warp, no warp card, no worktree text and fewer guards, while everything else stays', async () => {
    const on = await load(BOTH);
    const off = await load({ ...BOTH, worktrees: false });
    assert.equal([...off.tools.keys()].some((name) => name.startsWith('worktree_')), false);
    assert.equal(off.commands.has('warp'), false);
    assert.equal(off.messageRenderers.has('worktree-warp'), false);
    assert.doesNotMatch(await promptOf(off, []), /## ODD worktrees/);
    // Worktrees+ gates the two worktree refusals, and nothing else now that the read rules are the
    // `Skills+` half. They are ONE `tool_call` observation since the group left the monolith
    // (`extensions/worktree.ts`), which runs the two refusals as pieces in the order the monolith
    // registered them, so what the module adds at registration is that one observation.
    assert.equal(toolCallHandlers(on) - toolCallHandlers(off), 1, 'one observation, which runs the bash refusal and the write refusal in that order');
    assert.deepEqual(
      piecesOf('odd-worktree/worktree/tool_call').map((piece) => [piece.id, piece.priority]),
      [['worktree-bash-guard', 10], ['worktree-write-guard', 20]],
      'and both refusals ride it, the command refusal first',
    );
    // The two read rules are their own module, and the CodeGraph wiring adds ONE `tool_call`
    // observation of its own, and only where its CLI is installed — so neither answer is this
    // half's.
    assert.ok(toolCallHandlers(off) <= 3, `at most the two read rules and the CodeGraph observation, got ${toolCallHandlers(off)}`);
    for (const name of ['odd', 'files']) assert.ok(off.commands.has(name), `${name} stays`);
    assert.equal(off.hooks.some(([hook]) => hook === 'agent_settled'), false, 'the warp settle tick goes');
  });

  test('off keeps the CodeGraph text and the issues surface', async () => {
    const off = await load({ ...BOTH, worktrees: false });
    assert.match(await promptOf(off, ['explore_code']), /## Code exploration/);
    assert.ok(off.commands.has('issues'));
  });
});

describe('Skills+', () => {
  test('off (the default): the two read rules and the trigger refusal are not registered, and no worktree surface moves', async () => {
    const on = await load({ skills: true, worktrees: true, codegraph: true });
    const off = await load({ skills: false, worktrees: true, codegraph: true });
    // S4 (T10b): the group's three `tool_call` handlers are one observation now — they live in
    // `extensions/skills.ts` and ride the core's channel as pieces, so what `Skills+` adds at
    // registration is that one observation, and what it removes with the module off is all of them.
    assert.equal(toolCallHandlers(on) - toolCallHandlers(off), 1, 'the skill-read guard, the whole-read rule and the skill-trigger refusal, behind one observation');
    assert.equal(toolCallHandlers(off), toolCallHandlers(await load({ worktrees: true, codegraph: true })), 'an unset switch and a stored false are the same half');
    for (const loaded of [off, await load({ skills: false, worktrees: true, codegraph: true })]) {
      assert.ok(loaded.tools.has('worktree_create'), 'the worktree tools stay');
      assert.ok(loaded.commands.has('warp'), '/warp stays');
      assert.match(await promptOf(loaded, []), /## ODD worktrees/, 'the worktree text stays');
    }
  });

  test('on: the two read rules and the trigger refusal register without the worktree half', async () => {
    const on = await load({ skills: true, worktrees: false, codegraph: true });
    // Two worktree guards gone, the group's one observation still here.
    assert.equal(toolCallHandlers(on) - toolCallHandlers(await load({ worktrees: false, codegraph: true })), 1);
    assert.equal(on.commands.has('warp'), false, 'the worktree half is still off');
  });
});

// A delegated child is handed what to read by the orchestrator that launched it (the feature
// document, the task and the specs), so the skill-trigger reminders are the PRIMARY session's
// alone — the same split the two worktree guards already make. This block is the witness: one
// skill whose manifest fires both ways, run through the extension twice, once as a primary
// session and once with `GENTLE_PI_AGENTS_CHILD=1`.
describe('the skill triggers belong to the primary session', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'modules-wiring-skill-'));
  fs.mkdirSync(path.join(base, 'hooks'));
  fs.writeFileSync(path.join(base, 'hooks', 'triggers.json'), JSON.stringify({
    prompt: ['abrí el pr'],
    bash: [{ match: ['gh pr create'], when: 'before' }, 'gh pr merge'],
  }));
  after(() => fs.rmSync(base, { recursive: true, force: true }));
  const SKILL = Object.freeze({
    name: 'chained-pr',
    filePath: path.join(base, 'SKILL.md'),
    baseDir: base,
    disableModelInvocation: false,
  });

  /** One fresh session: the reminder the run start carries, or the `before` refusal of a command. */
  async function observe(child, moment) {
    const savedChild = process.env.GENTLE_PI_AGENTS_CHILD;
    if (child) process.env.GENTLE_PI_AGENTS_CHILD = '1';
    else delete process.env.GENTLE_PI_AGENTS_CHILD;
    try {
      const loaded = await load({ skills: true, worktrees: true, codegraph: true });
      let reminder;
      let refusal;
      for (const [name, handler] of loaded.hooks) {
        if (name !== 'before_agent_start') continue;
        const answer = await handler({
          messageType: 'user',
          // A `moment` case hands the run a prompt its own rule does not match, so the skill is
          // still `pending` when the command reaches the other half.
          prompt: moment === 'prompt' ? 'dale, abrí el pr' : 'dale, seguí',
          systemPromptOptions: { skills: [SKILL] },
        }, { cwd: REPO });
        if (answer && answer.message) reminder = answer.message.content;
      }
      for (const [name, handler] of loaded.hooks) {
        if (name !== 'tool_call') continue;
        const answer = await handler({ toolName: 'bash', input: { command: 'gh pr create --fill' } }, { cwd: REPO });
        if (answer && answer.block === true) refusal = answer.reason;
      }
      // Settling is per skill, so the first moment that matches is the one that reminds: a case
      // reads the moment it asserts and never both.
      return moment === 'prompt' ? { reminder } : { refusal };
    } finally {
      if (savedChild === undefined) delete process.env.GENTLE_PI_AGENTS_CHILD;
      else process.env.GENTLE_PI_AGENTS_CHILD = savedChild;
    }
  }

  test('a primary session gets both reminders', async () => {
    assert.match((await observe(false, 'prompt')).reminder ?? '', /chained-pr/, 'the prompt rule speaks at the run start');
    assert.match((await observe(false, 'bash')).refusal ?? '', /chained-pr/, 'the `before` rule refuses the command once');
  });

  test('a subagent child gets neither', async () => {
    assert.equal((await observe(true, 'prompt')).reminder, undefined, 'no reminder rides the run the orchestrator started');
    assert.equal((await observe(true, 'bash')).refusal, undefined, 'no call of a delegated child is refused for a skill');
  });
});

describe('Codegraph+', () => {
  test('on: the role text rides the prompt of a session holding a CodeGraph tool', async () => {
    assert.match(await promptOf(await load(BOTH), ['explore_code']), /## Code exploration/);
  });

  test('off: no CodeGraph text, and the worktrees half is untouched', async () => {
    const off = await load({ ...BOTH, codegraph: false });
    const prompt = await promptOf(off, ['explore_code']);
    assert.doesNotMatch(prompt, /## Code exploration/);
    assert.match(prompt, /## ODD worktrees/);
    assert.ok(off.tools.has('worktree_create'));
    assert.ok(off.commands.has('warp'));
  });
});

// S2/S4 (comments-plus): the switch is the only control of the `## Code comments` block, and the
// block rides the prompt of the primary session and of a `gentle-ai-worker` child only.
describe('Comments+', () => {
  test('on: the two comment rules join the prompt after the text already there', async () => {
    const prompt = await promptOf(await load({ ...BOTH, comments: true }), []);
    assert.match(prompt, /## Code comments/);
    assert.ok(prompt.startsWith('## ODD worktrees'), 'the worktree block stays the prefix');
    assert.equal(prompt.split('## Code comments').length - 1, 1, 'one occurrence');
  });

  test('off, or unset, leaves no occurrence while the other halves stay', async () => {
    for (const modules of [BOTH, { ...BOTH, comments: false }]) {
      const loaded = await load(modules);
      const prompt = await promptOf(loaded, []);
      assert.doesNotMatch(prompt, /## Code comments/, JSON.stringify(modules));
      assert.match(prompt, /## ODD worktrees/);
      assert.ok(loaded.tools.has('worktree_create'));
    }
  });

  test('a child named after the worker is not the worker', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comments-child-'));
    const promptFor = (agent) => {
      const folder = path.join(dir, `gentle-pi-subagent-${agent}-${Math.random().toString(36).slice(2, 8)}`);
      fs.mkdirSync(folder);
      return path.join(folder, 'instructions.md');
    };
    const savedChild = process.env.GENTLE_PI_AGENTS_CHILD;
    const savedArgv = process.argv;
    try {
      process.env.GENTLE_PI_AGENTS_CHILD = '1';
      const cases = [
        [promptFor('gentle-ai-worker-review'), false],
        [promptFor('gentle-ai-worker-fix'), false],
        [promptFor('gentle-ai-worker'), true],
      ];
      for (const [file, expected] of cases) {
        process.argv = [...savedArgv.slice(0, 2), '--append-system-prompt', file];
        const prompt = await promptOf(await load({ ...BOTH, comments: true }), []);
        assert.equal(/## Code comments/.test(prompt), expected, file);
      }
      // The child's own prompt plus a READABLE worker-shaped task argument: still not the worker,
      // and neither are the forms that carry no host prompt file at all.
      const explore = promptFor('gentle-ai-explore');
      const task = promptFor('gentle-ai-worker');
      fs.writeFileSync(task, 'Readable worker instructions\n');
      for (const argv of [
        ['--append-system-prompt', explore, task],
        [task],
        ['--append-system-prompt', 'You are a worker.'],
        ['--append-system-prompt'],
      ]) {
        process.argv = [...savedArgv.slice(0, 2), ...argv];
        const prompt = await promptOf(await load({ ...BOTH, comments: true }), []);
        assert.equal(prompt.split('## Code comments').length - 1, 0, JSON.stringify(argv));
      }
      // The same for a worker-shaped path the host never made.
      process.argv = [
        ...savedArgv.slice(0, 2),
        '--append-system-prompt',
        path.join(dir, 'gentle-pi-subagent-gentle-ai-worker-Z9yX8w', 'instructions.md'),
      ];
      assert.doesNotMatch(await promptOf(await load({ ...BOTH, comments: true }), []), /## Code comments/);
    } finally {
      process.argv = savedArgv;
      if (savedChild === undefined) delete process.env.GENTLE_PI_AGENTS_CHILD;
      else process.env.GENTLE_PI_AGENTS_CHILD = savedChild;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a marker the host already carries in its own system prompt is not appended again', async () => {
    const { hooks } = await load({ ...BOTH, comments: true });
    const original = 'Host text\n\n## Code comments\n\nAlready present.';
    const event = { systemPrompt: original, systemPromptOptions: { appendSystemPrompt: 'prior' } };
    for (const [name, handler] of hooks) {
      if (name === 'before_agent_start') await handler(event, { cwd: REPO });
    }
    assert.equal(event.systemPrompt, original, 'the replacement prompt is never written');
    assert.doesNotMatch(event.systemPromptOptions.appendSystemPrompt, /## Code comments/, 'nothing is appended');
    assert.match(event.systemPromptOptions.appendSystemPrompt, /## ODD worktrees/, 'the other blocks keep their own append');
    assert.equal((event.systemPrompt + event.systemPromptOptions.appendSystemPrompt).split('## Code comments').length - 1, 1);
  });
});

describe('the CodeGraph card', () => {
  // The card claims `codegraph` on EVERY answer, because Pi resolves a tool's renderers once,
  // when it mounts the card, and never asks again: the `Card tool` line is read inside the
  // component, on every paint, and a flipped line repaints the card already on screen. What this
  // file can observe is the ROWS — with any answer but `activity`, and with no reader at all, the
  // chain's own renderer keeps them untouched — and that the card is still the one answering,
  // which is what a flip depends on. (This load injects no text seam, so the card itself degrades
  // to the host's drawing here; tests/codegraph/codegraph-card.test.ts proves the card's own rows.)
  const CHAIN = {
    renderShell: 'self',
    renderCall: () => ({ render: () => ['the chain drew this'], invalidate() {} }),
    renderResult: () => ({ render: () => ['the chain drew this too'], invalidate() {} }),
  };

  /** The CodeGraph card's own answer on this load, as the call rows it draws — or [] when none claims. */
  const cardRows = async (modules, selection) => {
    const resolvers = [];
    await load(modules, { selection, host: { registerToolRenderer: (resolver) => resolvers.push(resolver) } });
    return resolvers
      .map((resolver) => resolver('codegraph', () => CHAIN))
      .filter((slot) => slot !== CHAIN && slot?.renderShell === 'self' && typeof slot.renderCall === 'function')
      .map((slot) => slot.renderCall({ operation: 'status' }, undefined, { isPartial: false }).render(24));
  };

  test('is a design of the `Card tool` line: activity on answers it, and Codegraph+ off keeps it', async () => {
    for (const modules of [undefined, { codegraph: false }]) {
      assert.deepEqual(await cardRows(modules, ACTIVITY), [['the chain drew this']], `the card answers whatever the line says (${JSON.stringify(modules)})`);
    }
  });

  test('is not a module surface: native, another answer and no reader hand every row back to the chain', async () => {
    for (const [name, selection] of [
      ['native', () => ({ kind: 'native' })],
      ['another plugin\'s design', () => ({ kind: 'design', design: { id: 'acme.tools' } })],
      ['no reader at all', undefined],
    ]) {
      for (const modules of [undefined, { codegraph: false }]) {
        assert.deepEqual(await cardRows(modules, selection), [['the chain drew this']], `${name} (${JSON.stringify(modules)}): the rows are the chain's`);
      }
    }
  });
});

describe('both off', () => {
  test('is the default: nothing stored leaves both halves out', async () => {
    for (const modules of [undefined, {}, { codegraph: 'yes', worktrees: 1 }]) {
      const loaded = await load(modules);
      assert.equal(await promptOf(loaded, ['explore_code']), '', JSON.stringify(modules));
      assert.equal([...loaded.tools.keys()].some((name) => name.startsWith('worktree_')), false, JSON.stringify(modules));
      assert.equal(loaded.commands.has('warp'), false, JSON.stringify(modules));
    }
  });

  test('the package keeps its transversal surface and adds neither half', async () => {
    const off = await load({ codegraph: false, worktrees: false });
    assert.equal(await promptOf(off, ['explore_code']), '');
    assert.deepEqual([...off.tools.keys()], ['image_generate', 'video_assets', 'video_compose'], 'neither half is wired: no worktree tool, and only the image tool, which is not a worktree surface');
    for (const name of ['odd', 'files', 'issues']) assert.ok(off.commands.has(name), `${name} stays`);
  });
});

// S2/S3: what the switch wires beyond its own value. The fixture points the agent directory and the config home at
// scratch directories, so these cases read and write only those; the CLI is a file named `codegraph` on a scratch PATH.
describe('Codegraph+ wiring', () => {
  const AGENT_NAMES = ['gentle-ai-explore', 'gentle-ai-verify', 'gentle-ai-worker', 'jd-fix-agent', 'jd-judge-a', 'jd-judge-b'];
  // T4: the four native names, only the ones each role text uses; no `mcp__codegraph` and no `ls`.
  const ALL_FOUR = ['explore_code', 'symbol_search', 'callers_of', 'impact_of'];
  const THREE = ['explore_code', 'callers_of', 'impact_of'];
  // S1: the two roles that run tests also hold the test answer, and no other role does.
  const WRITE_SET = [...ALL_FOUR, 'changed_tests', 'run_tests'];
  const VERIFY_SET = [...THREE, 'changed_tests', 'run_tests'];
  const setFor = (name) => {
    if (name === 'gentle-ai-explore') return ALL_FOUR;
    if (name === 'gentle-ai-worker') return WRITE_SET;
    if (name === 'gentle-ai-verify') return VERIFY_SET;
    return THREE;
  };
  const settled = () => Object.fromEntries(AGENT_NAMES.map((name) => [name, { add: [...setFor(name)] }]));
  const mcpFile = () => path.join(process.env.PI_CODING_AGENT_DIR, 'mcp.json');
  const toolsFile = () => path.join(process.env.GENTLE_PI_CONFIG_HOME, 'tools.json');
  const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const clean = () => [mcpFile(), toolsFile()].forEach((file) => fs.rmSync(file, { force: true }));

  /** Runs `body` with `codegraph` on PATH (or without it), then restores PATH. */
  async function withCli(present, body) {
    const saved = process.env.PATH;
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-cli-'));
    if (present) fs.writeFileSync(path.join(bin, 'codegraph'), '#!/bin/sh\n', { mode: 0o755 });
    process.env.PATH = bin;
    try {
      await body();
    } finally {
      process.env.PATH = saved;
      fs.rmSync(bin, { recursive: true, force: true });
    }
  }

  /** The page's rows over a store that keeps what the page writes. */
  async function pageRows(initial) {
    const loaded = await load(initial);
    let document = initial === undefined ? undefined : { ...initial };
    loaded.shellApi.api.createStore = () => ({
      get: (key, fallback) => (key === 'modules' && document !== undefined ? document : fallback),
      set: (key, value) => { if (key === 'modules') document = value; },
      delete: () => {},
    });
    return loaded.shellApi.rows.find((provider) => provider.category === 'Tools').rows({});
  }

  // The host does not await a session_start handler: the check is started, not returned. A fixed sleep is no proof it
  // finished — on a loaded runner the async chain outlasts it, which is how this case failed once with the agents still
  // in the file — so a caller that knows the state it expects waits for that state instead.
  const startSession = async (loaded, settledState = null) => {
    for (const [name, handler] of loaded.hooks) {
      if (name === 'session_start') {
        try {
          await handler({ reason: 'startup' }, { cwd: os.tmpdir(), ui: { notify: () => {} } });
        } catch {
          // Another handler of the same event is not what these cases look at.
        }
      }
    }
    if (settledState === null) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return;
    }
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !settledState()) await new Promise((resolve) => setTimeout(resolve, 10));
  };
  /** The tools file as a waiter: the check is done when it reads what the case expects. */
  const toolsSettles = (expected) => () => {
    try {
      return JSON.stringify(readJson(toolsFile())) === JSON.stringify(expected);
    } catch {
      return false;
    }
  };

  test('turning Codegraph+ On writes no MCP entry and gives each agent its native tools', async () => {
    clean();
    await withCli(true, async () => {
      const rows = await pageRows({});
      clean();
      await rows[1].action();
    });
    assert.equal(fs.existsSync(mcpFile()), false, 'On writes no MCP entry: the native tools replace it');
    assert.deepEqual(Object.keys(readJson(toolsFile())).sort(), AGENT_NAMES);
    // T4: no `mcp__codegraph` and no `ls` any more — the native names, per role.
    assert.deepEqual(readJson(toolsFile())['gentle-ai-explore'], { add: ALL_FOUR });
    assert.deepEqual(readJson(toolsFile())['gentle-ai-verify'], { add: VERIFY_SET }, 'the agents that never search get three, and the verifier the test answer');
  });

  test('turning it On without the CLI writes neither file', async () => {
    clean();
    await withCli(false, async () => {
      const rows = await pageRows({});
      clean();
      await rows[1].action();
    });
    assert.equal(fs.existsSync(mcpFile()), false);
    assert.equal(fs.existsSync(toolsFile()), false);
  });

  test('turning it Off takes the agents out and leaves the MCP entry the user has', async () => {
    clean();
    await withCli(true, async () => {
      const rows = await pageRows({ codegraph: true });
      clean();
      fs.writeFileSync(toolsFile(), JSON.stringify({ 'gentle-ai-explore': { add: ['mcp__codegraph', 'web_search'] }, other: { add: ['x'] } }));
      fs.writeFileSync(mcpFile(), JSON.stringify({ mcpServers: { codegraph: { command: 'codegraph' } } }));
      await rows[0].action();
    });
    assert.deepEqual(readJson(toolsFile()), { 'gentle-ai-explore': { add: ['web_search'] }, other: { add: ['x'] } });
    assert.ok(readJson(mcpFile()).mcpServers.codegraph);
  });

  test('a session start checks the file: Off or no CLI takes the agents out, On with the CLI puts them back', async () => {
    // The seed is the state an earlier version of the overlay left: both names in all six.
    const seed = () => fs.writeFileSync(toolsFile(), JSON.stringify(Object.fromEntries(AGENT_NAMES.map((name) => [name, { add: ['mcp__codegraph', 'ls'] }]))));
    for (const [modules, cli, expected] of [
      [{ codegraph: false, worktrees: true }, true, {}],
      [{ codegraph: true, worktrees: true }, false, {}],
      [{ codegraph: true, worktrees: true }, true, settled()],
    ]) {
      await withCli(cli, async () => {
        const loaded = await load(modules);
        clean();
        seed();
        await startSession(loaded, toolsSettles(expected));
      });
      assert.deepEqual(readJson(toolsFile()), expected, `${JSON.stringify(modules)} cli=${cli}`);
    }
    await withCli(true, async () => {
      const loaded = await load({ codegraph: true, worktrees: true });
      clean();
      await startSession(loaded, toolsSettles(settled()));
    });
    assert.deepEqual(readJson(toolsFile()), settled(), 'a missing file is created while On: each role gets its native tools');
  });
});
