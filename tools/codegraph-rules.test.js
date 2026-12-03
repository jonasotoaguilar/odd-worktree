'use strict';
// The `## CodeGraph` section: one approved text per role, selected from the
// session's own facts and appended to the prompt options. The package runs,
// probes and writes no CodeGraph; the section only advises a session that
// already holds a CodeGraph tool. The texts are read from disk, never hardcoded.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const rules = require('../lib/codegraph-rules.js');

const DIR = rules.PROMPT_DIR;
const file = (variant) => fs.readFileSync(path.join(DIR, `${variant}.md`), 'utf8').trim();
const MCP = 'mcp__codegraph__codegraph_explore';

function run(options, env, argv, cwd) {
  const event = { systemPromptOptions: options };
  const returned = rules.appendCodegraphSection(event, { env, argv, cwd });
  assert.equal(returned, undefined, 'the mutation is the whole contract');
  return options.appendSystemPrompt;
}

const child = (agent, tools = [MCP]) => ({
  env: { GENTLE_PI_AGENTS_CHILD: '1', GENTLE_PI_AGENTS_REQUESTED_TOOLS: tools.join(',') },
  argv: ['node', `/tmp/gentle-pi-subagent-${agent}-ab12cd/instructions.md`],
});

describe('the seven texts on disk', () => {
  const prose = (variant) => file(variant).replace(/\s+/g, ' ');

  test('explore leads, with a focused query and refinement, and the rule is an ordered workflow', () => {
    for (const variant of rules.VARIANTS) {
      const text = prose(variant);
      assert.ok(text.startsWith('## CodeGraph '), variant);
      assert.match(text, /`mcp__codegraph__codegraph_explore` (?:once |by behavior )?with known symbols or paths, or a focused question/, variant);
      assert.match(text, /too broad, refine with a symbol or path it surfaced/, variant);
      assert.match(text, /counts as read/, variant);
      assert.match(text, /in this order:|During initial review/, variant);
      assert.doesNotMatch(text, /`query`|`codegraph`|`codegraph_explore`|operation:|⚠/, variant);
      assert.doesNotMatch(text, /\b(?:indexing|reindex|sync|init|daemon)\b/i, variant);
    }
  });

  // The tool descriptions the MCP server declares already say what each tool returns, so no text defines one.
  test('no text restates what a tool returns', () => {
    for (const variant of rules.VARIANTS) {
      assert.doesNotMatch(prose(variant), /\bis for\b|\breturns\b|one or two calls|locations only|verbatim source/i, variant);
    }
  });

  test('direct lookups use the dedicated tools, never their shell equivalents', () => {
    for (const variant of rules.VARIANTS) {
      const text = prose(variant);
      assert.match(text, /`grep` for literal text and `find` for file names or patterns/, variant);
      if (!['verify', 'judge'].includes(variant)) assert.match(text, /`read`/, variant);
      if (!['explore', 'generic'].includes(variant)) {
        assert.match(text, /never `rg`, `cat`, `sed` or `ls` in shell for those lookups/, variant);
      }
    }
  });

  test('the prompt names shell execution and parallel batching only for roles that have them', () => {
    for (const variant of rules.VARIANTS) {
      const text = prose(variant);
      assert.equal(text.includes('`bash` '), !['explore', 'generic'].includes(variant), variant);
      assert.equal(text.includes('`codemode`'), !['judge', 'generic'].includes(variant), variant);
      if (text.includes('`codemode`')) {
        assert.match(text, /When you need several independent tool calls in the same turn, run them in parallel with `codemode`/, variant);
      }
    }
  });

  test('only the orchestrator sets projectPath, for an authorized target', () => {
    for (const variant of rules.VARIANTS) {
      const text = prose(variant);
      if (variant === 'orchestrator') {
        assert.match(text, /Set `projectPath` for an authorized target in another checkout/);
      } else {
        assert.doesNotMatch(text, /projectPath/, variant);
      }
    }
  });

  test('each role keeps its native scope and purpose', () => {
    const goals = {
      orchestrator: [/Before sizing work or preparing a handoff/, /allowed edit surfaces and checks/, /Set `projectPath`/],
      explore: [/assigned checkout/, /follow call paths/, /in the handoff/],
      worker: [/Work from your allowed edit surfaces/, /existing implementation/, /old name/, /do not widen your allowed edit surfaces/, /Apply the edits that do not depend on each other in the same `codemode` turn/, /Use `read` for the files you will edit/],
      verify: [/Derive probes from the spec/, /Verify behavior by running the probes/, /not only the diff/],
      fix: [/confirmed finding/, /callers and tests the fix must preserve/, /allowed edit surfaces/, /Use `read` for the files you will edit/],
      judge: [/index corresponds to the supplied `initial_review_tree`/, /In scoped re-judgment, use the supplied findings and fix diff/],
      generic: [/assigned checkout/, /rather than shell equivalents/],
    };
    for (const [variant, patterns] of Object.entries(goals)) {
      for (const pattern of patterns) assert.match(prose(variant), pattern, variant);
    }
  });
});

// Each role names only the tools that fit what it does; `callees`, `files` and `status` are never named.
describe('the tools each role names', () => {
  const ALL = ['explore', 'search', 'callers', 'impact', 'node'];
  const menus = {
    orchestrator: ['explore', 'search', 'callers', 'impact', 'node'],
    explore: ['explore', 'search', 'callers', 'impact', 'node'],
    worker: ['explore', 'search', 'callers', 'impact'],
    verify: ['explore', 'callers', 'impact'],
    fix: ['explore', 'callers', 'impact'],
    judge: ['explore', 'callers', 'impact'],
    generic: ['explore', 'search', 'callers'],
  };
  test('the menu of each role is the tools that fit it', () => {
    for (const [variant, named] of Object.entries(menus)) {
      const text = file(variant);
      for (const name of ALL) {
        const full = `\`mcp__codegraph__codegraph_${name}\``;
        assert.equal(text.includes(full), named.includes(name), `${variant} ${name}`);
        // `explore` is the only tool a text may name by its short form afterwards.
      }
      assert.doesNotMatch(text, /codegraph_(?:callees|files|status|query)/, variant);
    }
  });

  test('the CLI-listed tools are the ones the MCP entry exposes', () => {
    const { CODEGRAPH_SERVER } = require('../lib/codegraph-mcp-config.js');
    assert.deepEqual(CODEGRAPH_SERVER.env.CODEGRAPH_MCP_TOOLS.split(','), ALL);
  });

  test('every role stays within a token budget', () => {
    for (const variant of rules.VARIANTS) assert.ok(file(variant).length <= 1250, `${variant}: ${file(variant).length} B`);
  });
});

describe('selection', () => {
  test('a primary session holding the native tool gets the orchestrator text', () => {
    assert.equal(run({ selectedTools: ['codegraph', 'read'] }, {}, ['node']), file('orchestrator'));
  });

  test('each gentle-shell agent gets its own text', () => {
    const cases = {
      'gentle-ai-explore': 'explore',
      'gentle-ai-verify': 'verify',
      'gentle-ai-worker': 'worker',
      'jd-fix-agent': 'fix',
      'jd-judge-a': 'judge',
      'jd-judge-b': 'judge',
    };
    for (const [agent, variant] of Object.entries(cases)) {
      const { env, argv } = child(agent);
      assert.equal(run({ selectedTools: [] }, env, argv), file(variant), agent);
    }
  });

  test('a child whose name is unknown or unreadable gets the generic text', () => {
    const unknown = child('some-other-agent');
    assert.equal(run({ selectedTools: [] }, unknown.env, unknown.argv), file('generic'));
    assert.equal(run({ selectedTools: [] }, unknown.env, ['node', 'no-directory-here']), file('generic'));
  });

  test('the agent name is cut against the known names, so the random suffix is not part of it', () => {
    assert.equal(rules.agentNameFromArgv(['x', '/t/gentle-pi-subagent-jd-judge-a-9f/i.md']), 'jd-judge-a');
    // An unrecognised name keeps the directory's spelling; the `review-` prefix is what recognises a reviewer.
    assert.equal(rules.agentNameFromArgv(['x', '/t/gentle-pi-subagent-review-risk-9f/i.md']), 'review-risk-9f');
    assert.equal(rules.agentNameFromArgv(['x', 7, null]), undefined);
    assert.equal(rules.agentNameFromArgv(undefined), undefined);
  });

  test('both judges share one text and no variant is missing', () => {
    assert.equal(rules.VARIANT_BY_AGENT['jd-judge-a'], rules.VARIANT_BY_AGENT['jd-judge-b']);
    for (const variant of Object.values(rules.VARIANT_BY_AGENT)) assert.ok(rules.VARIANTS.includes(variant));
  });
});

describe('gates', () => {
  test('a session holding no CodeGraph tool gets nothing', () => {
    assert.equal(run({ selectedTools: ['read', 'bash'] }, {}, ['node']), undefined);
    const worker = child('gentle-ai-worker', ['read', 'edit']);
    assert.equal(run({ selectedTools: [] }, worker.env, worker.argv), undefined);
  });

  test('the MCP wildcard counts as the explore tool', () => {
    const worker = child('gentle-ai-worker', ['mcp__codegraph__*']);
    assert.equal(run({ selectedTools: [] }, worker.env, worker.argv), file('worker'));
  });

  test('a review-* agent gets nothing even when it holds a CodeGraph tool', () => {
    const reviewer = child('review-risk', [MCP, 'codegraph']);
    assert.equal(run({ selectedTools: [] }, reviewer.env, reviewer.argv), undefined);
  });

  test('ODD_WORKTREE_PROMPT=0 suppresses it with the worktrees block', () => {
    assert.equal(run({ selectedTools: ['codegraph'] }, { ODD_WORKTREE_PROMPT: '0' }, ['node']), undefined);
  });

  test('a child never gets the orchestrator text', () => {
    const { env } = child('gentle-ai-worker');
    assert.notEqual(run({ selectedTools: [] }, env, ['node']), file('orchestrator'));
  });
});

describe('append-only injection', () => {
  test('existing harness text stays the prefix and the section follows it', () => {
    const harness = 'You are Pi.\n\n## ODD worktrees\n\nText.';
    const out = run({ selectedTools: ['codegraph'], appendSystemPrompt: harness }, {}, ['node']);
    assert.equal(out, `${harness}\n\n${file('orchestrator')}`);
  });

  test('a trailing newline keeps the separator minimal', () => {
    assert.equal(
      run({ selectedTools: ['codegraph'], appendSystemPrompt: 'Harness.\n' }, {}, ['node']),
      `Harness.\n\n${file('orchestrator')}`,
    );
  });

  test('idempotent by heading, and never assigns or returns systemPrompt', () => {
    const event = { systemPromptOptions: { selectedTools: ['codegraph'] }, systemPrompt: 'harness-owned' };
    rules.appendCodegraphSection(event, { env: {}, argv: ['node'] });
    const once = event.systemPromptOptions.appendSystemPrompt;
    rules.appendCodegraphSection(event, { env: {}, argv: ['node'] });
    assert.equal(event.systemPromptOptions.appendSystemPrompt, once);
    assert.equal(event.systemPrompt, 'harness-owned');
    assert.ok(!('systemPrompt' in event.systemPromptOptions));
  });

  test('never throws on a hostile event', () => {
    for (const event of [undefined, null, {}, { systemPromptOptions: null }, { systemPromptOptions: { selectedTools: 5 } }]) {
      assert.doesNotThrow(() => rules.appendCodegraphSection(event, { env: {}, argv: ['node'] }));
    }
    const frozen = Object.freeze({ selectedTools: ['codegraph'] });
    assert.doesNotThrow(() => rules.appendCodegraphSection({ systemPromptOptions: frozen }, { env: {}, argv: ['node'] }));
  });
});

describe('a file that cannot be used', () => {
  function scratch(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-rules-'));
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
    return dir;
  }

  test('a missing or heading-less text falls back to the generic one; no generic is no section', () => {
    const dir = scratch({ 'generic.md': '## CodeGraph\n\nGeneric.', 'worker.md': 'no heading here' });
    try {
      assert.equal(rules.sectionText('worker', dir), '## CodeGraph\n\nGeneric.');
      assert.equal(rules.sectionText('explore', dir), '## CodeGraph\n\nGeneric.');
      assert.equal(rules.sectionText('generic', dir), '## CodeGraph\n\nGeneric.');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const empty = scratch({});
    try {
      assert.equal(rules.sectionText('worker', empty), null);
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});

// The text is cost without a project to use it in: it is omitted when the session's directory is neither inside an
// indexed project nor inside a git checkout (where the package would create the index). An unknown directory advises.
describe('index scope', () => {
  const scratch = [];
  const make = (...marks) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-rules-scope-'));
    scratch.push(root);
    for (const mark of marks) fs.mkdirSync(path.join(root, mark), { recursive: true });
    return root;
  };
  const section = (cwd, tools = ['codegraph']) => run({ selectedTools: tools }, {}, ['node'], cwd);
  test('a directory inside an index or a git checkout gets the text, a nested one too', () => {
    assert.ok(section(make('.codegraph')));
    assert.ok(section(make('.git')));
    const nested = make('.git');
    fs.mkdirSync(path.join(nested, 'src', 'deep'), { recursive: true });
    assert.ok(section(path.join(nested, 'src', 'deep')));
  });
  test('a linked worktree, whose .git is a file, counts as a checkout', () => {
    const root = make();
    fs.writeFileSync(path.join(root, '.git'), 'gitdir: /elsewhere\n');
    assert.ok(section(root));
  });
  test('a directory with neither gets nothing, and the walk goes up to the filesystem root', () => {
    const seen = [];
    assert.equal(rules.inIndexScope('/a/b/c', (candidate) => (seen.push(candidate), false)), false);
    assert.ok(seen.includes(path.join('/a/b/c', '.git')) && seen.includes(path.join('/a', '.codegraph')));
    assert.equal(rules.inIndexScope('/a/b/c', (candidate) => candidate === path.join('/a', '.git')), true);
    const event = { systemPromptOptions: { selectedTools: ['codegraph'] } };
    rules.appendCodegraphSection(event, { env: {}, argv: ['node'], cwd: '/a/b/c', exists: () => false });
    assert.equal(event.systemPromptOptions.appendSystemPrompt, undefined);
  });
  test('an unknown directory keeps advising', () => {
    for (const cwd of [undefined, '', 7, null]) assert.ok(section(cwd), String(cwd));
  });
  test('the scope never changes what a missing tool gets', () => {
    assert.equal(section(make('.git'), ['read']), undefined);
  });
  after(() => scratch.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
});

describe('extension wiring', () => {
  test('before_agent_start injects the section for a session that holds the tool', async () => {
    const saved = { ...process.env };
    delete process.env.GENTLE_PI_AGENTS_CHILD;
    delete process.env.ODD_WORKTREE_PROMPT;
    try {
      const { loadExtension } = require('./fixtures/load-extension.js');
      const { hooks } = await loadExtension({});
      const handlers = hooks.filter(([name]) => name === 'before_agent_start').map(([, handler]) => handler);
      assert.ok(handlers.length >= 1, 'the section has a before_agent_start handler');
      const options = { selectedTools: ['codegraph'] };
      const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-rules-wire-'));
      fs.mkdirSync(path.join(repo, '.git'));
      try {
        for (const handler of handlers) await handler({ systemPromptOptions: options }, { cwd: repo });
      } finally {
        fs.rmSync(repo, { recursive: true, force: true });
      }
      assert.equal(options.appendSystemPrompt.split('## CodeGraph').length - 1, 1, 'the section is appended once');
      assert.ok(options.appendSystemPrompt.includes(file('orchestrator')));
      assert.ok(options.appendSystemPrompt.includes('## ODD worktrees'), 'the worktrees block is still there');
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });
});
