'use strict';
// S10 preview: the collapsed CodeGraph card only states facts the program
// printed. Every case goes through lib/codegraph/codegraph-card-preview.ts and its
// injected-free surface (the module is pure: no Pi, no theme, no disk), and the
// inputs are the recorded output shapes in tools/fixtures/card-codegraph-outputs.js
// or the command strings a `bash` call carries.
const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  CODEGRAPH_MARK,
  CODEGRAPH_TITLE_ROLE,
  CODEGRAPH_TOOL,
  codeGraphCollapsedRows,
  codeGraphInitOutcome,
  codeGraphPreview,
  codeGraphResultSummary,
  codeGraphSyncOutcome,
  codegraphCallFromCommand,
  codegraphHeading,
  codegraphKnobs,
  codegraphNativeTool,
  headingField,
  projectPathSegment,
  cardText,
} = require('../../lib/codegraph/codegraph-card-preview.ts');
const {
  EXPLORE,
  EXPLORE_PINNED,
  INIT_EXISTING,
  INIT_FACTS,
  INIT_FAILED,
  INIT_FRESH,
  QUERY,
  QUERY_EMPTY,
  SYNC_CHANGED,
  SYNC_NO_FILES,
  SYNC_UP_TO_DATE,
} = require('../fixtures/card-codegraph-outputs.ts');

test('the identity is the tool name, its own mark and the theme role its card wears', () => {
  assert.equal(CODEGRAPH_TOOL, 'codegraph');
  assert.equal(CODEGRAPH_MARK, '\u{F01BC}', 'the database glyph is the tool\'s own icon');
  assert.equal(CODEGRAPH_TITLE_ROLE, 'mdCode', 'the title role is the shell theme\'s own slot, never a colour');
});

test('an init card collapses to the one sentence the tool printed', () => {
  assert.equal(codeGraphInitOutcome(INIT_FRESH), 'initialized');
  assert.equal(codeGraphInitOutcome(INIT_EXISTING), 'already initialized');
  // No concluding sentence is no outcome: the card keeps the rows it has.
  assert.equal(codeGraphInitOutcome(INIT_FACTS), undefined);
  assert.equal(codeGraphInitOutcome(INIT_FAILED), undefined);
  assert.deepEqual(codeGraphCollapsedRows('init', INIT_FRESH, false, false), { text: '→ initialized', rows: 1, tail: false });
  assert.deepEqual(codeGraphCollapsedRows('init', INIT_EXISTING, false, false), { text: '→ already initialized', rows: 1, tail: false });
});

// S4: the outcome is what the call DID, not its body, so a card of this
// package never loses that row to the minimized level. The index facts still
// wait for the reader's expansion, and every other operation hides as before.
test('S4: a minimized init keeps its outcome row, and only that row', () => {
  assert.deepEqual(codeGraphCollapsedRows('init', INIT_FRESH, false, true), { text: '→ initialized', rows: 1, tail: false });
  assert.deepEqual(codeGraphCollapsedRows('init', INIT_EXISTING, false, true), { text: '→ already initialized', rows: 1, tail: false });
  assert.equal(codeGraphCollapsedRows('init', INIT_FACTS, false, true), undefined, 'no outcome sentence, no row: the facts wait for the expansion');
  assert.equal(codeGraphCollapsedRows('sync', SYNC_CHANGED, false, true), undefined, 'every other operation still hides its body at minimal');
  assert.deepEqual(codeGraphCollapsedRows('sync', SYNC_CHANGED, false, false), { text: '→ synced 3 changed files', rows: 1, tail: false }, 'and the default level is unchanged');
});

test('an init without a concluding sentence previews the facts it reported', () => {
  assert.deepEqual(codeGraphCollapsedRows('init', INIT_FACTS, false, false), {
    text: '◆  Indexed 2 files\n●  5 nodes, 7 edges in 239ms',
    rows: 3,
    tail: true,
  });
});

test('a sync is told apart from an init, in the words sync itself printed', () => {
  assert.equal(codeGraphSyncOutcome(SYNC_CHANGED), 'synced 3 changed files');
  assert.equal(codeGraphSyncOutcome(SYNC_NO_FILES), 'synced 1 changed files');
  assert.equal(codeGraphSyncOutcome(SYNC_UP_TO_DATE), 'already up to date');
  // An init log states no sync outcome, and a sync log states no init one.
  assert.equal(codeGraphSyncOutcome(INIT_FRESH), undefined);
  assert.equal(codeGraphInitOutcome(SYNC_CHANGED), undefined);
  assert.deepEqual(codeGraphCollapsedRows('sync', SYNC_CHANGED, false, false), { text: '→ synced 3 changed files', rows: 1, tail: false });
  assert.deepEqual(codeGraphCollapsedRows('sync', SYNC_UP_TO_DATE, false, false), { text: '→ already up to date', rows: 1, tail: false });
  // A sync that printed no such sentence keeps the rows it did print.
  const quiet = ['┌  Syncing CodeGraph', '│', 'Resolved 4 pending references', '└  Done'].join('\n');
  assert.equal(codeGraphSyncOutcome(quiet), undefined);
  assert.deepEqual(codeGraphCollapsedRows('sync', quiet, false, false), {
    text: '┌  Syncing CodeGraph\nResolved 4 pending references\n└  Done',
    rows: 3,
    tail: true,
  });
});

test('a query and an explore summarize the count their own output stated', () => {
  assert.equal(codeGraphResultSummary('query', QUERY), '2 results');
  assert.equal(codeGraphResultSummary('query', QUERY_EMPTY), '0 results');
  assert.equal(codeGraphResultSummary('explore', EXPLORE), '2 symbols in 1 file');
  assert.equal(codeGraphResultSummary('explore', EXPLORE_PINNED), '1 symbol in 2 files', 'a further clause on the same sentence states more, not something else');
  // A shape the module cannot read yields no count at all.
  assert.equal(codeGraphResultSummary('query', 'some unexpected banner'), undefined);
  assert.equal(codeGraphResultSummary('explore', '**Exploration: alpha**'), undefined);
  assert.equal(codeGraphResultSummary('init', QUERY), undefined);
  assert.deepEqual(codeGraphCollapsedRows('query', QUERY, false, false), { text: '→ 2 results', rows: 1, tail: false });
  assert.deepEqual(codeGraphCollapsedRows('explore', EXPLORE, false, false), { text: '→ 2 symbols in 1 file', rows: 1, tail: false });
});

test('an unreadable shape keeps the rows it printed, and a failure its reason', () => {
  const unknown = ['first printed row', 'second printed row'].join('\n');
  assert.deepEqual(codeGraphCollapsedRows('query', unknown, false, false), { text: unknown, rows: 3, tail: true });
  const failed = codeGraphCollapsedRows('init', INIT_FAILED, true, false);
  assert.match(failed.text, /Failed: EACCES/);
  assert.match(failed.text, /run "codegraph init" again/, 'the instruction the program printed stays with the reason');
  // A withheld card draws no rows, but a failure always says why.
  assert.equal(codeGraphCollapsedRows('query', QUERY, false, true), undefined);
  assert.match(codeGraphCollapsedRows('init', INIT_FAILED, true, true).text, /Failed:/);
  // An empty result is no row at all, not a zero it did not state.
  assert.equal(codeGraphCollapsedRows('query', '  \n\n', false, false), undefined);
});

test('the preview keeps the last rows it printed and drops the progress box', () => {
  assert.equal(codeGraphPreview(INIT_FRESH), ['◆  Indexed 1 files', '●  3 nodes, 2 edges in 208ms', '└  Done'].join('\n'));
  assert.equal(codeGraphPreview('', 3), '');
  assert.equal(codeGraphPreview('a\nb\nc\nd', 2), 'c\nd');
});

test('the identity reads the operation and query from the bash command', () => {
  assert.deepEqual(codegraphCallFromCommand('codegraph init /tmp/ws'), { operation: 'init' });
  assert.deepEqual(codegraphCallFromCommand('codegraph sync'), { operation: 'sync' });
  assert.deepEqual(codegraphCallFromCommand('codegraph query --path /tmp/ws --limit 5 -- alpha'), { operation: 'query', query: 'alpha' });
  assert.deepEqual(codegraphCallFromCommand('codegraph explore --path /tmp/ws --max-files 5 -- "a b"'), { operation: 'explore', query: 'a b' });
  // Without a `--` separator only a lone payload is readable; flags are never guessed into the query.
  assert.deepEqual(codegraphCallFromCommand('codegraph query alpha'), { operation: 'query', query: 'alpha' });
  assert.deepEqual(codegraphCallFromCommand('codegraph query --path /tmp/ws alpha'), { operation: 'query' });
  // A composition belongs to its last CodeGraph step.
  assert.deepEqual(codegraphCallFromCommand('cd /tmp/ws && codegraph init'), { operation: 'init' });
  assert.deepEqual(codegraphCallFromCommand('CI=1 codegraph init'), { operation: 'init' });
  assert.deepEqual(codegraphCallFromCommand('/usr/local/bin/codegraph init'), { operation: 'init' });
  assert.deepEqual(codegraphCallFromCommand('codegraph explore auth && git status'), { operation: 'explore', query: 'auth' });
});

test('every codegraph invocation is a CodeGraph call, whatever its subcommand or composition', () => {
  // The deciding fact is that `codegraph` is the command word of a segment: no
  // operation is read for the card's heading, so a subcommand this reader cannot
  // interpret, a flags-only invocation and several subcommands in one command all
  // count — and none of them needs an operation to be drawn.
  for (const [command, expected] of [
    ['codegraph', {}],
    ['codegraph --help', {}],
    ['codegraph --version', {}],
    ['codegraph status', { operation: 'status' }],
    ['codegraph callers worktreeListView', { operation: 'callers' }],
    ['codegraph node warpPendingGate', { operation: 'node' }],
    ['codegraph status 2>&1 | head -40', { operation: 'status' }],
    ['codegraph init && ./script', { operation: 'init' }],
    ['codegraph init; rm -rf src', { operation: 'init' }],
    // A package runner that executes the program it names is the program too.
    ['npx codegraph status', { operation: 'status' }],
    ['pnpm exec codegraph status', { operation: 'status' }],
  ]) {
    assert.deepEqual(codegraphCallFromCommand(command), expected, command);
  }

  // The commands a session really ran, one whole composition each.
  const helpAndStatus = 'codegraph --help 2>&1 | head -60; echo "--- STATUS ---"; codegraph status 2>&1 | head -40';
  assert.deepEqual(codegraphCallFromCommand(helpAndStatus), { operation: 'status' }, 'the last CodeGraph step names the operation');
  const queries = [
    'echo "=== codegraph query cardBodyRows ==="; codegraph query cardBodyRows 2>&1 | head -20; echo;',
    'echo "=== codegraph callers worktreeListView ==="; codegraph callers worktreeListView 2>&1 | head -20; echo;',
    'echo "=== codegraph node warpPendingGate ==="; codegraph node warpPendingGate 2>&1 | head -40',
  ].join(' ');
  assert.equal(codegraphCallFromCommand(queries) !== undefined, true, 'a sequence of CodeGraph steps is one CodeGraph call');
});

test('S5: any segment whose program is codegraph is a CodeGraph call, with its arguments', () => {
  for (const [command, expected] of [
    ['codegraph', {}],
    ['codegraph status .', { operation: 'status' }],
    ['codegraph status', { operation: 'status' }],
    ['/usr/local/bin/codegraph status .', { operation: 'status' }],
    ['npx codegraph status .', { operation: 'status' }],
    ['pnpm exec codegraph status .', { operation: 'status' }],
    ['yarn codegraph status .', { operation: 'status' }],
    ['yarn exec codegraph status .', { operation: 'status' }],
    ['bunx codegraph status .', { operation: 'status' }],
    ['cd /tmp/ws && codegraph status .', { operation: 'status' }],
    ['codegraph status .; echo done', { operation: 'status' }],
    ['codegraph status . | head', { operation: 'status' }],
    ['codegraph status . || true', { operation: 'status' }],
  ]) {
    assert.deepEqual(codegraphCallFromCommand(command), expected, command);
  }

  // A string or a different program that merely mentions it is never the program.
  for (const command of ['echo codegraph', 'echo "codegraph status ."', 'git -C codegraph status', 'node codegraph.js init', 'cat codegraph status .']) {
    assert.equal(codegraphCallFromCommand(command), undefined, command);
  }
});

test('S6: the explored project is a last path segment, and only when it is not the session cwd', () => {
  const checkout = '/home/jona/.pi/agent/git/github.com/Gentleman-Programming/gentle-shell';
  assert.equal(projectPathSegment(checkout, '/work/repo'), 'gentle-shell', 'the last segment, never the full path');
  assert.equal(projectPathSegment(`${checkout}/`, '/work/repo'), 'gentle-shell', 'a trailing slash is not part of the segment');
  assert.equal(projectPathSegment('C:\\work\\gentle-shell', 'C:\\other'), 'gentle-shell', 'either path separator');
  assert.equal(projectPathSegment('/work/repo', '/work/repo'), undefined, 'the session cwd names no other checkout');
  assert.equal(projectPathSegment('/work/repo/', '/work/repo'), undefined, 'a trailing slash does not make it another checkout');
  assert.equal(projectPathSegment('gentle-shell', '/work/repo/gentle-shell'), undefined, 'a bare name compares equal to the same name as cwd');
  assert.equal(projectPathSegment('gentle-shell', '/work/repo'), 'gentle-shell', 'a bare name elsewhere is another checkout');
  assert.equal(projectPathSegment(undefined, '/work/repo'), undefined);
  assert.equal(projectPathSegment('', '/work/repo'), undefined);
  assert.equal(projectPathSegment('   ', '/work/repo'), undefined);
  assert.equal(projectPathSegment(checkout, undefined), 'gentle-shell', 'a seam that cannot answer still names the explicit argument');
});

// S6 (T14): `.` and `..` are resolved LEXICALLY before the cwd comparison, so a
// path that climbs and returns names no other checkout. No filesystem read: the
// same strings answer the same on a path that does not exist.
test('S6: `.` and `..` are resolved lexically before the cwd comparison', () => {
  const cwd = '/work/repo';
  assert.equal(projectPathSegment('/work/repo/../repo', cwd), undefined, 'a path that climbs and comes back is the same checkout');
  assert.equal(projectPathSegment('/work/repo/.', cwd), undefined, 'a trailing `/.` is the same checkout');
  assert.equal(projectPathSegment('../repo', cwd), undefined, 'a relative path is read against the cwd, exactly like the shell');
  assert.equal(projectPathSegment('.', cwd), undefined, 'the cwd itself names no other checkout');
  assert.equal(projectPathSegment('./repo', cwd), 'repo', 'a `./` child really is another checkout');
  assert.equal(projectPathSegment('/work/repo/../other', cwd), 'other', 'a resolved sibling still names its last segment');
  assert.equal(projectPathSegment('../gentle-shell', cwd), 'gentle-shell', 'the segment is the RESOLVED checkout\'s own');
  assert.equal(projectPathSegment('/work/repo/..', cwd), 'work', 'the parent is named by its own segment, never by the literal `..`');
  assert.equal(projectPathSegment('C:\\work\\repo\\..\\repo', 'C:\\work\\repo'), undefined, 'either separator, resolved');
  assert.equal(projectPathSegment('/does/not/exist/../exist', '/does/not/exist'), undefined, 'the answer never depends on the path existing');
});

test('a command that merely mentions codegraph is not a CodeGraph call', () => {
  for (const command of [
    'echo codegraph init',
    'git log --grep codegraph',
    'cat codegraph.json',
    'node codegraph.js init',
    'mytool codegraph init',
    'codegraph-cli init',
    'pnpm test',
    'pnpm test && ls',
    'grep -r codegraph src',
    '',
  ]) {
    assert.equal(codegraphCallFromCommand(command), undefined, command);
  }
  // A value that is not a command string is no call, and never throws.
  for (const value of [undefined, null, 42, {}, []]) assert.equal(codegraphCallFromCommand(value), undefined);
});

test('tool output reaches the card as text, without the terminal sequences around it', () => {
  assert.equal(cardText('\u001B[36mSearch\u001B[39m\u0000 \u001B]0;title\u0007'), 'Search ');
  const coloured = `\u001B[36mSearch Results for "alpha":\u001B[39m\n\nfunction    alpha\n  src/a.ts:1`;
  assert.equal(codeGraphResultSummary('query', cardText(coloured)), '1 result');
});

// ---- S1, S2: the combined heading of every CodeGraph tool ----

test('S8: the six native tools are the only names this card claims, with their short name and field', () => {
  // One table decides what the heading paints (L10): the registered name the agent calls, the short
  // name it reads, the argument that names the call and the knobs its own definition declares.
  for (const [tool, short, field, knobs] of [['explore_code', 'explore', 'query', ['maxFiles']], ['symbol_search', 'search', 'query', ['kind', 'limit']], ['callers_of', 'callers', 'symbol', ['file', 'limit', 'offset']], ['impact_of', 'impact', 'symbol', ['file', 'depth']], ['changed_tests', 'changed', 'files', ['cases', 'depth']], ['run_tests', 'run', 'files', ['cases', 'depth', 'runner']]]) {
    assert.deepEqual(codegraphNativeTool(tool), { heading: short, field, knobs }, tool);
  }
  // The four MCP tools the entry used to expose are none of this card's any more, under either
  // spelling the host reports, and another server's tool never was.
  for (const name of ['codegraph_explore', 'mcp__codegraph__codegraph_explore', 'codegraph_search', 'mcp__codegraph__codegraph_search', 'codegraph_callers', 'mcp__codegraph__codegraph_callers', 'codegraph_impact', 'mcp__codegraph__codegraph_impact', 'codegraph', 'codegraph_status', 'codegraph_node', 'mcp__other__codegraph_search', 'mcp__codegraph__search', 'codegraph_search_x', 'search', 'bash', undefined, 42]) {
    assert.equal(codegraphNativeTool(name), undefined, String(name));
  }
});

test('S1, S8: a declared field states its value, and a changed file list states the list', () => {
  // The one reader a declared field goes through: a string array — the files `changed_tests` is
  // called with — is its entries as the card draws them, joined with `, ` in the order sent.
  assert.equal(headingField(['lib/a.js', 'lib/b.js']), 'lib/a.js, lib/b.js');
  assert.equal(headingField(['  lib/a.js  ', '\u001B[36mlib/b.js\u001B[39m', 'src/\u0007c.js']), 'lib/a.js, lib/b.js, src/c.js', 'trimmed, without the terminal sequences, in order');
  assert.equal(headingField(['lib/a.js', '', '   ', 42, null, undefined, {}, 'lib/b.js']), 'lib/a.js, lib/b.js', 'only an entry that states something is one');
  assert.equal(headingField(['lib/a.js']), 'lib/a.js');
  // No usable entry is no field at all, and nothing throws.
  for (const value of [[], ['', 42, null, undefined], undefined, null, {}]) {
    assert.equal(headingField(value), undefined, JSON.stringify(value));
  }
  // Everything else states itself exactly the way a plain field always has.
  assert.equal(headingField('lib/a.js'), 'lib/a.js');
  assert.equal(headingField('  createWorktree  '), 'createWorktree');
  assert.equal(headingField(42), '42', 'a number is a field the way it always was');
  assert.equal(headingField(Number.NaN), undefined);
  assert.equal(headingField(Number.POSITIVE_INFINITY), undefined);
  assert.doesNotThrow(() => headingField(Symbol('x')));
});

test('S2: the knobs are the ones the call set, in its tool\'s declared order', () => {
  assert.deepEqual(codegraphKnobs({ query: 'x', maxFiles: 10 }, 'explore_code'), [{ name: 'maxFiles', value: '10' }]);
  assert.deepEqual(codegraphKnobs({ query: 'x', offset: 10, limit: 5, kind: 'function' }, 'symbol_search'), [
    { name: 'kind', value: 'function' },
    { name: 'limit', value: '5' },
  ], 'the declared order, never the order the arguments arrived in');
  assert.deepEqual(codegraphKnobs({ symbol: 'x', offset: 10, limit: 5, file: 'src/a.js' }, 'callers_of'), [
    { name: 'file', value: 'src/a.js' },
    { name: 'limit', value: '5' },
    { name: 'offset', value: '10' },
  ]);
  assert.deepEqual(codegraphKnobs({ symbol: 'x', depth: 2, file: 'src/a.js' }, 'impact_of'), [
    { name: 'file', value: 'src/a.js' },
    { name: 'depth', value: '2' },
  ]);
  // Only a knob the call itself passed: a default the caller never sent is never invented,
  // an argument the tool does not declare is no knob, and an unusable value is none either.
  assert.deepEqual(codegraphKnobs({ query: 'x' }, 'symbol_search'), []);
  assert.deepEqual(codegraphKnobs({ query: 'x', limit: 10, depth: 2 }, 'explore_code'), [], 'explore_code declares maxFiles alone');
  assert.deepEqual(codegraphKnobs({ query: 'x', kind: '', limit: Number.NaN, offset: null }, 'symbol_search'), [], 'no empty, unreadable or null knob');
  assert.deepEqual(codegraphKnobs({ query: 'x', kind: '  function  ' }, 'symbol_search'), [{ name: 'kind', value: 'function' }], 'a value is read as text');
  assert.deepEqual(codegraphKnobs(undefined, 'symbol_search'), [], 'an unreadable call sets no knobs');
  assert.deepEqual(codegraphKnobs(42, 'symbol_search'), []);
  // A tool that declares none — the `codegraph` tool's own subcommands, and `bash` — draws none.
  assert.deepEqual(codegraphKnobs({ maxFiles: 5, query: 'x' }, 'status'), []);
  assert.deepEqual(codegraphKnobs({ maxFiles: 5 }, undefined), []);
});

test('S1, S8: the heading is the short name, the field it named, the checkout and the knobs', () => {
  // A native tool contributes its own short name and the argument its definition names (L10).
  assert.deepEqual(codegraphHeading({ surface: 'native', tool: 'explore_code', operation: 'explore', query: 'createWorktree listWorktrees', knobs: [{ name: 'maxFiles', value: '10' }] }), {
    title: 'explore',
    lead: 'createWorktree listWorktrees',
    project: undefined,
    knobs: 'maxFiles 10',
  });
  assert.deepEqual(codegraphHeading({ surface: 'native', tool: 'symbol_search', operation: 'search', query: 'worktree', knobs: [{ name: 'kind', value: 'function' }, { name: 'limit', value: '5' }] }), {
    title: 'search',
    lead: 'worktree',
    project: undefined,
    knobs: 'kind function · limit 5',
  });
  assert.deepEqual(codegraphHeading({ surface: 'native', tool: 'callers_of', operation: 'callers', symbol: 'listWorktrees' }), { title: 'callers', lead: 'listWorktrees', project: undefined, knobs: undefined });
  assert.deepEqual(codegraphHeading({ surface: 'native', tool: 'impact_of', operation: 'impact', symbol: 'listWorktrees', project: 'gentle-shell', knobs: [{ name: 'depth', value: '2' }] }), {
    title: 'impact',
    lead: 'listWorktrees',
    project: 'gentle-shell',
    knobs: 'depth 2',
  });
  // The test answer is called with the files that changed, so its heading carries that list, in the
  // order the call sent it (S1, S8).
  assert.deepEqual(codegraphHeading({ surface: 'native', tool: 'changed_tests', operation: 'changed', files: ['lib/a.js', 'lib/b.js'] }), {
    title: 'changed',
    lead: 'lib/a.js, lib/b.js',
    project: undefined,
    knobs: undefined,
  });
  assert.deepEqual(codegraphHeading({ surface: 'native', tool: 'changed_tests', operation: 'changed', files: 'lib/a.js, lib/b.js' }), { title: 'changed', lead: 'lib/a.js, lib/b.js', project: undefined, knobs: undefined }, 'a field that states its own text is drawn as it always was');
  assert.deepEqual(codegraphHeading({ surface: 'native', tool: 'changed_tests', operation: 'changed', files: ['lib/a.js'], project: 'gentle-shell' }), { title: 'changed', lead: 'lib/a.js', project: 'gentle-shell', knobs: undefined });
  // A call that sent no usable file list draws no field: the heading stays the short name alone.
  for (const files of [undefined, null, [], ['', 42, null, undefined], {}]) {
    const heading = codegraphHeading({ surface: 'native', tool: 'changed_tests', operation: 'changed', ...(files === undefined ? {} : { files }) });
    assert.equal(heading.title, 'changed', String(files));
    assert.equal(heading.lead, undefined, `no field for ${JSON.stringify(files)}`);
  }
  // The `codegraph` tool still names its subcommand, and its input is the `query` it ran; a call
  // that named none, like one whose operation has not streamed in yet, states the tool alone.
  assert.deepEqual(codegraphHeading({ surface: 'tool', operation: 'explore', query: 'auth login' }), { title: 'codegraph', lead: 'explore · auth login', project: undefined, knobs: undefined });
  assert.deepEqual(codegraphHeading({ surface: 'tool', operation: 'status' }), { title: 'codegraph', lead: 'status', project: undefined, knobs: undefined });
  assert.deepEqual(codegraphHeading({ surface: 'tool', operation: '...' }), { title: 'codegraph', lead: '...', project: undefined, knobs: undefined });
  // An unreadable call draws the tool alone instead of throwing.
  for (const value of [undefined, null, 42, {}, []]) assert.doesNotThrow(() => codegraphHeading(value));
  assert.equal(codegraphHeading({}).lead, '...');
  assert.equal(codegraphHeading({}).title, CODEGRAPH_TOOL);
});
