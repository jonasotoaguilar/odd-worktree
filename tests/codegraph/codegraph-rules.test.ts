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

const rules = require('../../lib/codegraph/codegraph-rules.ts');
const index = require('../../lib/codegraph/codegraph-index.ts');

const DIR = rules.PROMPT_DIR;
const file = (variant) => fs.readFileSync(path.join(DIR, `${variant}.md`), 'utf8').trim();
// T2/S6: the four native names the user fixed; `explore_code` is the gate of every text.
const EXPLORE = 'explore_code';
const ALL_TOOLS = ['explore_code', 'symbol_search', 'callers_of', 'impact_of'];
/** S1: the set a session holds when nothing is missing — the four and the two test tools — and no step is dropped. */
const CHANGED_TOOL = 'changed_tests';
const RUN_TOOL = 'run_tests';
const FULL_TOOLS = [...ALL_TOOLS, CHANGED_TOOL, RUN_TOOL];
// S17: the native `ls` rides the same overlay, so a text that names it needs the session to hold it too.
const LS = 'ls';
// T5: the spellings an earlier version used; a session holding only these gets no section any more.
const OLD_MCP = ['mcp__codegraph__codegraph_explore', 'mcp__codegraph__*', 'mcp__codegraph', 'codegraph'];
// S16b: these two offer alternatives chosen by the need, so they match a need to its step instead of ordering it.
const MENU_ROLES = ['orchestrator', 'explore'];

// S10 and S11b: what an index is belongs to `lib/codegraph/codegraph-index.ts`; both predicates are injected by the caller.
function run(options, env, argv, cwd?) {
  const event = { systemPromptOptions: options };
  const returned = rules.appendCodegraphSection(event, {
    env, argv, cwd, indexed: (dir) => index.isIndexed(dir), exists: (candidate) => index.pathExists(candidate),
  });
  assert.equal(returned, undefined, 'the mutation is the whole contract');
  return options.appendSystemPrompt;
}

const child = (agent, tools = [EXPLORE, LS]) => ({
  env: { GENTLE_PI_AGENTS_CHILD: '1', GENTLE_PI_AGENTS_REQUESTED_TOOLS: tools.join(',') },
  argv: ['node', `/tmp/gentle-pi-subagent-${agent}-ab12cd/instructions.md`],
});

describe('the six texts on disk', () => {
  const prose = (variant) => file(variant).replace(/\s+/g, ' ');

  test('each text opens with the heading, ends with one newline and stays inside 1,300 B', () => {
    for (const variant of rules.VARIANTS) {
      const raw = fs.readFileSync(path.join(DIR, `${variant}.md`), 'utf8');
      assert.ok(raw.startsWith('## Code exploration\n'), variant);
      assert.ok(raw.endsWith('\n') && !raw.endsWith('\n\n'), `${variant} ends with one newline`);
      assert.ok(Buffer.byteLength(raw) <= 1300, `${variant}: ${Buffer.byteLength(raw)} B`);
    }
  });

  // T1(b)/T2 (S1): the first call is not capped, and no text repeats the proxy's claim that its whole source counts as
  // read. The word is banned outright so a text cannot re-grow the limit it took out.
  test('no text caps `explore_code` at one call or claims its source counts as read (T1b)', () => {
    const names = fs.readdirSync(DIR).filter((name) => name.endsWith('.md'));
    assert.deepEqual(names.map((name) => name.replace(/\.md$/, '')).sort(), [...rules.VARIANTS].sort(), 'the six texts');
    for (const name of names) {
      const text = fs.readFileSync(path.join(DIR, name), 'utf8');
      assert.doesNotMatch(text, /\bonce\b/i, `${name} names no limit`);
      assert.doesNotMatch(text, /Its source counts as read/, name);
    }
  });

  // T1(c)/T2 (S1, S5) and L8 (6): what counts as read is the lines a tool printed, a `(gap)` is what it left out, and the
  // documents the index never holds are what `read` is for in every role text. Both phrases are read on the steps that
  // carry them — the `explore_code` step and the `read` step — never anywhere in the file.
  test('every text reads its gaps on its `explore_code` and `read` steps and sends Markdown docs to `read` (T1c)', () => {
    for (const variant of rules.VARIANTS) {
      const lines = file(variant).split('\n');
      const exploreStep = lines.find((line) => line.includes('`explore_code` with '));
      const readStep = lines.find((line) => /`read`\.$|^\d+\. Use `read`/.test(line));
      assert.ok(exploreStep, `${variant} has that step`);
      assert.ok(readStep, `${variant} has a step that sends documents to \`read\``);
      const carriers = [exploreStep, readStep];
      assert.ok(carriers.some((line) => /count as read/.test(line)), `${variant} says on one of them that the lines it prints count as read`);
      assert.ok(carriers.some((line) => /`\(gap\)`/.test(line)), `${variant} names a gap on one of them`);
      assert.doesNotMatch(prose(variant), /source counts as read|showed counts as read/, `${variant} claims no whole source is read`);
      assert.match(readStep, /Markdown docs/, `${variant}: the step that sends documents to \`read\` names Markdown docs`);
    }
  });

  // L8 and T6 (d), T7 (a) and L10: every role but the worker ends its `explore_code` step with the one gap clause, because
  // that step is the only place an agent can learn that a `(gap)` is left for its later `read`. The worker's own step and
  // its `read` step are pinned separately below.
  test('every shared `explore_code` step ends with the gap clause and refines broad results (L8)', () => {
    const clause = 'The lines it prints count as read; `read` a `(gap)` it left out when you need it.';
    for (const variant of rules.VARIANTS) {
      if (variant === 'worker') continue;
      const line = file(variant).split('\n').find((candidate) => candidate.includes('`explore_code` with '));
      assert.ok(line, `${variant} has an explore_code step`);
      assert.ok(line.includes('`explore_code` with the symbols or paths you know'), `${variant}: the symbols or paths you know`);
      assert.ok(
        line.includes('refine with a symbol or path it surfaced when the answer is too broad'),
        `${variant}: it refines broad results`,
      );
      assert.ok(line.endsWith(clause), `${variant}: ${line}`);
    }
  });

  // S5b/S5e and T2: the agent only needs what a tool does, so no text names the backend, and batching stays in the base
  // rules. `graph` survives in judge.md as prose about a sweep, never as the name of a tool.
  test('no text names `codemode`, CodeGraph, or a tool called `graph`', () => {
    for (const variant of rules.VARIANTS) {
      const text = file(variant);
      assert.doesNotMatch(text, /codemode/i, variant);
      assert.doesNotMatch(text, /codegraph/i, variant);
      assert.doesNotMatch(text, /`[a-z_]*graph[a-z_]*`/i, `${variant} names no tool called graph`);
    }
  });

  test('explore leads, with a focused query and refinement, and the rule names no mechanics', () => {
    for (const variant of rules.VARIANTS) {
      const text = prose(variant);
      assert.ok(text.startsWith('## Code exploration '), variant);
      // T1(a)/T2 (S1) and L8 (6): the six shared steps cap nothing and ask again in the new words; the worker keeps its
      // own shorter step, which caps nothing either, and holds the same rule in its `read` step. The worker-only opening
      // is not accepted for a shared role.
      if (variant === 'worker') {
        assert.match(text, /`explore_code` with known symbols or paths, or a focused question about the behavior or flow; if too broad, refine with a symbol or path it surfaced/, variant);
      } else {
        assert.match(text, /`explore_code` with the symbols or paths you know, or a focused question about the behavior or flow/, variant);
        assert.match(text, /refine with a symbol or path it surfaced when the answer is too broad/, variant);
      }
      assert.match(text, /count as read/, variant);
      assert.match(
        text,
        MENU_ROLES.includes(variant) ? /Match each need to its step/ : /in this order:|During initial review/,
        variant,
      );
      assert.doesNotMatch(text, /`query`|`codegraph`|`codegraph_explore`|operation:|⚠/, variant);
      assert.doesNotMatch(text, /\b(?:indexing|reindex|sync|init|daemon)\b/i, variant);
    }
  });

  // The native tool declarations already say what each tool returns, so no text defines one.
  test('no text restates what a tool returns', () => {
    for (const variant of rules.VARIANTS) {
      assert.doesNotMatch(prose(variant), /\bis for\b|\breturns\b|one or two calls|locations only|verbatim source/i, variant);
    }
  });

  // S8c and S15: `node` is out of the native set, so no text names it and no clause about what it returned survives.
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
    const apart = `${step} Markdown docs and file text \`explore_code\` did not return: \`read\`.`;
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

  // S20/S6: `ls` is only useful where no paths are handed to the agent. Only the orchestrator (which is no subagent
  // and holds `ls` natively) names it as a step; T4 took `ls` out of `gentle-ai-explore`, so its text lost the step.
  test('the `ls` step stays only in the orchestrator text (S20)', () => {
    const step = 'A directory\'s entries: `ls`.';
    const keeps = ['orchestrator'];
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
    const plain = 'Markdown docs and file text `explore_code` did not return: `read`.';
    const orchestrator = 'Markdown docs, skills, ODD and file text `explore_code` did not return: `read`.';
    for (const variant of rules.VARIANTS) {
      const text = prose(variant);
      assert.equal(text.includes(orchestrator), variant === 'orchestrator', variant);
      if (variant === 'orchestrator') continue;
      assert.equal(text.includes('skills and ODD'), false, `${variant} adds no term of its own`);
      if (text.includes('Markdown docs and file text `explore_code` did not return')) assert.ok(text.includes(plain), `${variant} keeps the plain sentence`);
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
    const last = file('orchestrator').split('\n').find((line) => /^\d+\. Markdown docs, skills, ODD/.test(line));
    assert.equal(last, '9. Markdown docs, skills, ODD and file text `explore_code` did not return: `read`.', 'S22: the last step maps one need to `read` and routes nothing');
    const first = file('orchestrator').split('\n').find((line) => /^1\. /.test(line));
    assert.equal(
      first,
      '1. Where code lives, how a flow works, a cross-file bug or trace, or the symbols a task will touch: `explore_code` with the symbols or paths you know, or a focused question about the behavior or flow; refine with a symbol or path it surfaced when the answer is too broad, and ask again whenever a new question opens. The lines it prints count as read; `read` a `(gap)` it left out when you need it.',
    );
  });

  test('no text names `ls` outside its own step', () => {
    for (const variant of rules.VARIANTS) {
      for (const line of file(variant).split('\n')) {
        const own = /^(?:\d+\. )?A directory's entries: `ls`\.$/.test(line);
        assert.equal(own || !/`ls`/.test(line), true, `${variant}: ${line}`);
      }
    }
  });

  test('direct lookups use the dedicated tools, and no text forbids a tool', () => {
    for (const variant of rules.VARIANTS) {
      const text = prose(variant);
      for (const tool of ['grep', 'find', 'read']) assert.match(text, new RegExp(`\`${tool}\``), variant);
      // S5c/S25: a prohibition blocks the combined commands that are valid, so no text forbids a tool. The two
      // inherited sentences about the allowed edit surfaces name no tool and stay (S9a, S9b).
      const forbidden = /\b(?:never|do not|don't|must not)\b[^.]*`(?:bash|grep|find|ls|read|edit|explore_code|symbol_search|callers_of|impact_of)`/gi;
      assert.deepEqual(text.match(forbidden) || [], [], variant);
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
      orchestrator: [/Before sizing work or preparing a handoff/, /never widen the allowed edit surfaces/, /Set `projectPath`/, /Markdown docs, skills, ODD and file text `explore_code` did not return: `read`/],
      explore: [/assigned checkout/, /follow call paths/, /If the handoff needs to explain/, /Markdown docs and file text `explore_code` did not return: `read`/],
      worker: [/Work from your allowed edit surfaces/, /existing implementation/, /old name/, /do not widen your allowed edit surfaces/, /Use `read` for the files you will edit/],
      verify: [/Derive probes from the spec/, /not only the diff/, /Markdown docs and file text `explore_code` did not return/],
      fix: [/confirmed finding/, /candidate dependents and tests/, /Use `read` for the files you will edit/],
      judge: [/index corresponds to the supplied `initial_review_tree`/, /In scoped re-judgment, use the supplied findings and fix diff/, /Markdown docs and file text `explore_code` did not return/],
    };
    for (const [variant, patterns] of Object.entries(goals)) {
      for (const pattern of patterns) assert.match(prose(variant), pattern, variant);
    }
  });
});

// Each role names only the tools that fit what it does; `callees`, `files` and `status` are never named.
describe('the tools each role names', () => {
  const ALL = ALL_TOOLS;
  // S6/T4: each role declares in `tools.json` only the tools its own text uses; the judge and fix texts never search.
  const menus = {
    orchestrator: ALL,
    explore: ALL,
    worker: ALL,
    verify: ['explore_code', 'callers_of', 'impact_of'],
    fix: ['explore_code', 'callers_of', 'impact_of'],
    judge: ['explore_code', 'callers_of', 'impact_of'],
  };
  test('the menu of each role is the tools that fit it', () => {
    for (const [variant, named] of Object.entries(menus)) {
      const text = file(variant);
      for (const name of ALL) {
        assert.equal(text.includes(`\`${name}\``), named.includes(name), `${variant} ${name}`);
      }
      assert.doesNotMatch(text, /codegraph/i, variant);
    }
  });

  // S1: only the two roles that run tests carry the test tools; the explorers and the judges never ask for them.
  test('the test tools are named by the orchestrator, the worker and the verifier, and by nobody else', () => {
    const named = { orchestrator: true, worker: true, verify: true };
    for (const variant of rules.VARIANTS) {
      const text = file(variant);
      for (const name of [CHANGED_TOOL, RUN_TOOL]) {
        assert.equal(text.includes(`\`${name}\``), named[variant] === true, `${variant} ${name}`);
      }
    }
  });

  test('the native tools the overlay declares are the ones the texts name', () => {
    const { NATIVE_TOOL_NAMES } = require('../../lib/codegraph/codegraph-native-tools.ts');
    // `run_tests` is declared and granted, but no role text names it: the orchestrator text is at its ceiling, so the
    // tool reaches the model through its own description and guideline instead of a new step.
    assert.deepEqual([...NATIVE_TOOL_NAMES], [...ALL, 'changed_tests', 'run_tests'], 'S1: the two test answers and the run reach the roles that run tests');
  });

  test('every role stays within a token budget', () => {
    // S5d: the pile stays at 1,300 B per text.
    for (const variant of rules.VARIANTS) assert.ok(file(variant).length <= 1300, `${variant}: ${file(variant).length} B`);
  });
});

describe('selection', () => {
  test('a primary session holding `explore_code` gets the orchestrator text', () => {
    assert.equal(run({ selectedTools: [...FULL_TOOLS, LS] }, {}, ['node']), file('orchestrator'));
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
      const { env, argv } = child(agent, [...FULL_TOOLS, LS]);
      assert.equal(run({ selectedTools: [] }, env, argv), file(variant), agent);
    }
  });

  // There is no text for a generic agent: a child outside the table, or whose name cannot be read, gets none.
  test('a child whose name is unknown or unreadable gets no section', () => {
    const unknown = child('some-other-agent', [...FULL_TOOLS, LS]);
    assert.equal(run({ selectedTools: [] }, unknown.env, unknown.argv), undefined);
    assert.equal(run({ selectedTools: [] }, unknown.env, ['node', 'no-directory-here']), undefined);
    assert.equal(rules.variantFor({ child: true, agent: 'some-other-agent' }), null, 'an unknown agent has no variant');
    assert.equal(rules.variantFor({ child: true, agent: undefined }), null, 'a missing agent has no variant');
    assert.equal(rules.variantFor({ child: true, agent: '' }), null, 'an empty agent has no variant');
    assert.equal(rules.variantFor({ child: false, agent: undefined }), 'orchestrator', 'the primary session keeps its own');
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
  // selection names no native tool at all. A child holding only `explore_code` is never told about the three it lacks,
  // even when its host also requested all four.
  test('a selected tool beats a requested list: a child is told only what it holds', () => {
    const worker = child('gentle-ai-worker', ALL_TOOLS);
    const text = run({ selectedTools: [EXPLORE] }, worker.env, worker.argv);
    assert.match(text, /`explore_code`/);
    assert.doesNotMatch(text, /`(?:symbol_search|callers_of|impact_of)`/);
  });

  // S19a: an empty selection is the only case where the requested list decides, as it does for a child whose selection
  // is not populated; a non-empty one never gains `ls` from the request.
  test('`ls` follows the session\'s own selection, never the requested list (S19a)', () => {
    const step = 'A directory\'s entries: `ls`.';
    const hasStep = (text) => text.split('\n').some((line) => line.includes(step));
    assert.equal(hasStep(run({ selectedTools: [EXPLORE] }, {}, ['node'])), false, 'a selection without `ls` holds no `ls`');
    assert.equal(hasStep(run({ selectedTools: [EXPLORE, LS] }, {}, ['node'])), true, 'a selection naming `ls` holds it');
    assert.deepEqual(rules.sessionTools([], `${EXPLORE},${LS}`, true), [EXPLORE, LS], 'an empty selection lets the request decide');
    assert.deepEqual(rules.sessionTools([EXPLORE], `${EXPLORE},${LS}`, true), [EXPLORE], 'a filled one does not');
  });
});

describe('gates', () => {
  test('a session holding none of the four native names gets nothing', () => {
    assert.equal(run({ selectedTools: ['read', 'bash'] }, {}, ['node']), undefined);
    const worker = child('gentle-ai-worker', ['read', 'edit']);
    assert.equal(run({ selectedTools: [] }, worker.env, worker.argv), undefined);
  });

  // T5: the old spellings are gone from detection, so a session that still holds them is told nothing.
  test('the old MCP spellings and the native `codegraph` tool no longer count', () => {
    assert.equal(run({ selectedTools: OLD_MCP }, {}, ['node']), undefined);
    const worker = child('gentle-ai-worker', OLD_MCP);
    assert.equal(run({ selectedTools: [] }, worker.env, worker.argv), undefined);
    assert.equal(rules.holdsCodegraph(OLD_MCP), false);
    assert.equal(rules.holdsCodegraph([LS, ...ALL_TOOLS.filter((name) => name !== EXPLORE)]), false, 'only the gate opens it');
    assert.equal(rules.holdsCodegraph([EXPLORE]), true);
    assert.deepEqual([...rules.heldCodegraphTools(OLD_MCP)], [], 'a Set, never null');
    assert.deepEqual([...rules.heldCodegraphTools([EXPLORE, LS])], [EXPLORE]);
  });

  test('a review-* agent gets nothing even when it holds a native tool', () => {
    const reviewer = child('review-risk', [EXPLORE]);
    assert.equal(run({ selectedTools: [] }, reviewer.env, reviewer.argv), undefined);
  });

  test('ODD_WORKTREE_PROMPT=0 suppresses it with the worktrees block', () => {
    assert.equal(run({ selectedTools: [EXPLORE] }, { ODD_WORKTREE_PROMPT: '0' }, ['node']), undefined);
  });

  test('a child never gets the orchestrator text', () => {
    const { env } = child('gentle-ai-worker');
    assert.notEqual(run({ selectedTools: [] }, env, ['node']), file('orchestrator'));
  });
});

describe('append-only injection', () => {
  test('existing harness text stays the prefix and the section follows it', () => {
    const harness = 'You are Pi.\n\n## ODD worktrees\n\nText.';
    const out = run({ selectedTools: [...FULL_TOOLS, LS], appendSystemPrompt: harness }, {}, ['node']);
    assert.equal(out, `${harness}\n\n${file('orchestrator')}`);
  });

  test('a trailing newline keeps the separator minimal', () => {
    assert.equal(
      run({ selectedTools: [...FULL_TOOLS, LS], appendSystemPrompt: 'Harness.\n' }, {}, ['node']),
      `Harness.\n\n${file('orchestrator')}`,
    );
  });

  test('idempotent by heading, and never assigns or returns systemPrompt', () => {
    const event: any = { systemPromptOptions: { selectedTools: [EXPLORE] }, systemPrompt: 'harness-owned' };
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
    const frozen = Object.freeze({ selectedTools: [EXPLORE] });
    assert.doesNotThrow(() => rules.appendCodegraphSection({ systemPromptOptions: frozen }, { env: {}, argv: ['node'] }));
  });
});

describe('a file that cannot be used', () => {
  function scratch(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-rules-'));
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
    return dir;
  }

  // There is no fallback text: a role whose file is missing or does not open with the heading gets no section,
  // never another role's text.
  test('a missing or heading-less text is no section, never another role\'s text', () => {
    const dir = scratch({
      'orchestrator.md': '## Code exploration\n\nOrchestrator.',
      'generic.md': '## Code exploration\n\nGeneric.',
      'worker.md': 'no heading here',
    });
    try {
      assert.equal(rules.sectionText('worker', dir), null, 'a heading-less file is no section');
      assert.equal(rules.sectionText('explore', dir), null, 'a missing file borrows no text, not even a generic one');
      assert.equal(rules.sectionText('orchestrator', dir), '## Code exploration\n\nOrchestrator.', 'a usable file is its own text');
      const options: any = { selectedTools: [...FULL_TOOLS, LS] };
      const worker = child('gentle-ai-worker', [...FULL_TOOLS, LS]);
      rules.appendCodegraphSection({ systemPromptOptions: options }, { env: worker.env, argv: worker.argv, dir });
      assert.equal(options.appendSystemPrompt, undefined, 'a child whose own file is unusable gets no section at all');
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
  const section = (cwd, tools = [EXPLORE]) => {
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
    const event: any = { systemPromptOptions: { selectedTools: [] } };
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
    const event: any = { systemPromptOptions: { selectedTools: [] } };
    const worker = child('gentle-ai-worker');
    rules.appendCodegraphSection(event, { env: worker.env, argv: worker.argv, cwd: outside });
    assert.ok(event.systemPromptOptions.appendSystemPrompt);
  });

  // S10 and S11b: the knowledge lives in `lib/codegraph/codegraph-index.ts`; this module only asks through the injected
  // predicate, and holds no index file name and no `existsSync` of its own.
  test('the prompt module holds no index file name and no `existsSync` of its own', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'codegraph', 'codegraph-rules.ts'), 'utf8');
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
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'codegraph', 'codegraph-index.ts'), 'utf8');
    const body = /function findIndexRoot\([\s\S]*?\n}/.exec(source);
    assert.ok(body, 'findIndexRoot is defined');
    assert.match(body[0], /isIndexed\(dir, exists\)/);
    assert.doesNotMatch(body[0], /codegraph\.db/, 'the database file name lives in `isIndexed` alone');
  });
  // S8d: the orchestrator may point `projectPath` at another checkout, which the real MCP supports, so the omission
  // is the child roles' business alone.
  test('a primary session keeps the orchestrator text outside any checkout', () => {
    const outside = make();
    assert.equal(run({ selectedTools: [...FULL_TOOLS, LS] }, {}, ['node'], outside), file('orchestrator'));
    assert.match(run({ selectedTools: [EXPLORE, LS] }, {}, ['node'], outside), /`explore_code`/);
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

// S8b: a text never names a native tool the session does not hold. A numbered step whose tool is absent is dropped
// and the survivors renumber from 1; `explore_code` is the gate, so its step always stays and the prose around it is
// kept. `ls` is held or not held like any other named tool.
describe('the text follows the tools the session holds', () => {
  const lines = (text) => text.split('\n').filter((line) => /^\d+\. /.test(line));
  const numbers = (text) => lines(text).map((line) => Number(/^(\d+)\./.exec(line)[1]));
  const AGENTS = {
    'gentle-ai-explore': 'explore',
    'gentle-ai-verify': 'verify',
    'gentle-ai-worker': 'worker',
    'jd-fix-agent': 'fix',
    'jd-judge-a': 'judge',
  };

  test('a step naming a native tool the session does not hold is dropped, and the survivors renumber from 1', () => {
    const text = [
      '## Code exploration',
      '',
      '1. `explore_code` with a focused question.',
      '2. Who calls it: `callers_of`.',
      '3. What a change reaches: `impact_of`.',
    ].join('\n');
    assert.equal(
      rules.toolBoundedText(text, [EXPLORE]),
      ['## Code exploration', '', '1. `explore_code` with a focused question.'].join('\n'),
    );
    // A step naming a tool the session does hold survives as it is.
    assert.equal(rules.toolBoundedText(text, [EXPLORE, 'callers_of']).split('\n').filter((line) => /^\d+\. /.test(line)).length, 2);
  });

  test('an explore-only session is told to use no other native tool, in every role', () => {
    for (const [agent, variant] of Object.entries(AGENTS)) {
      const { env, argv } = child(agent, [EXPLORE]);
      const text = run({ selectedTools: [] }, env, argv);
      assert.doesNotMatch(text, /`(?:symbol_search|callers_of|impact_of|changed_tests|run_tests)`/, variant);
      assert.match(text, /`explore_code`/, `${variant} still names the gate`);
      // S13 and S16a: the `grep`/`find` step and the `read` step name no native tool, so they survive an
      // explore-only session.
      if (variant !== 'judge') {
        assert.match(text, /^\d+\. Literal text: `grep`\. File names or patterns: `find`\.$/m, variant);
        assert.match(text, /^\d+\. (?:Markdown docs and file text `explore_code` did not return: `read`|Use `read`)/m, variant);
      }
      assert.deepEqual(numbers(text), numbers(text).map((_, index) => index + 1), `${variant} renumbers from 1`);
    }
    const primary = run({ selectedTools: [EXPLORE] }, {}, ['node']);
    assert.doesNotMatch(primary, /`(?:symbol_search|callers_of|impact_of|changed_tests|run_tests)`/, 'orchestrator');
    // The orchestrator keeps the gate, the `grep`/`find`, the `read` and the `bash` step; `ls`, `search`, `callers`
    // and `impact` are dropped and the survivors renumber to 1..4.
    assert.deepEqual(numbers(primary), [1, 2, 3, 4]);
    assert.match(primary, /^2\. Literal text: `grep`\. File names or patterns: `find`\.$/m);
    assert.match(primary, /^3\. Markdown docs, skills, ODD and file text `explore_code` did not return: `read`\.$/m);
    assert.match(primary, /^4\. Git history and diffs, tests, builds and other commands: `bash`\.$/m);
  });

  test('a session without `ls` gets the orchestrator text without that step, and one holding it gets it unchanged', () => {
    const step = 'A directory\'s entries: `ls`.';
    const without = run({ selectedTools: ALL_TOOLS }, {}, ['node']);
    assert.ok(!without.includes(step), 'no `ls` step');
    assert.deepEqual(numbers(without), numbers(without).map((_, index) => index + 1), 'renumbers from 1');
    assert.equal(run({ selectedTools: [...FULL_TOOLS, LS] }, {}, ['node']), file('orchestrator'), 'unchanged when held');
  });

  test('a standalone line that acts with `ls` is dropped too', () => {
    const text = [
      '## Code exploration',
      '',
      'Literal text: `grep`. File names or patterns: `find`. File text `explore_code` did not return: `read`.',
      'A directory\'s entries: `ls`.',
      '',
      'In scoped re-judgment, use the findings.',
    ].join('\n');
    assert.equal(
      rules.toolBoundedText(text, [EXPLORE]),
      [
        '## Code exploration',
        '',
        'Literal text: `grep`. File names or patterns: `find`. File text `explore_code` did not return: `read`.',
        '',
        'In scoped re-judgment, use the findings.',
      ].join('\n'),
    );
    assert.equal(rules.toolBoundedText(text, [EXPLORE, LS]), text);
  });

  test('a session holding every native tool and `ls` leaves every text unchanged', () => {
    assert.equal(run({ selectedTools: [...FULL_TOOLS, LS] }, {}, ['node']), file('orchestrator'));
    for (const [agent, variant] of Object.entries(AGENTS)) {
      const full = child(agent, [...FULL_TOOLS, LS]);
      assert.equal(run({ selectedTools: [] }, full.env, full.argv), file(variant), agent);
    }
  });
});

// S8c and S9: what the prose says, in the words the findings asked for.
describe('what the words say', () => {
  const root = path.join(__dirname, '..', '..');
  const doc = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
  const prose = (variant) => file(variant).replace(/\s+/g, ' ');

  test('the orchestrator says what `impact` reaches is not an authorized edit (S9a)', () => {
    assert.match(prose('orchestrator'), /not authorized edits/);
    assert.match(prose('orchestrator'), /never widen the allowed edit surfaces/);
  });

  test('the worker identifies the symbol before `impact` and chooses an implementation before adding code (S9b)', () => {
    const text = file('worker');
    assert.ok(text.indexOf('explore_code') < text.indexOf('impact_of'), 'the symbol comes first');
    assert.match(prose('worker'), /The symbol the change touches, when the task does not name it/);
    assert.match(prose('worker'), /Before adding code, choose an existing implementation over a new one/);
    assert.match(prose('worker'), /Before editing shared code: `impact_of`/);
    assert.match(prose('worker'), /an ordinary edit reads the file it changes/);
  });

  // S11c: the injected-call confirmation and the explicit read exception were lost in the rewrite; both are back.
  test('the worker confirms `callers_of` with `explore_code` and states the read exception (S11c)', () => {
    assert.match(
      prose('worker'),
      /confirm with `explore_code` when the call may go through an injected object or a callback/,
    );
    assert.match(prose('worker'), /the lines `explore_code` printed count as read for the rest/);
    assert.match(prose('worker'), /`read` a `\(gap\)` before editing it/);
    assert.match(prose('worker'), /Use `read` for the files you will edit/);
  });

  test('the reference states the index-file rule, the renumbering, the orchestrator exemption and the entry it takes back out (S8, S9c)', () => {
    const text = doc('docs/reference.md').replace(/\s+/g, ' ');
    assert.match(text, /indexed project \(`.codegraph\/codegraph\.db` at or above it\)/);
    assert.match(text, /renumbered from 1/);
    assert.match(text, /orchestrator's rule is added everywhere/);
    assert.match(text, /takes its own entry back out of `mcpServers\.codegraph`/);
  });

  // S11d: the worker row says what the worker text says.
  test('the worker row of the reference matches the worker text (S11d)', () => {
    const text = doc('docs/reference.md').replace(/\s+/g, ' ');
    const row = /\| worker \| ([^|]*) \|/.exec(text);
    assert.ok(row, 'the worker row is in the table');
    for (const phrase of ['`callers` confirmed with `explore` for an injected object or a callback', 'count as read for the rest', 'an ordinary edit too']) {
      assert.ok(row[1].includes(phrase), `${phrase} in the worker row`);
    }
  });

  // S12: the partial-name step resolves the match before `impact` and `callers` run, and the row says
  // what the text says: `explore` by behavior before adding code, `search` for a name part and an old name.
  test('the worker resolves a partial-name match and the row says so (S12)', () => {
    assert.match(prose('worker'), /`symbol_search`, then `explore_code`/);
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

  // S13, S14 and S25: the docs cite the new heading, say `grep` and `find` are steps of the workflow, and record that
  // no text carries a prohibition; no doc quotes the old heading as the block's own.
  test('the reference, the invariant and the README cite the new heading, the new steps and where `bash` is named (S13, S14)', () => {
    const reference = doc('docs/reference.md').replace(/\s+/g, ' ');
    assert.match(reference, /## Code exploration` block in the system prompt/);
    assert.doesNotMatch(reference, /`## CodeGraph`/);
    assert.match(reference, /are steps of the same workflow/);
    assert.match(reference, /only the orchestrator's text names `bash` for command execution/);
    assert.doesNotMatch(reference, /prohibition/);
    const invariant = doc('docs/codebase/invariants.md').replace(/\s+/g, ' ');
    assert.match(invariant, /\*\*The `## Code exploration` section is advice/);
    assert.doesNotMatch(invariant, /\*\*The `## CodeGraph` section/);
    assert.match(invariant, /are steps of that workflow/);
    assert.match(invariant, /no text bans any shell command/);
    assert.doesNotMatch(invariant, /prohibition sentence/);
    const readme = doc('README.md').replace(/\s+/g, ' ');
    assert.match(readme, /`## Code exploration` tells a session/);
    assert.match(readme, /`grep` for literal text and `find` for file names or patterns are steps of it/);
    assert.match(readme, /a directory's entries with `ls` only in the orchestrator's text/);
  });

  // S19b: the citations S14 and S15 left behind. The code map names the block the hook appends by its current
  // heading, and the reference says the entry the package takes back out is exactly the one it used to write,
  // field for field, and names the four native tools that replaced it.
  test('the docs cite the current heading, the entry the package takes back out and the four native names (S19b)', () => {
    const map = doc('docs/codebase/code-map.md').replace(/\s+/g, ' ');
    assert.doesNotMatch(map, /`## CodeGraph`/, 'the code map cites no old heading');
    assert.match(map, /`## Code exploration`/);
    const reference = doc('docs/reference.md').replace(/\s+/g, ' ');
    assert.match(reference, /exactly the one it used to write, field for field/);
    assert.match(reference, /`explore_code`, `symbol_search`, `callers_of`, `impact_of`/);
    assert.doesNotMatch(reference, /replaced with the five/);
  });
});

describe('extension wiring', () => {
  // Required here, before either test snapshots the environment: the fixture points the CodeGraph wiring at scratch Pi
  // directories when it is first required, and the snapshot of a test that required it later would delete them.
  const { loadExtension } = require('../fixtures/load-extension.ts');

  test('before_agent_start injects the section for a session that holds the tool', async () => {
    const saved = { ...process.env };
    delete process.env.GENTLE_PI_AGENTS_CHILD;
    delete process.env.ODD_WORKTREE_PROMPT;
    try {
      const { hooks } = await loadExtension({});
      const handlers = hooks.filter(([name]) => name === 'before_agent_start').map(([, handler]) => handler);
      assert.ok(handlers.length >= 1, 'the section has a before_agent_start handler');
      const options: any = { selectedTools: [...FULL_TOOLS, LS] };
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

  // S11b: the extension answers both questions through `lib/codegraph/codegraph-index.ts`. A child outside an index and a
  // checkout gets nothing, which only holds when the extension supplies `exists` too — the prompt module has no
  // fallback of its own and fails open without it.
  test('the extension answers the index question through `codegraph-index.js`', async () => {
    const saved = { ...process.env };
    process.env.GENTLE_PI_AGENTS_CHILD = '1';
    process.env.GENTLE_PI_AGENTS_REQUESTED_TOOLS = EXPLORE;
    delete process.env.ODD_WORKTREE_PROMPT;
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-rules-wire-outside-'));
    try {
      const { hooks } = await loadExtension({});
      const handlers = hooks.filter(([name]) => name === 'before_agent_start').map(([, handler]) => handler);
      const options: any = { selectedTools: [] };
      for (const handler of handlers) await handler({ systemPromptOptions: options }, { cwd: outside });
      assert.doesNotMatch(String(options.appendSystemPrompt), /## Code exploration/, 'a child gets no section outside an index');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });
});

test('a child with an explicit selection does not get a section for a requested-only explore tool', () => {
  const event: any = { systemPromptOptions: { selectedTools: ['bash', 'read', 'grep', 'find'] } };
  rules.appendCodegraphSection(event, {
    env: { GENTLE_PI_AGENTS_CHILD: '1', GENTLE_PI_AGENTS_REQUESTED_TOOLS: 'explore_code' },
    argv: ['/tmp/gentle-pi-subagent-gentle-ai-verify-abc/prompt'],
  });
  assert.equal(event.systemPromptOptions.appendSystemPrompt, undefined);
});

test('role prompts use the graph for decisions, not routine checks', () => {
  const role = (name) => rules.sectionText(name);
  assert.match(role('orchestrator'), /on shared symbols the change touches/);
  assert.match(role('orchestrator'), /When the focused checks for a change are unclear: `changed_tests`/);
  assert.match(role('worker'), /If the change exposes an interaction the planned checks miss: `changed_tests`.*report the gap/);
  assert.match(role('verify'), /If a spec-derived probe needs examples of an affected interaction: `changed_tests`.*tests to read/);
  assert.match(role('explore'), /If the handoff needs to explain what a proposed change reaches: `impact_of`/);
  assert.doesNotMatch(role('explore'), /ask again whenever/);
  assert.match(role('fix'), /When a fix changes what callers rely on: `callers_of`/);
  assert.match(role('fix'), /When a fix touches shared code: `impact_of`/);
  assert.doesNotMatch(role('fix'), /`bash`/);
  assert.match(role('judge'), /follow a regression hypothesis from the diff/);
  assert.doesNotMatch(role('judge'), /on each changed symbol/);
});
