'use strict';
// The `## Code exploration` section: one approved text per role, selected from the
// session's own facts and appended to the prompt options. The package runs,
// probes and writes no CodeGraph; the section only advises a session that
// already holds a CodeGraph tool. The texts are read from disk, never hardcoded.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const rules = require('../lib/codegraph-rules.js');
const index = require('../lib/codegraph-index.js');

const DIR = rules.PROMPT_DIR;
const file = (variant) => fs.readFileSync(path.join(DIR, `${variant}.md`), 'utf8').trim();
const MCP = 'mcp__codegraph__codegraph_explore';
// S17: the native `ls` rides the same overlay, so a text that names it needs the session to hold it too.
const LS = 'ls';
// S15: `node` is dropped (it equalled `read` and refused non-source files), so the entry lists four tools.
const ALL_TOOLS = ['explore', 'search', 'callers', 'impact'].map((name) => `mcp__codegraph__codegraph_${name}`);
// S16b: these three offer alternatives chosen by the need, so they match a need to its step instead of ordering it.
const MENU_ROLES = ['orchestrator', 'explore', 'generic'];

// S10 and S11b: what an index is belongs to `lib/codegraph-index.js`; both predicates are injected by the caller.
function run(options, env, argv, cwd) {
  const event = { systemPromptOptions: options };
  const returned = rules.appendCodegraphSection(event, {
    env, argv, cwd, indexed: (dir) => index.isIndexed(dir), exists: (candidate) => index.pathExists(candidate),
  });
  assert.equal(returned, undefined, 'the mutation is the whole contract');
  return options.appendSystemPrompt;
}

const child = (agent, tools = [MCP, LS]) => ({
  env: { GENTLE_PI_AGENTS_CHILD: '1', GENTLE_PI_AGENTS_REQUESTED_TOOLS: tools.join(',') },
  argv: ['node', `/tmp/gentle-pi-subagent-${agent}-ab12cd/instructions.md`],
});

describe('the seven texts on disk', () => {
  const prose = (variant) => file(variant).replace(/\s+/g, ' ');

  test('explore leads, with a focused query and refinement, and the rule names no mechanics', () => {
    for (const variant of rules.VARIANTS) {
      const text = prose(variant);
      assert.ok(text.startsWith('## Code exploration '), variant);
      assert.match(text, /`mcp__codegraph__codegraph_explore` (?:once |by behavior )?with known symbols or paths, or a focused question/, variant);
      assert.match(text, /too broad, refine with a symbol or path it surfaced/, variant);
      assert.match(text, /counts as read/, variant);
      assert.match(
        text,
        MENU_ROLES.includes(variant) ? /Match each need to its step/ : /in this order:|During initial review/,
        variant,
      );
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

  // S8c and S15: `node` is out of the MCP set, so no text names it and no clause about what it returned survives.
  test('no text names `node`, and the importers clause is gone with it (S8c, S15)', () => {
    for (const variant of rules.VARIANTS) {
      assert.doesNotMatch(prose(variant), /codegraph_node|`node`/, variant);
      assert.doesNotMatch(file(variant), /which adds who imports it/, variant);
    }
  });

  // S16a: each question maps to exactly one tool, so every role that explores names `read` too.
  test('every role names `read` as a step or a line (S16a)', () => {
    for (const variant of rules.VARIANTS) {
      const lines = file(variant).split('\n');
      const readLine = lines.find((line) => /`read`/.test(line));
      assert.ok(readLine, variant);
      assert.match(readLine, /^\d+\. |^Literal text: `grep`\./, variant);
    }
  });

  // S16b: the exploration-menu roles lead with the step they match, not with an order.
  test('the menu roles say `Match each need to its step`, the workflows keep an order (S16b)', () => {
    for (const variant of rules.VARIANTS) {
      const text = prose(variant);
      if (MENU_ROLES.includes(variant)) {
        assert.match(text, /Match each need to its step/, variant);
        assert.doesNotMatch(text, /in this order/, variant);
      } else {
        assert.doesNotMatch(text, /Match each need to its step/, variant);
      }
    }
  });

  // S13: the heading is `## Code exploration`, `shell` is gone and no role closes with a "Use `bash` …" line.
  test('every role opens with the new heading, with no `shell` and no closing bash line', () => {
    for (const variant of rules.VARIANTS) {
      const text = file(variant);
      assert.ok(text.startsWith('## Code exploration\n'), variant);
      assert.doesNotMatch(text, /shell/, variant);
      assert.ok(!text.split('\n').some((line) => line.startsWith('Use `bash` ')), variant);
    }
  });

  // S13: `grep` and `find` are steps of the workflow, not a closing aside; the judge sets that line apart
  // because its initial-review list only applies when the index matches `initial_review_tree`.
  test('`grep` and `find` are a numbered step of every role but the judge, which sets it apart', () => {
    const step = 'Literal text: `grep`. File names or patterns: `find`.';
    // S16a: the judge's standalone line also carries `read`, because its list only applies to a matching index.
    const apart = `${step} File text the graph omitted: \`read\`.`;
    for (const variant of rules.VARIANTS) {
      const lines = file(variant).split('\n');
      const at = lines.findIndex((line) => line.includes(step));
      assert.ok(at >= 0, variant);
      if (variant === 'judge') {
        assert.equal(lines[at], apart, 'its own line, outside the initial-review list');
        assert.ok(lines.slice(0, at).some((line) => /^\d+\. /.test(line)), 'after the numbered list');
        assert.ok(lines.slice(at).some((line) => line.startsWith('In scoped re-judgment')), 'before the re-judgment paragraph');
        assert.ok(!lines.slice(at + 1).some((line) => /^\d+\. /.test(line)), 'no numbered step after it');
      } else {
        assert.match(lines[at], /^\d+\. Literal text: `grep`\. File names or patterns: `find`\.$/, variant);
      }
    }
  });

  // S20: `ls` is only useful where no paths are handed to the agent. Only the orchestrator (which is no subagent and
  // holds `ls` natively) and `explore` name it as a step; the other five texts never do.
  test('the `ls` step stays only in the orchestrator and explore texts (S20)', () => {
    const step = 'A directory\'s entries: `ls`.';
    const keeps = ['orchestrator', 'explore'];
    for (const variant of rules.VARIANTS) {
      const lines = file(variant).split('\n');
      const at = lines.findIndex((line) => line.includes(step));
      if (!keeps.includes(variant)) {
        assert.equal(at, -1, `${variant} names no \`ls\` step`);
      } else {
        assert.ok(at > 0, `${variant} keeps the step`);
        const grep = lines.findIndex((line) => line.includes('Literal text: `grep`'));
        assert.ok(grep >= 0, variant);
        const before = Number(/^(\d+)\./.exec(lines[grep])[1]);
        assert.equal(lines[grep + 1], `${before + 1}. ${step}`, `${variant}: its own step, right after the grep/find one`);
      }
      const numbered = lines.filter((line) => /^\d+\. /.test(line)).map((line) => Number(/^(\d+)\./.exec(line)[1]));
      assert.deepEqual(numbered, numbered.map((_, index) => index + 1), `${variant} numbers its steps 1..n`);
    }
  });

  // S18: only the orchestrator adds the two documents it reads whole to what `read` is for.
  test('the orchestrator reads a skill and an ODD with `read` too, and no other role changes (S18)', () => {
    const plain = 'File text the graph omitted: `read`.';
    const orchestrator = 'File text the graph omitted, skills and ODD: `read`.';
    for (const variant of rules.VARIANTS) {
      const text = prose(variant);
      assert.equal(text.includes(orchestrator), variant === 'orchestrator', variant);
      if (variant === 'orchestrator') continue;
      assert.equal(text.includes('skills and ODD'), false, `${variant} adds no term of its own`);
      if (text.includes('File text the graph omitted')) assert.ok(text.includes(plain), `${variant} keeps the plain sentence`);
    }
  });

  // S21/S22: the base primary-session prompt owns memory, so no role text repeats the resume sequence and the
  // orchestrator's last step is only about `read`: no sentence routes a past decision away from code.
  test('no text repeats the base resume sequence or routes a decision to memory (S21, S22)', () => {
    for (const variant of rules.VARIANTS) {
      const text = file(variant);
      assert.doesNotMatch(text, /mem_context|mem_search|mem_get_observation|mem_save/, `${variant} names no Engram tool`);
      assert.doesNotMatch(text, /\bmemory\b|\bdecision\b|\bpast\b/i, `${variant} routes nothing to memory`);
    }
    const last = file('orchestrator').split('\n').find((line) => /^\d+\. File text the graph omitted/.test(line));
    assert.equal(last, '7. File text the graph omitted, skills and ODD: `read`.', 'S22: the last step maps one need to `read` and routes nothing');
    const first = file('orchestrator').split('\n').find((line) => /^1\. /.test(line));
    assert.equal(
      first,
      '1. Where something lives, how a flow works, a cross-file bug or trace, or the symbols a task will touch: `mcp__codegraph__codegraph_explore` once with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced. Its source counts as read.',
    );
  });

  test('no text names `ls` outside its own step and the prohibition sentence', () => {
    const prohibition = 'Never use `rg`, `cat`, `sed` or `ls` in `bash` for those lookups.';
    for (const variant of rules.VARIANTS) {
      for (const line of file(variant).split('\n')) {
        const own = /^(?:\d+\. )?A directory's entries: `ls`\.$/.test(line);
        const rest = line.split(prohibition).join('');
        assert.equal(own || !/`ls`/.test(rest), true, `${variant}: ${line}`);
      }
    }
  });

  test('direct lookups use the dedicated tools, never their shell equivalents', () => {
    for (const variant of rules.VARIANTS) {
      const text = prose(variant);
      assert.match(text, /`grep`/, variant);
      assert.match(text, /`find`/, variant);
      assert.match(text, /`read`/, variant);
      // S13: the real tool name is `bash`, and only the prohibition sentence names it; `explore` holds no `bash`.
      if (variant !== 'explore') {
        assert.match(text, /Never use `rg`, `cat`, `sed` or `ls` in `bash` for those lookups\./, variant);
        assert.equal(text.split('`bash`').length - 1, 1, `${variant} names \`bash\` only in the prohibition`);
      }
    }
  });

  test('`bash` is named only in the prohibition sentence, batching only for the roles that batch', () => {
    for (const variant of rules.VARIANTS) {
      const text = prose(variant);
      assert.equal(text.includes('`bash`'), variant !== 'explore', variant);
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
      orchestrator: [/Before sizing work or preparing a handoff/, /never widen the allowed edit surfaces/, /Set `projectPath`/, /File text the graph omitted, skills and ODD: `read`/],
      explore: [/assigned checkout/, /follow call paths/, /in the handoff/, /File text the graph omitted: `read`/],
      worker: [/Work from your allowed edit surfaces/, /existing implementation/, /old name/, /do not widen your allowed edit surfaces/, /Apply the edits that do not depend on each other in the same `codemode` turn/, /Use `read` for the files you will edit/],
      verify: [/Derive probes from the spec/, /Verify behavior by running the probes/, /not only the diff/, /File text the graph omitted/],
      fix: [/confirmed finding/, /callers and tests the fix must preserve/, /allowed edit surfaces/, /Use `read` for the files you will edit/],
      judge: [/index corresponds to the supplied `initial_review_tree`/, /In scoped re-judgment, use the supplied findings and fix diff/, /File text the graph omitted/],
      generic: [/assigned checkout/, /File text the graph omitted/, /Never use `rg`/],
    };
    for (const [variant, patterns] of Object.entries(goals)) {
      for (const pattern of patterns) assert.match(prose(variant), pattern, variant);
    }
  });
});

// Each role names only the tools that fit what it does; `callees`, `files` and `status` are never named.
describe('the tools each role names', () => {
  const ALL = ['explore', 'search', 'callers', 'impact'];
  const menus = {
    orchestrator: ['explore', 'search', 'callers', 'impact'],
    explore: ['explore', 'search', 'callers', 'impact'],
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
    assert.equal(CODEGRAPH_SERVER.env.CODEGRAPH_MCP_TOOLS, 'explore,search,callers,impact');
    assert.deepEqual(CODEGRAPH_SERVER.env.CODEGRAPH_MCP_TOOLS.split(','), ALL);
  });

  test('every role stays within a token budget', () => {
    // S22: the routing clause is gone, so every role — the orchestrator included — stays at 1,300 B.
    for (const variant of rules.VARIANTS) assert.ok(file(variant).length <= 1300, `${variant}: ${file(variant).length} B`);
  });
});

describe('selection', () => {
  test('a primary session holding the native tool gets the orchestrator text', () => {
    assert.equal(run({ selectedTools: ['codegraph', 'read', LS] }, {}, ['node']), file('orchestrator'));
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
      const { env, argv } = child(agent, [...ALL_TOOLS, LS]);
      assert.equal(run({ selectedTools: [] }, env, argv), file(variant), agent);
    }
  });

  test('a child whose name is unknown or unreadable gets the generic text', () => {
    const unknown = child('some-other-agent', [...ALL_TOOLS, LS]);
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

  // S11a: `selectedTools` is what the session really holds; the environment's requested list only fills in when the
  // selection names no CodeGraph tool at all. A child holding only `explore` is never told about the four it lacks,
  // even when its host also requested the wildcard.
  test('a selected tool beats a requested wildcard: a child is told only what it holds', () => {
    const worker = child('gentle-ai-worker', ['mcp__codegraph__*']);
    const text = run({ selectedTools: [MCP] }, worker.env, worker.argv);
    assert.match(text, /`mcp__codegraph__codegraph_explore`/);
    assert.doesNotMatch(text, /mcp__codegraph__codegraph_(?!explore`)/);
  });

  // S19a: the same authority, applied to the native `ls`. A non-empty selection decides whether the session holds
  // `ls`, so the requested-tools list never adds it; only an empty selection lets the request decide, as it does for
  // a child whose selection is not populated.
  test('`ls` follows the session\'s own selection, never the requested list (S19a)', () => {
    const step = 'A directory\'s entries: `ls`.';
    const hasStep = (text) => text.split('\n').some((line) => line.includes(step));
    // S20: `explore` is the child role that names `ls`, so its text is the one that follows the selection.
    const explore = child('gentle-ai-explore', ['mcp__codegraph', LS]);
    const without = run({ selectedTools: ['grep', 'find', 'read'] }, explore.env, explore.argv);
    assert.match(without, /`mcp__codegraph__codegraph_explore`/, 'the CodeGraph steps are still rendered');
    assert.equal(hasStep(without), false, 'a selection without `ls` holds no `ls`, whatever the request says');
    assert.equal(hasStep(run({ selectedTools: ['grep', 'find', 'read', LS] }, explore.env, explore.argv)), true, 'a selection naming `ls` holds it');
    assert.equal(hasStep(run({ selectedTools: [] }, explore.env, explore.argv)), true, 'an empty selection lets the request decide');
    assert.equal(hasStep(run({ selectedTools: ['codegraph', LS] }, {}, ['node'])), true, 'a primary session holding `ls` gets the step');
    assert.equal(hasStep(run({ selectedTools: ['codegraph'] }, {}, ['node'])), false, 'and one that does not hold it does not');
  });
});

describe('gates', () => {
  test('a session holding no CodeGraph tool gets nothing', () => {
    assert.equal(run({ selectedTools: ['read', 'bash'] }, {}, ['node']), undefined);
    const worker = child('gentle-ai-worker', ['read', 'edit']);
    assert.equal(run({ selectedTools: [] }, worker.env, worker.argv), undefined);
  });

  test('the MCP wildcard counts as the explore tool', () => {
    const worker = child('gentle-ai-worker', ['mcp__codegraph__*', LS]);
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
    const out = run({ selectedTools: ['codegraph', LS], appendSystemPrompt: harness }, {}, ['node']);
    assert.equal(out, `${harness}\n\n${file('orchestrator')}`);
  });

  test('a trailing newline keeps the separator minimal', () => {
    assert.equal(
      run({ selectedTools: ['codegraph', LS], appendSystemPrompt: 'Harness.\n' }, {}, ['node']),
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
    const dir = scratch({ 'generic.md': '## Code exploration\n\nGeneric.', 'worker.md': 'no heading here' });
    try {
      assert.equal(rules.sectionText('worker', dir), '## Code exploration\n\nGeneric.');
      assert.equal(rules.sectionText('explore', dir), '## Code exploration\n\nGeneric.');
      assert.equal(rules.sectionText('generic', dir), '## Code exploration\n\nGeneric.');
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
// indexed project (the index FILE, not an empty `.codegraph`) nor inside a git checkout (where the package would create
// the index). An unknown directory advises, and the orchestrator's own text is not scoped at all (S8d).
describe('index scope', () => {
  const scratch = [];
  const make = (...marks) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-rules-scope-'));
    scratch.push(root);
    for (const mark of marks) fs.mkdirSync(path.join(root, mark), { recursive: true });
    return root;
  };
  const write = (root, relative) => {
    fs.mkdirSync(path.join(root, path.dirname(relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), '');
  };
  const section = (cwd, tools = [MCP]) => {
    const { env, argv } = child('gentle-ai-worker', tools);
    return run({ selectedTools: [] }, env, argv, cwd);
  };

  // S8a: an interrupted init leaves an empty `.codegraph/` behind, and the section would point at a tool with nothing
  // to answer. The file upstream's `indexExists` reads is what makes a project indexed.
  test('the index file is what makes a project indexed, never the `.codegraph` directory', () => {
    const empty = make('.codegraph');
    assert.equal(section(empty), undefined, 'a `.codegraph` with no database is not an index');
    write(empty, '.codegraph/codegraph.db');
    assert.ok(section(empty), 'the same directory, once it holds the index file');
  });

  test('a directory inside an index or a git checkout gets the text, a nested one too', () => {
    assert.ok(section(make('.git')));
    const nested = make('.git');
    fs.mkdirSync(path.join(nested, 'src', 'deep'), { recursive: true });
    assert.ok(section(path.join(nested, 'src', 'deep')));
    const indexed = make();
    write(indexed, '.codegraph/codegraph.db');
    fs.mkdirSync(path.join(indexed, 'src'), { recursive: true });
    assert.ok(section(path.join(indexed, 'src')));
  });
  test('a linked worktree, whose .git is a file, counts as a checkout', () => {
    const root = make();
    fs.writeFileSync(path.join(root, '.git'), 'gitdir: /elsewhere\n');
    assert.ok(section(root));
  });
  test('a directory with neither gets nothing, and the walk goes up to the filesystem root', () => {
    const seen = [];
    const indexed = (dir) => (seen.push(dir), false);
    const exists = (candidate) => (seen.push(candidate), false);
    assert.equal(rules.inIndexScope('/a/b/c', { indexed, exists }), false);
    assert.ok(seen.includes('/a/b/c') && seen.includes(path.join('/a/b/c', '.git')));
    assert.ok(seen.includes('/a') && seen.includes(path.join('/a', '.git')));
    assert.equal(rules.inIndexScope('/a/b/c', { indexed: () => false, exists: (candidate) => candidate === path.join('/a', '.git') }), true);
    assert.equal(rules.inIndexScope('/a/b/c', { indexed: (dir) => dir === '/a', exists: () => false }), true);
    const event = { systemPromptOptions: { selectedTools: [] } };
    const worker = child('gentle-ai-worker');
    rules.appendCodegraphSection(event, {
      env: worker.env, argv: worker.argv, cwd: '/a/b/c', indexed: () => false, exists: () => false,
    });
    assert.equal(event.systemPromptOptions.appendSystemPrompt, undefined);
  });

  // S10: the index question is the caller's to answer; an unanswered one keeps the section, like an unknown directory.
  // S11b: neither predicate is optional — a missing `indexed` or a missing `exists` fails open.
  test('an unanswered index question keeps the section', () => {
    const outside = make();
    assert.equal(rules.inIndexScope(outside, { exists: () => false }), true);
    assert.equal(rules.inIndexScope(outside, { indexed: () => false }), true, 'a missing `exists` keeps the section');
    assert.equal(rules.inIndexScope('/a/b/c', {}), true);
    const event = { systemPromptOptions: { selectedTools: [] } };
    const worker = child('gentle-ai-worker');
    rules.appendCodegraphSection(event, { env: worker.env, argv: worker.argv, cwd: outside });
    assert.ok(event.systemPromptOptions.appendSystemPrompt);
  });

  // S10 and S11b: the knowledge lives in `lib/codegraph-index.js`; this module only asks through the injected
  // predicate, and holds no index file name and no `existsSync` of its own.
  test('the prompt module holds no index file name and no `existsSync` of its own', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'codegraph-rules.js'), 'utf8');
    assert.doesNotMatch(source, /existsSync|codegraph\.db|\.codegraph/);
  });

  test('`isIndexed` answers for one directory, never an empty index directory', () => {
    const empty = make('.codegraph');
    assert.equal(index.isIndexed(empty), false);
    write(empty, '.codegraph/codegraph.db');
    assert.equal(index.isIndexed(empty), true);
    const seen = [];
    assert.equal(index.isIndexed('/elsewhere', (candidate) => (seen.push(candidate), false)), false);
    assert.ok(seen.includes(path.join('/elsewhere', '.codegraph', 'codegraph.db')));
  });

  // S11b: the index question is answered in one place, so `findIndexRoot` asks `isIndexed` rather than repeating the
  // database-file test — the database file name stays in `isIndexed` alone.
  test('`findIndexRoot` delegates the database test to `isIndexed`', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'codegraph-index.js'), 'utf8');
    const body = /function findIndexRoot\([\s\S]*?\n}/.exec(source);
    assert.ok(body, 'findIndexRoot is defined');
    assert.match(body[0], /isIndexed\(dir, exists\)/);
    assert.doesNotMatch(body[0], /codegraph\.db/, 'the database file name lives in `isIndexed` alone');
  });
  // S8d: the orchestrator may point `projectPath` at another checkout, which the real MCP supports, so the omission
  // is the child roles' business alone.
  test('a primary session keeps the orchestrator text outside any checkout', () => {
    const outside = make();
    assert.equal(run({ selectedTools: ['codegraph', LS] }, {}, ['node'], outside), file('orchestrator'));
    assert.match(run({ selectedTools: [MCP, LS] }, {}, ['node'], outside), /`mcp__codegraph__codegraph_explore`/);
    assert.equal(section(outside), undefined, 'a child role is still omitted there');
  });
  test('an unknown directory keeps advising', () => {
    for (const cwd of [undefined, '', 7, null]) assert.ok(section(cwd), String(cwd));
  });
  test('the scope never changes what a missing tool gets', () => {
    assert.equal(section(make('.git'), ['read']), undefined);
  });
  after(() => scratch.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
});

// S8b: a text never names a CodeGraph tool the session does not hold. A numbered step whose tool is absent is dropped
// and the survivors renumber from 1; `explore` is the gate, so its step always stays and the prose around it is kept.
describe('the text follows the tools the session holds', () => {
  const lines = (text) => text.split('\n').filter((line) => /^\d+\. /.test(line));
  const numbers = (text) => lines(text).map((line) => Number(/^(\d+)\./.exec(line)[1]));
  const AGENTS = {
    'gentle-ai-explore': 'explore',
    'gentle-ai-verify': 'verify',
    'gentle-ai-worker': 'worker',
    'jd-fix-agent': 'fix',
    'jd-judge-a': 'judge',
    'some-other-agent': 'generic',
  };

  test('a step naming a tool the session does not hold is dropped, and the survivors renumber from 1', () => {
    const text = [
      '## Code exploration',
      '',
      '1. `mcp__codegraph__codegraph_explore` with a focused question.',
      '2. Who calls it: `mcp__codegraph__codegraph_callers`.',
      '3. What a change reaches: `mcp__codegraph__codegraph_impact`.',
      '',
      'Never use `rg` for those lookups.',
    ].join('\n');
    assert.equal(
      rules.toolBoundedText(text, [MCP]),
      ['## Code exploration', '', '1. `mcp__codegraph__codegraph_explore` with a focused question.', '', 'Never use `rg` for those lookups.'].join('\n'),
    );
    // A session that holds the named tools keeps the text byte for byte.
    assert.equal(rules.toolBoundedText(text, [MCP, 'mcp__codegraph__codegraph_callers']).split('\n').filter((line) => /^\d+\. /.test(line)).length, 2);
  });

  test('an explore-only session is told to use no other CodeGraph tool, in every role', () => {
    for (const [agent, variant] of Object.entries(AGENTS)) {
      const { env, argv } = child(agent, [MCP]);
      const text = run({ selectedTools: [] }, env, argv);
      assert.doesNotMatch(text, /mcp__codegraph__codegraph_(?!explore`)/, variant);
      assert.match(text, /`mcp__codegraph__codegraph_explore`/, `${variant} still names the gate`);
      // S13 and S16a: the `grep`/`find` step and the `read` step name no CodeGraph tool, so they survive an
      // explore-only session.
      if (variant !== 'judge') {
        assert.match(text, /^\d+\. Literal text: `grep`\. File names or patterns: `find`\.$/m, variant);
        assert.match(text, /^\d+\. (?:File text the graph omitted: `read`|Use `read`)/m, variant);
      }
      assert.deepEqual(numbers(text), numbers(text).map((_, index) => index + 1), `${variant} renumbers from 1`);
    }
    const primary = run({ selectedTools: [MCP] }, {}, ['node']);
    assert.doesNotMatch(primary, /mcp__codegraph__codegraph_(?!explore`)/, 'orchestrator');
    // S13 and S16a: the `grep`/`find` step and the `read` step name no CodeGraph tool, so the orchestrator keeps
    // both beside the gate.
    assert.deepEqual(numbers(primary), [1, 2, 3], 'the orchestrator keeps the gate, the `grep`/`find` and the `read` step');
    assert.match(primary, /^2\. Literal text: `grep`\. File names or patterns: `find`\.$/m);
    assert.match(primary, /^3\. File text the graph omitted, skills and ODD: `read`\.$/m);
  });

  // S17: `ls` is held or not held like any other named tool; without it the step goes and the text renumbers.
  test('a session without `ls` gets the text without that step, and one holding it gets the text unchanged', () => {
    const step = 'A directory\'s entries: `ls`.';
    for (const [agent, variant] of Object.entries(AGENTS)) {
      const missing = child(agent, [...ALL_TOOLS]);
      const text = run({ selectedTools: [] }, missing.env, missing.argv);
      assert.ok(!text.split('\n').some((line) => line.includes(step)), `${variant} has no \`ls\` step`);
      assert.deepEqual(numbers(text), numbers(text).map((_, index) => index + 1), `${variant} renumbers from 1`);
      // S13: a text without ``bash`` never carries the prohibition; the judge's line is not a step.
      if (variant !== 'explore') {
        assert.match(text, /Never use `rg`, `cat`, `sed` or `ls` in `bash` for those lookups\./, `${variant} keeps the prohibition`);
      }
      const full = child(agent, [...ALL_TOOLS, LS]);
      assert.equal(run({ selectedTools: [] }, full.env, full.argv), file(variant), `${variant} unchanged when held`);
    }
    const primary = run({ selectedTools: [...ALL_TOOLS] }, {}, ['node']);
    assert.ok(!primary.includes(step), 'the orchestrator loses it too');
    assert.deepEqual(numbers(primary), numbers(primary).map((_, index) => index + 1), 'and renumbers');
  });

  test('neither the MCP spellings nor the native `codegraph` hold `ls`: it is held only when named', () => {
    const text = ['1. A directory\'s entries: `ls`.', 'Never use `rg`, `cat`, `sed` or `ls` in `bash` for those lookups.'].join('\n');
    const prohibition = 'Never use `rg`, `cat`, `sed` or `ls` in `bash` for those lookups.';
    for (const held of [[], ['mcp__codegraph__*'], ['mcp__codegraph'], ['codegraph']]) {
      assert.equal(rules.toolBoundedText(text, held), prohibition, held.join(',') || 'no tool');
    }
    assert.equal(rules.toolBoundedText(text, [LS]), text);
  });

  test('a standalone line that acts with `ls` is dropped too, and the prohibition never is', () => {
    const text = [
      '## Code exploration',
      '',
      'Literal text: `grep`. File names or patterns: `find`. File text the graph omitted: `read`.',
      'A directory\'s entries: `ls`.',
      '',
      'In scoped re-judgment, use the findings.',
      '',
      'Never use `rg`, `cat`, `sed` or `ls` in `bash` for those lookups.',
    ].join('\n');
    assert.equal(
      rules.toolBoundedText(text, [MCP]),
      [
        '## Code exploration',
        '',
        'Literal text: `grep`. File names or patterns: `find`. File text the graph omitted: `read`.',
        '',
        'In scoped re-judgment, use the findings.',
        '',
        'Never use `rg`, `cat`, `sed` or `ls` in `bash` for those lookups.',
      ].join('\n'),
    );
    assert.equal(rules.toolBoundedText(text, [MCP, LS]), text);
  });

  test('the four tools, the MCP wildcard and the native tool leave every text unchanged', () => {
    assert.equal(run({ selectedTools: [...ALL_TOOLS, LS] }, {}, ['node']), file('orchestrator'));
    for (const agent of Object.keys(AGENTS)) {
      const variant = AGENTS[agent];
      for (const held of [[...ALL_TOOLS, LS], ['mcp__codegraph__*', LS], ['mcp__codegraph', LS], ['codegraph', LS]]) {
        // S11a: the bare `mcp__codegraph` spelling is the wildcard too, and so is the native tool.
        const full = child(agent, held);
        assert.equal(run({ selectedTools: [] }, full.env, full.argv), file(variant), `${agent} ${held.join(',')}`);
      }
    }
  });
});

// S8c and S9: what the prose says, in the words the findings asked for.
describe('what the words say', () => {
  const root = path.join(__dirname, '..');
  const doc = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
  const prose = (variant) => file(variant).replace(/\s+/g, ' ');

  test('the orchestrator says what `impact` reaches is not an authorized edit (S9a)', () => {
    assert.match(prose('orchestrator'), /not authorized edits/);
    assert.match(prose('orchestrator'), /never widen the allowed edit surfaces/);
  });

  test('the worker identifies the symbol before `impact` and chooses an implementation before adding code (S9b)', () => {
    const text = file('worker');
    assert.ok(text.indexOf('codegraph_explore') < text.indexOf('codegraph_impact'), 'the symbol comes first');
    assert.match(prose('worker'), /The symbol the change touches, when the task does not name it/);
    assert.match(prose('worker'), /Before adding code, choose an existing implementation over a new one/);
    assert.match(prose('worker'), /Before editing shared code: `mcp__codegraph__codegraph_impact`/);
    assert.match(prose('worker'), /an ordinary edit reads the file it changes/);
  });

  // S11c: the injected-call confirmation and the explicit read exception were lost in the rewrite; both are back.
  test('the worker confirms `callers` with `explore` and states the read exception (S11c)', () => {
    assert.match(
      prose('worker'),
      /confirm with `explore` when the call may go through an injected object or a callback/,
    );
    assert.match(prose('worker'), /the source `explore` showed counts as read for the rest/);
    assert.match(prose('worker'), /Use `read` for the files you will edit/);
  });

  test('the reference states the index-file rule, the renumbering, the orchestrator exemption and the blank list (S8, S9c)', () => {
    const text = doc('docs/reference.md').replace(/\s+/g, ' ');
    assert.match(text, /indexed project \(`.codegraph\/codegraph\.db` at or above it\)/);
    assert.match(text, /renumbered from 1/);
    assert.match(text, /orchestrator's rule is added everywhere/);
    assert.match(text, /blank or whitespace-only/);
  });

  // S11d: the worker row says what the worker text says.
  test('the worker row of the reference matches the worker text (S11d)', () => {
    const text = doc('docs/reference.md').replace(/\s+/g, ' ');
    const row = /\| worker \| ([^|]*) \|/.exec(text);
    assert.ok(row, 'the worker row is in the table');
    for (const phrase of ['`callers` confirmed with `explore` for an injected object or a callback', 'counts as read for the rest', 'an ordinary edit too']) {
      assert.ok(row[1].includes(phrase), `${phrase} in the worker row`);
    }
  });

  // S12: the partial-name step resolves the match before `impact` and `callers` run, and the row says
  // what the text says: `explore` by behavior before adding code, `search` for a name part and an old name.
  test('the worker resolves a partial-name match and the row says so (S12)', () => {
    assert.match(prose('worker'), /codegraph_search`.*then `explore`/);
    const text = doc('docs/reference.md').replace(/\s+/g, ' ');
    const row = /\| worker \| ([^|]*) \|/.exec(text);
    assert.ok(row, 'the worker row is in the table');
    assert.match(row[1], /`explore` by behavior/);
    assert.match(row[1], /before adding code/);
    assert.doesNotMatch(row[1], /`search` before adding code/);
  });

  test('the README says the block is omitted for a child role outside an index or a checkout (S9d)', () => {
    assert.match(
      doc('README.md').replace(/\s+/g, ' '),
      /omitted for a child role unless its directory is inside an indexed project or a git checkout/,
    );
  });

  // S13 and S14: the docs cite the new heading, say `grep` and `find` are steps of the workflow, and name the real
  // tool `bash`; no doc quotes the old heading as the block's own.
  test('the reference, the invariant and the README cite the new heading and the new steps (S13, S14)', () => {
    const reference = doc('docs/reference.md').replace(/\s+/g, ' ');
    assert.match(reference, /## Code exploration` block in the system prompt/);
    assert.doesNotMatch(reference, /`## CodeGraph`/);
    assert.match(reference, /are steps of the same workflow/);
    assert.match(reference, /the real tool name `bash`/);
    const invariant = doc('docs/codebase/invariants.md').replace(/\s+/g, ' ');
    assert.match(invariant, /\*\*The `## Code exploration` section is advice/);
    assert.doesNotMatch(invariant, /\*\*The `## CodeGraph` section/);
    assert.match(invariant, /are steps of that workflow/);
    assert.match(invariant, /the real tool name `bash`/);
    const readme = doc('README.md').replace(/\s+/g, ' ');
    assert.match(readme, /`## Code exploration` tells a session/);
    assert.match(readme, /`grep` for literal text and `find` for file names or patterns are steps of it/);
    assert.match(readme, /a directory's entries with `ls` in the explore text alone/);
  });

  // S19b: the citations S14 and S15 left behind. The code map names the block the hook appends by its current
  // heading, and the reference says a blank `CODEGRAPH_MCP_TOOLS` is replaced with the four the entry lists.
  test('the docs cite the current heading and the four tools (S19b)', () => {
    const map = doc('docs/codebase/code-map.md').replace(/\s+/g, ' ');
    assert.doesNotMatch(map, /`## CodeGraph`/, 'the code map cites no old heading');
    assert.match(map, /`## Code exploration`/);
    const reference = doc('docs/reference.md').replace(/\s+/g, ' ');
    assert.match(reference, /replaced with the four/);
    assert.doesNotMatch(reference, /replaced with the five/);
  });
});

describe('extension wiring', () => {
  // Required here, before either test snapshots the environment: the fixture points the CodeGraph wiring at scratch Pi
  // directories when it is first required, and the snapshot of a test that required it later would delete them.
  const { loadExtension } = require('./fixtures/load-extension.js');

  test('before_agent_start injects the section for a session that holds the tool', async () => {
    const saved = { ...process.env };
    delete process.env.GENTLE_PI_AGENTS_CHILD;
    delete process.env.ODD_WORKTREE_PROMPT;
    try {
      const { hooks } = await loadExtension({});
      const handlers = hooks.filter(([name]) => name === 'before_agent_start').map(([, handler]) => handler);
      assert.ok(handlers.length >= 1, 'the section has a before_agent_start handler');
      const options = { selectedTools: ['codegraph', LS] };
      const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-rules-wire-'));
      fs.mkdirSync(path.join(repo, '.git'));
      try {
        for (const handler of handlers) await handler({ systemPromptOptions: options }, { cwd: repo });
      } finally {
        fs.rmSync(repo, { recursive: true, force: true });
      }
      assert.equal(options.appendSystemPrompt.split('## Code exploration').length - 1, 1, 'the section is appended once');
      assert.ok(options.appendSystemPrompt.includes(file('orchestrator')));
      assert.ok(options.appendSystemPrompt.includes('## ODD worktrees'), 'the worktrees block is still there');
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });

  // S11b: the extension answers both questions through `lib/codegraph-index.js`. A child outside an index and a
  // checkout gets nothing, which only holds when the extension supplies `exists` too — the prompt module has no
  // fallback of its own and fails open without it.
  test('the extension answers the index question through `codegraph-index.js`', async () => {
    const saved = { ...process.env };
    process.env.GENTLE_PI_AGENTS_CHILD = '1';
    process.env.GENTLE_PI_AGENTS_REQUESTED_TOOLS = MCP;
    delete process.env.ODD_WORKTREE_PROMPT;
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-rules-wire-outside-'));
    try {
      const { hooks } = await loadExtension({});
      const handlers = hooks.filter(([name]) => name === 'before_agent_start').map(([, handler]) => handler);
      const options = { selectedTools: [] };
      for (const handler of handlers) await handler({ systemPromptOptions: options }, { cwd: outside });
      assert.doesNotMatch(String(options.appendSystemPrompt), /## Code exploration/, 'a child gets no section outside an index');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });
});
