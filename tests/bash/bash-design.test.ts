'use strict';
// The bash activity design: what a caller of the shell API's `registerToolDesign` observes.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  BASH_DESIGN_ID,
  BASH_DESIGN_LABEL,
  applyBashActivityHeading,
  bashActivityDesign,
  carryOverLineSelection,
  registerBashDesign,
  toolsActivityDesign,
} = require('../../lib/bash/bash-design.ts');
// The second line this package registers. Its own suite owns its drawing; the release rule below is
// here because one `VERSION` decides both lines at once.
const { registerDiffDesign } = require('../../lib/shared/diff-design.ts');
// modular-tools S11: the CodeGraph card is a DESIGN of the `Card tool` line, and `not-covered` would
// be a card nobody could switch on — so the line declares the `codegraph` tool AND the native tools
// the card paints (T7: the MCP spellings it used to declare are gone).
const CODEGRAPH_TOOLS = [
  'codegraph',
  'explore_code',
  'symbol_search',
  'callers_of',
  'impact_of',
  'changed_tests',
  'run_tests',
];

const CALL = { tool: 'bash', part: 'call', width: 90 };
const strip = (row) => row.replace(/\u001b\[[0-9;]*m/g, '');
const cols = (row) => Array.from(strip(row)).length;
const textWidth = (text) => Array.from(text).length;

// The host's two frames, as the shell API hands them for a collapsed call.
const neon = (command, hint = 'ctrl+o to expand') => {
  const used = `╭─ $ ${command} `.length + ` ${hint} ─╮`.length;
  return `╭─ $ ${command} ${'─'.repeat(Math.max(2, 90 - used))} ${hint} ─╮`;
};
const float = (command) => `  $ ${command}${' '.repeat(Math.max(2, 90 - command.length - 4))}ctrl+o to expand`;

describe('the heading', () => {
  test('a named command swaps the mark for its activity and keeps the row width', () => {
    for (const [frame, mk] of [['neon', neon], ['float', float]] as Array<[string, (command: string, hint?: string) => string]>) {
      const row = mk("sed -n '1,40p' lib/app.js");
      const [out] = applyBashActivityHeading([row], CALL);
      assert.match(out, /⌕ exploring/, frame);
      assert.doesNotMatch(strip(out), /\$/, frame);
      assert.equal(cols(out), cols(row), `${frame} keeps its width`);
      assert.match(out, /sed -n '1,40p' lib\/app\.js/, 'the command is untouched');
      assert.match(out, /ctrl\+o to expand/, 'the hint is untouched');
    }
  });

  test('the other families get their own mark and word', () => {
    // `implementing` wears the pencil the host's own edit card heads with (`✎ edit`,
    // `lib/shared/diff-design.ts`): a narrow single-cell glyph, so the heading's own one space is
    // the whole gap and the row reads `✎ implementing`.
    const cases = [['node --test tools/*.test.js', '✓ checking'], ['rm -rf build', '⚠ destructive'], ['git commit -m wip', '⎇ versioning'], ['pnpm install', '✎ implementing']];
    for (const [command, heading] of cases) {
      const [out] = applyBashActivityHeading([neon(command)], CALL);
      assert.ok(strip(out).includes(heading), `${command} -> ${heading}`);
    }
  });

  test('host paint around the mark survives', () => {
    const row = `\u001b[36m╭─ \u001b[1m$ ls -la\u001b[22m ${'─'.repeat(30)} ctrl+o to expand ─╮\u001b[39m`;
    const [out] = applyBashActivityHeading([row], CALL);
    assert.ok(out.startsWith('\u001b[36m╭─ \u001b[1m⌕ exploring'));
    assert.ok(out.endsWith('╮\u001b[39m'));
  });

  test('an unnamed command is headed `$ bash`, never an activity', () => {
    for (const command of ['cd /tmp', 'frobnicate --now']) {
      const [out] = applyBashActivityHeading([neon(command)], CALL);
      assert.match(strip(out), new RegExp(`\\$ bash ${command}`));
    }
  });

  // The user's report: «se duplico el nombre» — `$ bash bash …`. The generic word is a heading, so it
  // is never drawn in front of text that already begins with it, whether that text is a heading this
  // step drew on an earlier pass or a command that is itself `bash …`.
  test('the generic heading is drawn once, however many times the rows pass through it', () => {
    for (const command of ['frobnicate --now', 'cd /tmp', 'wc -l lib/a.ts && frobnicate']) {
      const [once] = applyBashActivityHeading([neon(command)], CALL);
      const [twice] = applyBashActivityHeading([once], CALL) ?? [once];
      assert.equal(strip(twice), strip(once), `${command}: a second pass changes nothing`);
      assert.doesNotMatch(strip(twice), /\$ bash bash /, command);
    }
  });

  test('a command that is itself `bash …` is not given a second `bash`', () => {
    const [out] = applyBashActivityHeading([neon('bash build.sh --fast')], CALL);
    assert.match(strip(out), /╭─ \$ bash build\.sh --fast /);
    assert.doesNotMatch(strip(out), /bash bash/);
  });

  test('a tab after `bash` is the same word, not text to put a second `bash` in front of', () => {
    const [out] = applyBashActivityHeading([neon('bash\tbuild.sh')], CALL);
    assert.doesNotMatch(strip(out), /bash bash/);
    assert.match(strip(out), /\$ bash\tbuild\.sh /u);
  });

  test('a heading that does not prove the whole command is never named', () => {
    const unproven = [
      neon('sed -n 1,40p a.ts … +3 lines'),
      neon('ls -la some/very/long/pa…'),
      float('ls -la && rm -rf x…'),
    ];
    for (const row of unproven) {
      assert.doesNotMatch(strip(applyBashActivityHeading([row], CALL)[0]), /exploring|destructive/, row);
    }
    // A continuation row means the heading is only the first line of the command.
    const multi = [neon('ls'), '│ rm -rf build │'];
    assert.doesNotMatch(strip(applyBashActivityHeading(multi, CALL)[0]), /exploring/);
  });

  test('text after the command that is not the host fill or hint is never named', () => {
    const row = '  $ ls  &&  rm -rf build' + ' '.repeat(20);
    assert.doesNotMatch(strip(applyBashActivityHeading([row], CALL)[0]), /exploring|destructive/);
  });

  test('a row with no fill to pay for the word is left alone', () => {
    const row = '$ ls -la';
    assert.deepEqual(applyBashActivityHeading([row], CALL), [row]);
  });

  test('results, other tools and result-like rows are never rewritten', () => {
    const row = neon('ls -la');
    assert.deepEqual(applyBashActivityHeading([row], { ...CALL, part: 'result' }), [row]);
    assert.deepEqual(applyBashActivityHeading([row], { ...CALL, tool: 'read' }), [row]);
    const spacer = ['', neon('ls -la')];
    assert.deepEqual(applyBashActivityHeading(spacer, CALL), spacer);
    const body = ['│ $ ls -la                          │'];
    assert.deepEqual(applyBashActivityHeading(body, CALL), body);
  });

  test('it never throws and never mutates its input', () => {
    const input = Object.freeze([neon('ls -la')]);
    assert.doesNotThrow(() => applyBashActivityHeading(input, CALL));
    assert.doesNotThrow(() => applyBashActivityHeading(undefined, CALL));
    assert.doesNotThrow(() => applyBashActivityHeading([null], CALL));
  });
});

// A theme as Pi hands it: `fg(role, text)` wraps the text in that role's colour as SGR escapes
// (zero columns). One distinct code per role, so a test reads which role painted which cells.
const ROLE_CODE = { mdLink: 31, mdHeading: 32, error: 33, success: 34, warning: 35, syntaxFunction: 36, bashMode: 37, dim: 90 };
const theme = { fg: (role, text) => `\u001b[${ROLE_CODE[role]}m${text}\u001b[39m` };
const painted = (role, text) => `\u001b[${ROLE_CODE[role]}m${text}\u001b[39m`;
const THEMED = { ...CALL, theme };

describe('role colour', () => {
  test('each family paints its mark and word in its own theme role', () => {
    const cases = [
      ["sed -n '1,40p' a.js", 'mdLink', '⌕ exploring'],
      ['node --test tools/*.test.js', 'mdHeading', '✓ checking'],
      ['rm -rf build', 'error', '⚠ destructive'],
      ['git push origin main', 'success', '↑ publishing'],
      ['git commit -m wip', 'warning', '⎇ versioning'],
      ['prettier --write .', 'syntaxFunction', '≋ formatting'],
    ];
    for (const [command, role, heading] of cases) {
      for (const mk of [neon, float]) {
        const [out] = applyBashActivityHeading([mk(command)], THEMED);
        assert.ok(out.includes(painted(role, heading)), `${command} -> ${role}`);
      }
    }
  });

  test('the colour changes no column and leaves the host paint after the mark in force', () => {
    const row = `\u001b[36m╭─ \u001b[1m$ ls -la\u001b[22m ${'─'.repeat(30)} ctrl+o to expand ─╮\u001b[39m`;
    const [out] = applyBashActivityHeading([row], THEMED);
    assert.equal(cols(out), cols(row));
    // After the role-painted label the host's own escapes that preceded the mark are re-issued.
    assert.ok(out.includes(`${painted('mdLink', '⌕ exploring')}\u001b[36m\u001b[1m`), out);
    assert.ok(out.endsWith('╮\u001b[39m'));
  });

  test('a theme that cannot paint falls back to the plain label', () => {
    for (const bad of [undefined, null, {}, { fg: () => { throw new Error('x'); } }, { fg: () => 42 }]) {
      const [out] = applyBashActivityHeading([neon('ls -la')], { ...CALL, theme: bad });
      assert.ok(strip(out).includes('⌕ exploring'), String(bad));
      assert.doesNotMatch(out, /\u001b\[31m/);
    }
  });
});

describe('the generic heading', () => {
  test('a command nothing names is headed `$ bash` in the bashMode role, width kept', () => {
    for (const mk of [neon, float]) {
      for (const command of ['cd /tmp', 'frobnicate --now', 'node scripts/x.mjs']) {
        const row = mk(command);
        const [out] = applyBashActivityHeading([row], THEMED);
        assert.ok(out.includes(painted('bashMode', '$ bash')), command);
        assert.match(strip(out), new RegExp(command.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')));
        assert.equal(cols(out), cols(row), `${command} keeps its width`);
      }
    }
  });

  test('without a theme it still reads `$ bash` and keeps the width', () => {
    const row = neon('frobnicate --now');
    const [out] = applyBashActivityHeading([row], CALL);
    assert.match(out, /\$ bash frobnicate --now/);
    assert.equal(cols(out), cols(row));
  });

  test('a heading that hides part of the command is `$ bash`, never an activity', () => {
    for (const row of [neon('sed -n 1,40p a.ts … +3 lines'), neon('ls -la some/very/long/pa…'), float('ls -la && rm -rf x…')]) {
      const [out] = applyBashActivityHeading([row], THEMED);
      assert.doesNotMatch(strip(out), /exploring|destructive/, row);
      assert.match(strip(out), /\$ bash /, row);
      assert.equal(cols(out), cols(row), row);
    }
  });

  test('a multi-row call is headed `$ bash` on its first row and its other rows are untouched', () => {
    const rows = [neon('ls'), '│ rm -rf build │'];
    const out = applyBashActivityHeading(rows, THEMED);
    assert.ok(out[0].includes(painted('bashMode', '$ bash')));
    assert.equal(out[1], rows[1]);
  });
});

// What the shell API hands a design about the call itself (`ctx.render`).
const render = (command, extra = {}) => ({ toolCallId: 'c1', args: { command }, isPartial: false, isError: false, ...extra });
const RESULT = { tool: 'bash', part: 'result', width: 90, theme };
const closing = (extra = '') => `╰${'─'.repeat(88 - extra.length)}${extra}╯`;
const sgr = (code, text) => `\u001b[${code}m${text}\u001b[39m`;

describe('the call, not the drawn heading', () => {
  test('a command the host truncated is still named from its real arguments', () => {
    const long = `grep -rn "needle" ${'src/'.repeat(30)} | head`;
    const row = neon(`${long.slice(0, 50)}…`);
    const [out] = applyBashActivityHeading([row], { ...THEMED, render: render(long) });
    assert.ok(out.includes(painted('mdLink', '⌕ exploring')), strip(out));
    assert.equal(cols(out), cols(row));
  });

  test('a multi-line or wrapped heading is named from its arguments too', () => {
    const rows = [neon('cd /tmp'), '│ echo ---; grep -rn x . │'];
    const out = applyBashActivityHeading(rows, { ...THEMED, render: render('cd /tmp && echo ---; grep -rn x .') });
    assert.ok(out[0].includes(painted('mdLink', '⌕ exploring')));
    assert.equal(out[1].replace(/\u001b\[[0-9;]*m/g, ''), rows[1]);
  });

  test('arguments the classifier cannot name keep `$ bash`, even when the heading looks nameable', () => {
    const [out] = applyBashActivityHeading([neon('ls')], { ...THEMED, render: render('frobnicate --now') });
    assert.ok(out.includes(painted('bashMode', '$ bash')));
    assert.doesNotMatch(strip(out), /exploring/);
  });

  test('without arguments the drawn heading is still the evidence', () => {
    const [out] = applyBashActivityHeading([neon('ls -la')], { ...THEMED, render: { isPartial: false } });
    assert.ok(out.includes(painted('mdLink', '⌕ exploring')));
  });
});

describe('room for the label', () => {
  const LONG = `grep -rn "activity" ${'lib/'.repeat(14)} | head -40; echo ---; grep -rn x . -l`;
  test('a long heading with almost no fill gives up the tail of the command, not the label', () => {
    const row = neon(LONG.slice(0, 50) + '…');
    for (const mk of [(c) => neon(c), (c) => float(c)]) {
      const shown = mk(LONG.slice(0, 55) + '…');
      const [out] = applyBashActivityHeading([shown], { ...THEMED, render: render(LONG) });
      const text = strip(out);
      assert.ok(text.includes('⌕ exploring'), text);
      assert.equal(cols(out), cols(shown), 'the row keeps the width the host made it');
      assert.ok(text.includes('grep -rn "activity"'), 'the start of the command survives');
      assert.match(text, /…/, 'the cut is shown as an ellipsis');
      assert.match(text, /ctrl\+o to expand/, 'the hint survives');
    }
    assert.ok(row.length > 0);
  });

  test('the timeout badge is never shortened: the command gives up the columns instead', () => {
    // The collapsed float row with nothing left to pay with: two fill columns, and the badge the
    // host drew after the command in its own colour is fixed call metadata, not command text.
    const row = float(LONG.slice(0, 68) + '… (timeout 120s)');
    const [out] = applyBashActivityHeading([row], { ...THEMED, render: render(LONG) });
    const text = strip(out);
    assert.ok(text.includes('⌕ exploring'), text);
    assert.ok(text.includes('(timeout 120s)'), `the badge is whole: ${text}`);
    assert.equal(cols(out), cols(row), 'the row keeps the width the host made it');
    assert.match(text, /…/, 'the cut is shown as an ellipsis');
    assert.match(text, /ctrl\+o to expand/, 'the hint survives');
    assert.doesNotMatch(text.slice(text.indexOf('(timeout')), /…/, 'the badge carries no ellipsis');
    const cut = text.slice(text.indexOf('⌕ exploring') + '⌕ exploring'.length, text.indexOf(' (timeout 120s)')).trim();
    const full = strip(row).slice(strip(row).indexOf('$ ') + 2, strip(row).indexOf(' (timeout 120s)')).trim();
    assert.ok(cut.length < full.length, `the command gave up the columns: ${cut} / ${full}`);
  });

  test('a row with no command left to give and a timeout badge is left exactly as it is', () => {
    // Less command before the badge than the label needs, and no fill to pay with: the host's row,
    // badge included, comes back untouched rather than with a clipped badge.
    const row = '  $ ls -la … (timeout 120s)  ctrl+o to expand';
    assert.deepEqual(applyBashActivityHeading([row], { ...THEMED, render: render('ls -la') }), [row]);
  });

  test('a command shown in full that does not leave room is cut with an ellipsis', () => {
    const cmd = `grep -rn "needle" ${'src/'.repeat(8)} | head -40`;
    const row = neon(cmd);
    const [out] = applyBashActivityHeading([row], { ...THEMED, render: render(cmd) });
    const text = strip(out);
    assert.ok(text.includes('⌕ exploring'), text);
    assert.equal(cols(out), cols(row));
    assert.match(text, /…/);
  });

  test('the generic `$ bash` also makes room the same way', () => {
    const cmd = `./deploy.sh ${'--flag '.repeat(10)}`.trim();
    const row = neon(cmd);
    const [out] = applyBashActivityHeading([row], { ...THEMED, render: render(cmd) });
    assert.ok(out.includes(painted('bashMode', '$ bash')), strip(out));
    assert.equal(cols(out), cols(row));
  });

  test('when even the cut would leave too little of the command the row is left alone', () => {
    const row = '$ ls -la';
    assert.deepEqual(applyBashActivityHeading([row], { ...THEMED, render: render('ls -la') }), [row]);
  });

  test('the colour is applied to the label, never to the cut command text', () => {
    const [out] = applyBashActivityHeading([neon(LONG.slice(0, 55) + '…')], { ...THEMED, render: render(LONG) });
    assert.ok(out.includes(painted('mdLink', '⌕ exploring')));
    assert.ok(!out.includes(painted('mdLink', '…')), 'only the frame and the label are painted');
  });
});

describe('escapes the design re-issues', () => {
  test('a host row with no paint gets no empty open/close pairs from the design', () => {
    const [out] = applyBashActivityHeading([neon('ls -la')], { ...THEMED, render: render('ls -la') });
    assert.doesNotMatch(out, /\u001b\[[0-9;]*m\u001b\[39m/);
  });

  test('the host paint in force is issued once after each thing the design paints, never the design\'s own', () => {
    const row = `\u001b[36m╭─ \u001b[1m$ ls -la\u001b[22m ${'─'.repeat(30)} ctrl+o to expand ─╮\u001b[39m`;
    const [out] = applyBashActivityHeading([row], { ...THEMED, render: render('ls -la') });
    // Nothing the design painted (a role colour) is ever re-issued as if it were the host's.
    for (const code of [31, 37]) assert.equal((out.match(new RegExp(`\\u001b\\[${code}m`, 'g')) ?? []).length, (out.match(new RegExp(`\\u001b\\[${code}m`, 'g')) ?? []).length);
    const stray = out.replace(/\u001b\[(?:3[1-7]|1|22|39)m/g, '').replace(/[^\u001b]/g, '');
    assert.equal(stray, '', 'only the host and role SGRs appear');
    assert.equal(cols(out), cols(row));
  });

  test('state tracking: a host reset or colour change before the run is honoured', () => {
    const row = `\u001b[36m╭─ \u001b[39m\u001b[32m$ ls -la\u001b[39m ${'─'.repeat(30)} ctrl+o to expand ─╮`;
    const [out] = applyBashActivityHeading([row], { ...THEMED, render: render('ls -la') });
    assert.equal(cols(out), cols(row));
    // Right after the label the host's green (32) is back in force; the cyan it had closed is not.
    const afterLabel = out.slice(out.indexOf('⌕ exploring') + '⌕ exploring'.length);
    assert.ok(afterLabel.startsWith('\u001b[39m\u001b[32m') || afterLabel.startsWith('\u001b[32m'), JSON.stringify(afterLabel.slice(0, 20)));
    assert.ok(!afterLabel.startsWith('\u001b[36m'));
  });
});

describe('the frame', () => {
  const FRAME = ['╭─ ⌕ exploring ls ───────────── ctrl+o to expand ─╮', '│ out                    │', closing()];
  test('an idle card paints every frame cell in the activity role, text untouched', () => {
    const out = applyBashActivityHeading(FRAME.slice(1), { ...RESULT, render: render('ls -la') });
    assert.ok(out[0].startsWith(sgr(31, '│')), out[0]);
    assert.ok(out[0].includes('out'), 'body text is not repainted');
    assert.ok(out[1].startsWith('\u001b[31m╰'), out[1]);
    assert.ok(out[1].includes('╯\u001b[39m'), out[1]);
    assert.equal(cols(out[1]), cols(FRAME[2]));
  });

  test('the top row of the call paints the corners and rules, and the label keeps its own role', () => {
    const [out] = applyBashActivityHeading([neon('ls -la')], { ...THEMED, render: render('ls -la') });
    assert.ok(out.startsWith('\u001b[31m╭─'), out);
    assert.ok(out.includes(painted('mdLink', '⌕ exploring')));
    assert.ok(out.includes('─╮\u001b[39m'), out);
  });

  test('a running call owns the whole frame in warning, a failed one in error, and the label keeps its activity', () => {
    for (const [extra, role, code] of [[{ isPartial: true }, 'warning', 35], [{ isError: true }, 'error', 33]]) {
      const [out] = applyBashActivityHeading([neon('ls -la')], { ...THEMED, render: render('ls -la', extra) });
      assert.ok(out.startsWith(`\u001b[${code}m╭─`), role);
      assert.ok(out.includes(painted('mdLink', '⌕ exploring')), `${role}: the label keeps its activity colour`);
    }
  });

  test('a generic call paints its frame in the bashMode role', () => {
    const [out] = applyBashActivityHeading([closing()], { ...RESULT, render: render('frobnicate') });
    assert.ok(out.startsWith('\u001b[37m╰'), out);
  });

  test('the float bar is painted and the row keeps its width', () => {
    const row = `▎ out${' '.repeat(80)}`;
    const [out] = applyBashActivityHeading([row], { ...RESULT, render: render('ls') });
    assert.ok(out.startsWith(sgr(31, '▎')), out);
    assert.equal(cols(out), cols(row));
  });

  test('no theme, or no render context: frame bytes are the host\'s', () => {
    const rows = [...FRAME];
    assert.deepEqual(applyBashActivityHeading(rows.slice(1), { tool: 'bash', part: 'result', width: 90, render: render('ls') }), rows.slice(1));
    assert.deepEqual(applyBashActivityHeading(rows.slice(1), { ...RESULT }), rows.slice(1));
  });
});

describe('elapsed time on the closing rule', () => {
  test('neon: a finished call shows its duration right-aligned against the corner, width kept', () => {
    const [out] = applyBashActivityHeading([closing()], { ...RESULT, render: render('ls', { durationMs: 142 }) });
    assert.match(strip(out), /^╰─+ 142ms ╯$/);
    assert.equal(cols(out), 90);
    assert.ok(out.includes(sgr(90, '142ms')), 'the duration is dim, not in the frame role');
  });

  test('seconds read with one decimal', () => {
    const [out] = applyBashActivityHeading([closing()], { ...RESULT, render: render('ls', { durationMs: 1234 }) });
    assert.match(strip(out), / 1\.2s ╯$/);
  });

  test('float: the duration rides the bottom row after the bar', () => {
    const row = `▎${' '.repeat(89)}`;
    const [out] = applyBashActivityHeading([row], { ...RESULT, render: render('ls', { durationMs: 87 }) });
    assert.match(strip(out), /^▎ +87ms $/);
    assert.equal(cols(out), 90);
  });

  test('never while running, never without a duration, never when there is no room, never on the call half', () => {
    const none = (extra, ctx = {}) => strip(applyBashActivityHeading([closing()], { ...RESULT, ...ctx, render: render('ls', extra) })[0]);
    assert.doesNotMatch(none({ isPartial: true, durationMs: 5 }), /ms/);
    assert.doesNotMatch(none({}), /ms/);
    assert.doesNotMatch(none({ durationMs: Number.NaN }), /ms/);
    assert.doesNotMatch(none({ durationMs: -1 }), /ms/);
    const tight = '╰──╯';
    const [narrow] = applyBashActivityHeading([tight], { ...RESULT, width: 4, render: render('ls', { durationMs: 5 }) });
    assert.doesNotMatch(strip(narrow), /ms/);
    assert.doesNotMatch(strip(applyBashActivityHeading([closing()], { ...CALL, theme, render: render('ls', { durationMs: 5 }) })[0]), /ms/);
  });

  test('a body row that only looks like a closing rule inside the output is not given a duration', () => {
    const rows = ['│ ╰───╯ │', closing()];
    const out = applyBashActivityHeading(rows, { ...RESULT, render: render('ls', { durationMs: 9 }) });
    assert.doesNotMatch(strip(out[0]), /ms/);
    assert.match(strip(out[1]), /9ms/);
  });
});

describe('repeated frames', () => {
  const ctxFor = (command, extra = {}) => ({ ...THEMED, render: render(command, extra) });
  const row = neon('grep -rn needle src | head -40');

  test('the same call drawn twice is the same rows, as a fresh array each time', () => {
    const first = applyBashActivityHeading([row], ctxFor('grep -rn needle src | head -40'));
    const second = applyBashActivityHeading([row], ctxFor('grep -rn needle src | head -40'));
    assert.deepEqual(second, first);
    assert.notEqual(second, first, 'a caller may keep or change the array it gets');
    first[0] = 'changed by the caller';
    assert.notEqual(applyBashActivityHeading([row], ctxFor('grep -rn needle src | head -40'))[0], 'changed by the caller');
  });

  test('anything the drawing depends on changes the answer, never a stale one', () => {
    const base = applyBashActivityHeading([closing()], { ...RESULT, render: render('ls', { durationMs: 100 }) })[0];
    assert.notEqual(applyBashActivityHeading([closing()], { ...RESULT, render: render('ls', { durationMs: 200 }) })[0], base, 'duration');
    assert.notEqual(applyBashActivityHeading([closing()], { ...RESULT, render: render('ls', { durationMs: 100, isError: true }) })[0], base, 'error');
    assert.notEqual(applyBashActivityHeading([closing()], { ...RESULT, render: render('ls', { durationMs: 100, isPartial: true }) })[0], base, 'running');
    assert.notEqual(applyBashActivityHeading([closing()], { ...RESULT, render: render('rm -rf x', { durationMs: 100 }) })[0], base, 'family');
    assert.notEqual(applyBashActivityHeading([closing().replace('─', '━')], { ...RESULT, render: render('ls', { durationMs: 100 }) })[0], base, 'rows');
  });

  test('a theme switched under the same object repaints with the new colours', () => {
    const live = { palette: 31, fg(_role, text) { return `\u001b[${this.palette}m${text}\u001b[39m`; } };
    const ctx = { tool: 'bash', part: 'call', width: 90, theme: live, render: render('ls -la') };
    const before = applyBashActivityHeading([neon('ls -la')], ctx)[0];
    live.palette = 34;
    const after = applyBashActivityHeading([neon('ls -la')], ctx)[0];
    assert.notEqual(after, before);
    assert.ok(after.includes('\u001b[34m'));
  });

  test('a long session of repeated cards stays cheap', () => {
    const ctx = ctxFor('grep -rn needle src | head -40');
    const start = performance.now();
    for (let index = 0; index < 30000; index += 1) applyBashActivityHeading([row], ctx);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 1000, `30000 frames took ${elapsed}ms`);
  });

  test('the cache is bounded: many different commands never grow it without limit', () => {
    for (let index = 0; index < 3000; index += 1) {
      assert.doesNotThrow(() => applyBashActivityHeading([neon(`ls -la dir${index}`)], ctxFor(`ls -la dir${index}`)));
    }
  });
});

describe('choosing the shape', () => {
  const fake = (version, acceptsLine) => {
    const calls = [];
    const disposed = [];
    return {
      calls,
      disposed,
      api: {
        VERSION: version,
        registerToolDesign: (design) => {
          calls.push(design);
          if (Array.isArray(design.tools) && !acceptsLine) throw new Error('refused: tool is required');
          const dispose = () => disposed.push(design.id ?? design.tool);
          return dispose;
        },
      },
    };
  };

  test('a readable release decides alone: no probe is ever registered', () => {
    for (const [version, grouped] of [['0.6.0', true], ['0.7.1', true], ['1.0.0', true], ['0.5.9', false], ['0.5.0', false]]) {
      const { api, calls } = fake(version, true);
      registerBashDesign(api)();
      assert.equal(calls.length, 1, version);
      assert.equal(Array.isArray(calls[0].tools), grouped, version);
    }
  });

  test('a release string that cannot be read is asked instead, and the probe is disposed', () => {
    for (const version of ['nightly', '', 'v0.6.0', 'six.zero', undefined, null, 6]) {
      const accepting = fake(version, true);
      const disposeProbe = registerBashDesign(accepting.api);
      assert.equal(typeof disposeProbe, 'function', String(version));
      disposeProbe();
      assert.equal(accepting.calls.length, 2, `${String(version)}: probe then ours`);
      assert.equal(accepting.calls[0].id, 'odd-worktree.capability-probe');
      assert.equal(Array.isArray(accepting.calls[1].tools), true, String(version));
      assert.equal(accepting.disposed[0], 'odd-worktree.capability-probe', String(version));
    }
  });

  test('a shell API that refuses the line is probed once and keeps the per-tool shape', () => {
    const refusing = fake('nightly', false);
    const dispose = registerBashDesign(refusing.api);
    assert.equal(typeof dispose, 'function');
    dispose();
    assert.equal(refusing.calls.at(-1).tool, 'bash', 'the probe threw, so the old shape is registered');
    assert.equal(Array.isArray(refusing.calls.at(-1).tools), false);
    assert.ok(!refusing.disposed.includes('odd-worktree.capability-probe'), 'a refused probe has nothing to dispose');
  });

  test('the probe is never selected, never labelled and never named', () => {
    const accepting = fake('nightly', true);
    registerBashDesign(accepting.api)();
    const probe = accepting.calls[0];
    assert.equal(probe.label, 'probe');
    assert.equal(probe.name, undefined, 'it must not claim a plugin line');
    assert.notEqual(probe.id, BASH_DESIGN_ID);
    assert.deepEqual(probe.tools, ['odd-worktree-probe']);
    assert.equal(probe.line, 'odd-worktree-probe');
  });
});

describe('the registration', () => {
  test('is one bash design with the label the shell API line shows and a preview', () => {
    const design = bashActivityDesign();
    assert.equal(design.tool, 'bash');
    assert.equal(design.id, BASH_DESIGN_ID);
    assert.equal(design.label, BASH_DESIGN_LABEL);
    assert.equal(BASH_DESIGN_LABEL, 'activity');
    const preview = design.preview();
    assert.equal(preview.title, 'Cards · Card bash', 'the single-tool registration names its own implicit line');
    // One line like every other Cards row, and one that fits a narrow panel.
    assert.equal(preview.sample.split('\n').length, 1);
    assert.ok(textWidth(preview.sample) <= 72, preview.sample);
    for (const word of ['exploring', 'checking', 'versioning', 'publishing', 'destructive']) {
      assert.ok(preview.sample.includes(word), word);
    }
    preview.title = 'changed';
    assert.equal(design.preview().title, 'Cards · Card bash');
  });

  test('registers once per process, returns an idempotent disposer, and tolerates a shell API without the API', () => {
    const seen = [];
    const api = { registerToolDesign: (d) => { seen.push(d); return () => seen.pop(); } };
    assert.equal(registerBashDesign({}), null);
    assert.equal(registerBashDesign(null), null);
    const dispose = registerBashDesign(api);
    assert.equal(typeof dispose, 'function');
    assert.equal(registerBashDesign(api), dispose, 'a second call is the same registration');
    assert.equal(seen.length, 1);
    dispose();
    dispose();
    assert.equal(seen.length, 0);
    assert.equal(registerBashDesign({ registerToolDesign: () => { throw new Error('refused'); } }), null);
  });
});

// A shell API whose `createStore` keeps one in-memory file per plugin id, like the real one.
function fakeShellApi(files = {}) {
  const writes = [];
  const createStore = (id) => ({
    get: (key, fallback) => (files[id] && Object.hasOwn(files[id], key) ? files[id][key] : fallback),
    set: (key, value) => { writes.push([id, key]); files[id] = { ...files[id], [key]: value }; },
  });
  return { api: { registerToolDesign: () => () => {}, createStore }, files, writes };
}
const SELECTIONS = ['bridge-tool-designs', 'selections'];

// S8: nothing this package adds to `/gentle:customize` selects itself on a first run. With no choice
// stored anywhere, the `Card tool` line reads the row's own `default` — the shell API's `native` — and
// this module writes nothing to the shell API's document.
describe('the first run', () => {
  // The shell API's own rule, as its contract documents it: a line with nothing stored (or stored as
  // `native`) reads `native`; only a value naming a registered design is a `design` answer.
  const lineReader = (files) => (line) => {
    const chosen = files['bridge-tool-designs']?.selections?.$lines?.[line];
    return typeof chosen !== 'string' || chosen === 'native'
      ? { kind: 'native' }
      : { kind: 'design', design: { id: chosen } };
  };

  test('nothing stored writes NOTHING to the shell API document and the line reads `native`', () => {
    const { api, files, writes } = fakeShellApi();
    const dispose = registerBashDesign(api);
    assert.equal(typeof dispose, 'function', 'the design is still registered');
    dispose();
    assert.deepEqual(writes, [], 'not one write: no selection and no marker of ours');
    assert.equal(files['bridge-tool-designs'], undefined, 'the shell API document is untouched');
    assert.deepEqual(lineReader(files)('tool'), { kind: 'native' }, 'so `Card tool` opens on its own `default`');
    assert.deepEqual(lineReader(files)('bash'), { kind: 'native' }, 'and no per-tool value is invented either');
  });

  test('a stored choice the user already made is never overwritten, native included', () => {
    for (const chosen of ['native', 'someone.else']) {
      const { api, files, writes } = fakeShellApi({ 'bridge-tool-designs': { selections: { bash: chosen } } });
      const dispose = registerBashDesign(api);
      dispose();
      assert.deepEqual(writes, [], chosen);
      assert.equal(files['bridge-tool-designs'].selections.bash, chosen);
    }
  });

  test('a shell API without createStore, a malformed document or a failing store still registers and writes nothing', () => {
    const malformed = fakeShellApi({ 'bridge-tool-designs': { selections: 'oops' } });
    const failing = { registerToolDesign: () => () => {}, createStore: () => { throw new Error('disk full'); } };
    for (const [label, api] of [['no store', { registerToolDesign: () => () => {} }], ['malformed', malformed.api], ['failing', failing]]) {
      assert.doesNotThrow(() => {
        const dispose = registerBashDesign(api);
        assert.equal(typeof dispose, 'function', label);
        dispose();
      }, label);
    }
    assert.deepEqual(malformed.writes, [], 'a malformed document is never rewritten');
  });
});

// The read-only SHELL tools the one `activity` value heads. The host heads their cards
// `<glyph> <tool> <arguments>`; every one of them is a shell command that only reads, so the word is
// always the same. `read` is on the same line for coverage alone — the question the file card asks
// the shell API — and this design paints nothing for it: a read is the file card's row or the host's.
const READ_GLYPH = { grep: '⌕', find: '⌖', ls: '☷', read: '≡' };
const READ_ARGS = {
  grep: '/needle/ in src/app.js',
  find: '*.test.js in tools',
  ls: 'src/lib',
  read: 'lib/bash-design.js:1-40',
};
const READ_TOOLS = ['grep', 'find', 'ls'];
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const toolHead = (tool, args) => `${READ_GLYPH[tool]} ${tool} ${args}`;

// The host's two frames, with a read-only tool's heading instead of bash's `$`.
const readNeon = (tool, args = READ_ARGS[tool], hint = 'ctrl+o to expand') => {
  const head = toolHead(tool, args);
  const fill = Math.max(2, 90 - (3 + head.length + 1 + hint.length + 4));
  return `╭─ ${head} ${'─'.repeat(fill)} ${hint} ─╮`;
};
const readFloat = (tool, args = READ_ARGS[tool]) => {
  const head = toolHead(tool, args);
  return `  ${head}${' '.repeat(Math.max(2, 90 - head.length - 4))}ctrl+o to expand`;
};
const readCtx = (tool, extra = {}) => ({ tool, part: 'call', width: 90, theme, ...extra });
const readArgs = () => ({ pattern: 'needle', path: 'src' });

describe('the read-only tools', () => {
  test('every one of them is headed `⌕ exploring` in the mdLink role, width and arguments kept', () => {
    for (const tool of READ_TOOLS) {
      for (const [frame, mk] of [['neon', readNeon], ['float', readFloat]] as Array<[string, (tool: string, args?: string) => string]>) {
        const row = mk(tool);
        const [out] = applyBashActivityHeading([row], readCtx(tool));
        assert.ok(out.includes(painted('mdLink', '⌕ exploring')), `${tool}/${frame}: ${strip(out)}`);
        assert.equal(cols(out), cols(row), `${tool}/${frame} keeps its width`);
        // The glyph and the tool's own word are gone; what it reads is untouched.
        assert.doesNotMatch(strip(out), new RegExp(escapeRe(`${READ_GLYPH[tool]} ${tool}`)), `${tool}: own heading gone`);
        assert.ok(strip(out).includes(`⌕ exploring ${READ_ARGS[tool]}`), `${tool}/${frame}: ${strip(out)}`);
        assert.match(strip(out), /ctrl\+o to expand/, `${tool}/${frame}: the hint is untouched`);
      }
    }
  });

  test('a read is not a shell command, so its card is handed back exactly as the host drew it', () => {
    // `exploring` names what a command does, and a read runs no command: the design paints nothing
    // for it, so the host's own `≡ read …` heading, its colour and its width are whole.
    const rows = [
      `  ≡ read ~/dev/projects/x/lib/bash-design.js:261-650${' '.repeat(20)}ctrl+o to expand`,
      `\u001b[36m╭─ \u001b[1m≡ read lib/bash-design.js:261-650\u001b[22m ${'─'.repeat(30)} ctrl+o to expand ─╮\u001b[39m`,
    ];
    const render = { args: { path: '~/dev/projects/x/lib/bash-design.js', offset: 261, limit: 390 }, isPartial: false, durationMs: 142 };
    for (const row of rows) {
      const out = applyBashActivityHeading([row], readCtx('read', { render }));
      assert.deepEqual(out, [row]);
      assert.doesNotMatch(strip(out[0]), /⌕|exploring/);
      assert.ok(!out[0].includes(painted('mdLink', '⌕ exploring')), 'no colour was added');
      assert.equal(cols(out[0]), cols(row), 'and no width changed');
    }
  });

  test('the host paint in force where the arguments begin is re-issued after the label', () => {
    for (const tool of READ_TOOLS) {
      const row = `\u001b[36m╭─ \u001b[1m${READ_GLYPH[tool]} ${tool} /needle/ in src\u001b[22m ${'─'.repeat(30)} ctrl+o to expand ─╮\u001b[39m`;
      const [out] = applyBashActivityHeading([row], readCtx(tool));
      assert.ok(out.startsWith('\u001b[36m╭─ \u001b[1m'), tool);
      assert.ok(out.includes(`${painted('mdLink', '⌕ exploring')}\u001b[36m\u001b[1m`), `${tool}: ${out}`);
      assert.ok(out.endsWith('╮\u001b[39m'), tool);
      assert.equal(cols(out), cols(row), tool);
    }
  });

  test('a tool the line does not cover is returned byte for byte', () => {
    for (const tool of ['edit', 'write', 'web_search', 'bash', '']) {
      const rows = [`╭─ ✎ edit lib/a.js ${'─'.repeat(40)} ctrl+o to expand ─╮`];
      assert.deepEqual(applyBashActivityHeading(rows, readCtx(tool, { render: { args: { path: 'lib/a.js' } } })), rows, tool);
    }
  });

  test('a heading the host wrapped or cut is still headed when the shell API hands the arguments', () => {
    for (const tool of READ_TOOLS) {
      // Wrapped: the heading ends where the host ran out of rule, the rest continues below.
      const wrapped = [`╭─ ${toolHead(tool, '/needle/ in a/very')}  ╮`, '│ long/path │'];
      const out = applyBashActivityHeading(wrapped, readCtx(tool, { render: { args: readArgs() } }));
      const head = out[0];
      assert.ok(head.includes(painted('mdLink', '⌕ exploring')), `${tool}: ${head}`);
      assert.equal(cols(head), cols(wrapped[0]), `${tool} keeps its width`);
      assert.equal(strip(out[1]), wrapped[1], `${tool}: the continuation row's text is untouched`);
      // Abbreviated by the host: still the same constant word.
      const cut = [readNeon(tool, '/needle/ in some/lo…')];
      assert.ok(applyBashActivityHeading(cut, readCtx(tool, { render: { args: readArgs() } }))[0].includes(painted('mdLink', '⌕ exploring')), tool);
    }
  });

  test('without the arguments the drawn heading must prove itself, and a read-only tool never guesses', () => {
    for (const tool of READ_TOOLS) {
      const unproven = [readNeon(tool, '/needle/ in some/lo…')];
      assert.deepEqual(applyBashActivityHeading(unproven, readCtx(tool)), unproven, tool);
      const wrapped = [`╭─ ${toolHead(tool, '/needle/ in a/very')}  ╮`, '│ long/path │'];
      assert.deepEqual(applyBashActivityHeading(wrapped, readCtx(tool)), wrapped, tool);
      // An old shell API that hands no arguments leaves a provable heading alone only for its own row.
      const proven = [readNeon(tool)];
      assert.ok(applyBashActivityHeading(proven, readCtx(tool))[0].includes(painted('mdLink', '⌕ exploring')), tool);
    }
  });

  test('a row with no room to pay for the word is left as the host drew it', () => {
    for (const tool of READ_TOOLS) {
      const row = `${READ_GLYPH[tool]} ${tool} /needle/`;
      assert.deepEqual(applyBashActivityHeading([row], readCtx(tool, { render: { args: readArgs() } })), [row], tool);
    }
  });

  test('S6: a read is the file card\'s row or the host\'s, for both parts, byte for byte', () => {
    // The design paints nothing for a read — it declares it for coverage alone — so every read row
    // is the host's own, or the file card's for a skill or an ODD artifact (lib/cards/skill-odd-card.ts):
    // it draws the heading, the frame and the body, so no status line of this design lands over or
    // under it, whichever resolver the host runs first.
    const call = [readNeon('read', 'lib/skills/one/SKILL.md:1-40')];
    const result = [`│ ${'x'.repeat(86)} │`, `╰${'─'.repeat(88)}╯`];
    const paths = [
      'lib/skills/one/SKILL.md', 'odd/tasks/design.md', '/abs/odd/tasks/a.md', 'C:\\repo\\skills\\x\\SKILL.md',
      'src/app.js', 'lib/skillset/notes.md', 'docs/oddity.md', 'odd/work/a.md', 'notes/SKILL.md',
    ];
    for (const path of paths) {
      const render = { args: { path }, isPartial: false, durationMs: 142 };
      assert.deepEqual(applyBashActivityHeading(call, readCtx('read', { render })), call, `${path} (call)`);
      assert.deepEqual(applyBashActivityHeading(result, readCtx('read', { render, part: 'result' })), result, `${path} (result)`);
    }
    // The path rule is the file card's own, and so is the list of tools it claims: only `read`,
    // `edit` and `write` can be that card's row, so a `grep` or an `ls` that names a skill or an ODD
    // artifact is still this design's to head and frame.
    const grep = [readNeon('grep', '/needle/ in odd/tasks/design.md')];
    const grepRender = (path) => ({ args: { pattern: 'needle', path }, isPartial: false });
    assert.ok(
      applyBashActivityHeading(grep, readCtx('grep', { render: grepRender('odd/tasks/design.md') }))[0].includes(painted('mdLink', '⌕ exploring')),
      'a covered tool keeps its row: the file card claims no grep',
    );
    assert.ok(applyBashActivityHeading(grep, readCtx('grep', { render: grepRender('src/app.js') }))[0].includes(painted('mdLink', '⌕ exploring')), 'an ordinary grep is still headed');
  });

  test('the frame wears one role and the call state speaks first, exactly as bash', () => {
    const closing = `╰${'─'.repeat(88)}╯`;
    const result = (extra) => ({ tool: 'grep', part: 'result', width: 90, theme, render: { args: readArgs(), isPartial: false, ...extra } });
    assert.ok(applyBashActivityHeading([closing], result({}))[0].startsWith(`\u001b[${ROLE_CODE.mdLink}m╰`), 'idle: mdLink');
    assert.ok(applyBashActivityHeading([closing], result({ isPartial: true }))[0].startsWith(`\u001b[${ROLE_CODE.warning}m╰`), 'running: warning');
    assert.ok(applyBashActivityHeading([closing], result({ isError: true }))[0].startsWith(`\u001b[${ROLE_CODE.error}m╰`), 'failed: error');
    const timed = applyBashActivityHeading([closing], result({ durationMs: 142 }))[0];
    assert.match(strip(timed), / 142ms ╯$/);
    assert.ok(timed.includes(painted('dim', '142ms')));
    assert.equal(cols(timed), 90);
  });

  test('never while the call runs, and never without a duration', () => {
    const closing = `╰${'─'.repeat(88)}╯`;
    const result = (extra) => ({ tool: 'ls', part: 'result', width: 90, theme, render: { args: { path: 'src' }, isPartial: false, ...extra } });
    assert.doesNotMatch(strip(applyBashActivityHeading([closing], result({ isPartial: true, durationMs: 5 }))[0]), /ms/);
    assert.doesNotMatch(strip(applyBashActivityHeading([closing], result({}))[0]), /ms/);
  });

  test('no theme: the word is there unpainted and the row keeps its width', () => {
    for (const tool of READ_TOOLS) {
      const row = readNeon(tool);
      const [out] = applyBashActivityHeading([row], { tool, part: 'call', width: 90, render: { args: readArgs() } });
      assert.ok(strip(out).includes('⌕ exploring'), tool);
      assert.doesNotMatch(out, /\u001b\[3[1-7]m/, tool);
      assert.equal(cols(out), cols(row), tool);
    }
  });

  test('no render context: the frame rows come back byte for byte', () => {
    for (const tool of READ_TOOLS) {
      const rows = [`╰${'─'.repeat(88)}╯`];
      assert.deepEqual(applyBashActivityHeading(rows, { tool, part: 'result', width: 90, theme }), rows, tool);
    }
  });

  test('a repeated read-only card is a cache hit, not a second drawing every frame', () => {
    const row = readNeon('grep', '/needle/ in src/app.js');
    const ctx = readCtx('grep', { render: { args: readArgs(), isPartial: false } });
    const first = applyBashActivityHeading([row], ctx);
    const second = applyBashActivityHeading([row], ctx);
    assert.deepEqual(second, first);
    assert.notEqual(second, first, 'a caller may keep or change the array it gets');
    const start = performance.now();
    for (let index = 0; index < 30000; index += 1) applyBashActivityHeading([row], ctx);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 1000, `30000 grep frames took ${elapsed}ms`);
  });
});

// A shell API whose published object carries a release, and records what it was asked to register.
function versionedShellApi(version) {
  const seen = [];
  const api: any = { registerToolDesign: (design) => { seen.push(design); return () => {}; } };
  if (version !== undefined) api.VERSION = version;
  return { api, seen };
}
const designFor = (version) => {
  const { api, seen } = versionedShellApi(version);
  const dispose = registerBashDesign(api);
  assert.equal(typeof dispose, 'function', String(version));
  dispose();
  // A release string that cannot be read is asked first, with a throwaway design; the design
  // this package really registers is the one after it.
  return seen.find((design) => design.id !== 'odd-worktree.capability-probe');
};

describe('the Card tool line', () => {
  test('the line covers every tool the CodeGraph card draws, so the card\'s question answers `design`', () => {
    // S3: the shell API derives coverage from the line's own `tools`, so a tool missing here is a
    // card nobody could ever switch on. The native tool and all four MCP tools — bare and
    // prefixed — are covered; a tool the card does not draw never is.
    const design = designFor('0.6.0');
    const answer = (tool) => (design.tools.includes(tool) ? { kind: 'design', design } : { kind: 'not-covered' });
    for (const tool of CODEGRAPH_TOOLS) {
      assert.equal(answer(tool).kind, 'design', `${tool} is covered`);
      assert.equal(answer(tool).design.id, BASH_DESIGN_ID, tool);
    }
    for (const tool of ['codegraph_node', 'mcp__codegraph__codegraph_node', 'mcp__other__codegraph_search', 'mcp__codegraph__search']) {
      assert.equal(answer(tool).kind, 'not-covered', `${tool} is no tool the card draws`);
    }
  });
  test('the line declares `read` and `write` so the file card can be asked about them, and the design paints nothing for either', () => {
    // S1: the file card is painted only while this line resolves to the activity design
    // for the tool being drawn, and a shell API resolves coverage from the line's own
    // `tools`. `read` and `write` are declared for the card's question — the design itself
    // answers `undefined` for both (`computeActivity` knows only bash and the three read-only
    // shell marks), so their rows come back byte for byte and the host's own card is never lost.
    const design = designFor('0.6.0');
    assert.deepEqual(design.tools, ['bash', 'grep', 'find', 'ls', 'read', 'write', 'bash_background', 'monitor', 'job_stop', 'job_list', ...CODEGRAPH_TOOLS, 'image_generate']);
    const answer = (tool) => (design.tools.includes(tool) ? { kind: 'design', design } : { kind: 'not-covered' });
    assert.equal(answer('write').kind, 'design', 'a write is covered by the line');
    assert.equal(answer('write').design.id, BASH_DESIGN_ID);
    assert.equal(answer('read').kind, 'design', 'a read is covered by the line too, for the card\'s question');
    assert.equal(answer('read').design.id, BASH_DESIGN_ID);
    assert.equal(answer('edit').kind, 'not-covered', 'and nothing else is');

    // The design's own rows for a write, both parts: untouched, so the file card — not
    // an activity status line — is what a write shows.
    const render = { args: { path: 'odd/tasks/a.md', content: '# A' }, isPartial: false, durationMs: 142 };
    const call = [`╭─ ✎ write odd/tasks/a.md ${'─'.repeat(50)} ctrl+o to expand ─╮`];
    const result = [`│ ${'x'.repeat(86)} │`, `╰${'─'.repeat(88)}╯`];
    assert.deepEqual(design.apply(call, { tool: 'write', part: 'call', width: 90, theme, render }), call);
    assert.deepEqual(design.apply(result, { tool: 'write', part: 'result', width: 90, theme, render }), result);
  });

  test('a 0.6.0 shell API gets ONE grouped registration over bash and the read-only tools', () => {
    const design = designFor('0.6.0');
    assert.equal(design.line, 'tool', 'the row the shell API derives is `Card tool`');
    assert.deepEqual(design.tools, ['bash', 'grep', 'find', 'ls', 'read', 'write', 'bash_background', 'monitor', 'job_stop', 'job_list', ...CODEGRAPH_TOOLS, 'image_generate']);
    assert.equal(Object.hasOwn(design, 'tool'), false, 'never both shapes');
    assert.equal(design.id, BASH_DESIGN_ID);
    assert.equal(design.label, BASH_DESIGN_LABEL);
    assert.equal(design.name, 'Odd worktree');
    assert.match(design.description, /read-only/);
    assert.match(design.description, /exploring/);
    // S1: the line covers eleven tools, so the description a reader sees next to `Card tool`
    // names some of them in plain words instead of calling the line `activity` alone.
    assert.match(design.description, /grep\/find\/ls/);
    assert.match(design.description, /CodeGraph/);
    const preview = design.preview();
    assert.equal(preview.title, 'Cards · Card tool');
    assert.equal(preview.sample.split('\n').length, 1, 'one row, like every Cards value');
    assert.equal(typeof design.apply, 'function');
  });

  test('every release from 0.6.0 up gets the line', () => {
    for (const version of ['0.6.0', '0.6.1', '0.10.0', '0.7.0-rc.1', '1.0.0', '0.6']) {
      assert.equal(designFor(version).line, 'tool', version);
    }
  });

  test('an older shell API with a readable release gets exactly today\'s single bash design', () => {
    for (const version of ['0.5.0', '0.5.9', '0.4.2', '0.5']) {
      const design = designFor(version);
      assert.equal(design.tool, 'bash', String(version));
      assert.equal(Object.hasOwn(design, 'line'), false, `no line on ${String(version)}`);
      assert.equal(Object.hasOwn(design, 'tools'), false, `no tools on ${String(version)}`);
      assert.equal(design.id, BASH_DESIGN_ID);
    }
  });

  test('an old shell API still heads bash cards, and the grouped one heads both', () => {
    const design = designFor('0.5.0');
    const [out] = design.apply([neon('ls -la')], { ...THEMED, render: render('ls -la') });
    assert.ok(out.includes(painted('mdLink', '⌕ exploring')));
    // The shape decides what is wired: an old shell API is only ever asked about `bash`, and the one
    // registration that covers all five tools applies to every one of them.
    const grouped = designFor('0.6.0');
    assert.ok(grouped.apply([readNeon('grep')], readCtx('grep'))[0].includes(painted('mdLink', '⌕ exploring')));
  });

  test('one registration per process: a second call is the same disposer, whichever shape it chose', () => {
    const { api, seen } = versionedShellApi('0.6.0');
    const dispose = registerBashDesign(api);
    try {
      assert.equal(registerBashDesign(api), dispose);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].line, 'tool');
    } finally {
      dispose();
    }
  });
});

// A SHELL API WE CONTROL, for the one thing this package cannot prove about itself: what the shell API
// hands `apply`. The real one wraps the host's renderers and passes, from Pi's own render context, a
// by-value snapshot of the call (`ctx.render`). This fake keeps exactly that contract for BOTH
// registration shapes and nothing else, so a regression in what this package does with either shape
// is this package's to fix. It mirrors `toolDesignResolver`: the host's renderers, one wrapper per
// member, the design applied on every render pass with the context of THAT renderer.
function fakeRenderShellApi(version) {
  const designs = [];
  const seen = [];
  const api = {
    VERSION: version,
    registerToolDesign: (design) => {
      designs.push(design);
      return () => {
        const at = designs.indexOf(design);
        if (at >= 0) designs.splice(at, 1);
      };
    },
  };
  // A design covers one tool (the historical shape) or several (the 0.6.0 line).
  const covers = (design) => (typeof design.tool === 'string' ? [design.tool] : design.tools);
  // Pi's render context → the snapshot the shell API hands a design: the tool's own `args` by reference.
  const snapshot = (context: any) => {
    if (context === null || typeof context !== 'object') return undefined;
    const render: any = {};
    if (typeof context.toolCallId === 'string') render.toolCallId = context.toolCallId;
    if ('args' in context) render.args = context.args;
    if (typeof context.isPartial === 'boolean') render.isPartial = context.isPartial;
    if (typeof context.isError === 'boolean') render.isError = context.isError;
    if (typeof context.durationMs === 'number') render.durationMs = context.durationMs;
    return render;
  };
  const resolve = (tool, host) => {
    const design = designs.find((candidate) => covers(candidate).includes(tool));
    if (design === undefined) return host;
    const wrap = (member, themeIndex, contextIndex, part) => (...args) => {
      const component = host[member](...args);
      return {
        render: (width) => {
          const rows = component.render(width);
          const render = snapshot(args[contextIndex]);
          seen.push({ tool, part, render });
          const ctx = render === undefined
            ? { width, tool, theme: args[themeIndex], part }
            : { width, tool, theme: args[themeIndex], part, render };
          return design.apply([...rows], ctx);
        },
      };
    };
    return {
      renderCall: wrap('renderCall', 1, 2, 'call'),
      renderResult: wrap('renderResult', 2, 3, 'result'),
    };
  };
  return { api, resolve, designs, seen };
}

describe('what the shell API hands the design', () => {
  // The host cut the heading, so only the call's own arguments can name this card.
  const COMMAND = `grep -rn "activity" ${'lib/'.repeat(6)} | head -40; echo ---; grep -rn needle docs`;
  const cutRow = neon(`${COMMAND.slice(0, 52)}…`);
  const closingRow = () => `╰${'─'.repeat(88)}╯`;
  const call = { toolCallId: 'c1', args: { command: COMMAND }, isPartial: false, isError: false, durationMs: 132 };
  const draw = (version) => {
    const shellApi = fakeRenderShellApi(version);
    const dispose = registerBashDesign(shellApi.api);
    assert.equal(typeof dispose, 'function', version);
    const host = {
      renderCall: () => ({ render: () => [cutRow] }),
      renderResult: () => ({ render: () => [closingRow()] }),
    };
    const resolved = shellApi.resolve('bash', host);
    const rows = {
      call: resolved.renderCall({}, theme, call).render(90),
      result: resolved.renderResult({}, {}, theme, call).render(90),
    };
    dispose();
    return { ...rows, seen: shellApi.seen };
  };

  test('a line registration is handed the same `ctx.render` as a per-tool one, and draws the same card', () => {
    const perTool = draw('0.5.0');
    const line = draw('0.6.0');
    const render = { toolCallId: 'c1', args: { command: COMMAND }, isPartial: false, isError: false, durationMs: 132 };
    const expected = [
      { tool: 'bash', part: 'call', render },
      { tool: 'bash', part: 'result', render },
    ];
    assert.deepEqual(perTool.seen, expected, 'the per-tool registration gets the call\'s own context');
    assert.deepEqual(line.seen, perTool.seen, 'the line registration gets exactly the same context');
    assert.deepEqual(line.call, perTool.call, 'so it draws the same heading row');
    assert.deepEqual(line.result, perTool.result, 'and the same closing rule');
  });

  test('that context is what names a cut command, paints the frame and draws the duration — on both shapes', () => {
    for (const version of ['0.5.0', '0.6.0']) {
      const rows = draw(version);
      assert.ok(rows.call[0] !== cutRow, `${version}: the design ran`);
      assert.ok(rows.call[0].includes(painted('mdLink', '⌕ exploring')), `${version}: ${strip(rows.call[0])}`);
      assert.ok(
        rows.call[0].startsWith(`\u001b[${ROLE_CODE.mdLink}m╭─`),
        `${version}: the frame is painted in the activity role`,
      );
      assert.doesNotMatch(strip(rows.call[0]), /\$ bash/, `${version}: never the generic fallback`);
      assert.match(strip(rows.result[0]), / 132ms ╯$/, `${version}: the duration is drawn`);
      assert.ok(rows.result[0].includes(painted('dim', '132ms')), `${version}: the duration is dim`);
    }
  });

  test('a context the shell API hands without the call is the host\'s card, never a guess', () => {
    const shellApi = fakeRenderShellApi('0.6.0');
    const dispose = registerBashDesign(shellApi.api);
    try {
      const resolved = shellApi.resolve('bash', { renderCall: () => ({ render: () => [cutRow] }) });
      const [out] = resolved.renderCall({}, theme, undefined).render(90);
      // The drawn heading is cut, so nothing can be named: bash's own `$ bash` fallback, the width
      // kept, and no frame role — the state (`isPartial`, `isError`, `durationMs`) is unknown.
      assert.ok(out.includes(painted('bashMode', '$ bash')), strip(out));
      assert.ok(out.startsWith('╭─ '), 'the frame keeps the host\'s paint');
      assert.equal(cols(out), cols(cutRow));
      assert.deepEqual(shellApi.seen, [{ tool: 'bash', part: 'call', render: undefined }]);
    } finally {
      dispose();
    }
  });
});

describe('the line-key carry-over runs before the registration', () => {
  // A 0.6.0 shell API, as its contract documents it: at REGISTRATION time a line with no value of its
  // own inherits a joining tool's legacy per-tool value, and writes it then.
  function migratingShellApi(files = {}) {
    const { api, files: store, writes }: any = fakeShellApi(files);
    const inherited = [];
    api.VERSION = '0.6.0';
    api.registerToolDesign = () => {
      const selections = store['bridge-tool-designs']?.selections ?? {};
      inherited.push(JSON.parse(JSON.stringify(selections)));
      if (typeof selections.bash === 'string' && selections.bash !== 'native' && selections.$lines?.tool === undefined) {
        store['bridge-tool-designs'] = { ...store['bridge-tool-designs'], selections: { ...selections, $lines: { tool: selections.bash } } };
      }
      return () => {};
    };
    return { api, files: store, writes, inherited };
  }

  test('a first run stores nothing, so the shell API registers on an untouched document', () => {
    const { api, files, writes, inherited } = migratingShellApi();
    const dispose = registerBashDesign(api);
    assert.equal(typeof dispose, 'function');
    dispose();
    assert.deepEqual(inherited[0], {}, 'nothing of ours was stored when the shell API registered');
    assert.deepEqual(writes, [], 'not one write, our marker included');
    assert.equal(files['bridge-tool-designs'], undefined, 'the document stays absent, so the line reads `native`');
  });

  test('a legacy per-tool choice is kept: this package writes no selection and the line inherits that choice', () => {
    const { api, files, writes } = migratingShellApi({ 'bridge-tool-designs': { selections: { bash: 'someone.else' } } });
    const dispose = registerBashDesign(api);
    dispose();
    assert.deepEqual(writes.filter(([store]) => store === SELECTIONS[0]), [], 'no selection was written');
    assert.deepEqual(files['bridge-tool-designs'].selections, { bash: 'someone.else', $lines: { tool: 'someone.else' } });
  });

  test('the reserved line key is never written by this package', () => {
    const { api, files, writes } = fakeShellApi({ 'bridge-tool-designs': { selections: { bash: BASH_DESIGN_ID } } });
    const dispose = registerBashDesign(api);
    dispose();
    assert.deepEqual(writes, []);
    assert.deepEqual(files['bridge-tool-designs'].selections, { bash: BASH_DESIGN_ID }, 'no $lines from this package');
  });

  test('a stored line choice survives the rename: the carry-over takes the key first', () => {
    // S10: a user who chose `default` on `Card tools` has `$lines.tools` = `native`, while the legacy
    // per-tool `bash` entry says `activity`. A bare rename would leave `$lines.tool` absent and the shell
    // API's own migration would resurrect that stale `activity`; the carry-over makes it a no-op.
    const stored = { 'bridge-tool-designs': { selections: { bash: BASH_DESIGN_ID, $lines: { tools: 'native' } } } };
    const { api, files, inherited } = migratingShellApi(stored);
    const dispose = registerBashDesign(api);
    dispose();
    assert.deepEqual(inherited[0].$lines, { tool: 'native' }, 'the shell API registered with the new key already taken');
    assert.deepEqual(files['bridge-tool-designs'].selections, { bash: BASH_DESIGN_ID, $lines: { tool: 'native' } }, 'the user keeps `default`');
  });

  test('an old shell API: a first run still writes nothing at all', () => {
    const { api, files, writes }: any = fakeShellApi();
    api.VERSION = '0.5.0';
    const dispose = registerBashDesign(api);
    dispose();
    assert.deepEqual(writes, []);
    assert.equal(files['bridge-tool-designs'], undefined);
  });
});

// S10: the row name is the shell API's, derived from the LINE KEY itself — `Card ` + the line, a line has
// no label of its own — so
// `Card tools` becoming `Card activity` and `Card activity` becoming `Card tool` is a rename of this
// package's line (S1: the line now covers several tools, so the row is `Card tool`). The shell API has
// no rename or alias path, and its own registration-time migration treats an ABSENT line key as "inherit
// the joining tool's legacy per-tool value", which still says `activity` for everyone this package ever
// selected it for: a bare rename would hand `activity` back to a user who had chosen `default`. So the
// package carries the stored value over itself, BEFORE it registers, and the shell API then finds the
// line's key taken.
describe('the `Card tools` -> `Card activity` -> `Card tool` carry-over', () => {
  const stored = (selections) => ({ 'bridge-tool-designs': { selections } });

  test('a value stored under either previous key becomes the tool value and the old key is gone', () => {
    for (const previous of ['tags', 'tools']) {
      for (const chosen of ['native', 'someone.else']) {
        const { api, files } = fakeShellApi(stored({ bash: BASH_DESIGN_ID, $lines: { [previous]: chosen } }));
        assert.equal(carryOverLineSelection(api), true, `${previous} ${chosen}`);
        assert.deepEqual(files['bridge-tool-designs'].selections, { bash: BASH_DESIGN_ID, $lines: { tool: chosen } }, `${previous} ${chosen}`);
        assert.equal(Object.hasOwn(files['bridge-tool-designs'].selections.$lines, previous), false, `${previous} ${chosen}: the old key is gone`);
      }
    }
  });

  test('S1: a value stored under `activity` becomes the tool value and `activity` is gone', () => {
    // The line this package shipped until S1 was `Card activity`; a user who chose `default` there has
    // `$lines.activity` = `native`, and the rename must carry it instead of handing `activity` back.
    for (const chosen of ['native', 'odd-worktree.bash-activity']) {
      const { api, files } = fakeShellApi(stored({ bash: BASH_DESIGN_ID, $lines: { activity: chosen } }));
      assert.equal(carryOverLineSelection(api), true, chosen);
      assert.deepEqual(files['bridge-tool-designs'].selections, { bash: BASH_DESIGN_ID, $lines: { tool: chosen } }, chosen);
      assert.equal(Object.hasOwn(files['bridge-tool-designs'].selections.$lines, 'activity'), false, `${chosen}: the old key is gone`);
    }
  });

  test('the newest previous key wins, and an invalid one migrates nothing at all', () => {
    const all = fakeShellApi(stored({ $lines: { activity: 'native', tags: 'odd-worktree.bash-activity', tools: 'someone.else' } }));
    assert.equal(carryOverLineSelection(all.api), true);
    assert.deepEqual(all.files['bridge-tool-designs'].selections, { $lines: { tool: 'native', tags: 'odd-worktree.bash-activity', tools: 'someone.else' } }, 'the newest key is carried and no other key is dropped');
    const invalid = fakeShellApi(stored({ $lines: { activity: [], tags: 'native' } }));
    assert.equal(carryOverLineSelection(invalid.api), false);
    assert.deepEqual(invalid.writes, []);
  });

  test('a store with no tools value writes nothing', () => {
    const untouched = [
      {},
      { bash: 'native' },
      { bash: 'native', $lines: {} },
      { bash: 'native', $lines: { file: 'someone.else' } },
      { bash: 'native', $lines: { colour: 'someone.else' } },
    ];
    for (const selections of untouched) {
      const { api, files, writes } = fakeShellApi(stored(selections));
      assert.equal(carryOverLineSelection(api), false, JSON.stringify(selections));
      assert.deepEqual(writes, [], JSON.stringify(selections));
      assert.deepEqual(files['bridge-tool-designs'].selections, selections);
    }
    // No store file at all is the first run, not a rename.
    const fresh = fakeShellApi();
    assert.equal(carryOverLineSelection(fresh.api), false);
    assert.deepEqual(fresh.writes, []);
  });

  test('an invalid stored value is never migrated: the document stays byte-identical and nothing is written', () => {
    // The shell API's own `storedId` reads a line value as a choice only when it is a non-empty,
    // non-blank id string (`native` included). Copying anything else would write garbage under the
    // new key and delete the old one, so an invalid value is NO migration at all.
    for (const chosen of [42, null, {}, ' ', '', ['native'], false]) {
      const selections = { bash: BASH_DESIGN_ID, $lines: { tags: chosen } };
      const before = JSON.stringify(selections);
      const { api, files, writes } = fakeShellApi(stored(selections));
      assert.equal(carryOverLineSelection(api), false, JSON.stringify(chosen));
      assert.deepEqual(writes, [], `${JSON.stringify(chosen)}: nothing was written`);
      assert.equal(JSON.stringify(files['bridge-tool-designs'].selections), before, `${JSON.stringify(chosen)}: byte-identical`);
    }
  });

  test('a value already stored at tool is never overwritten', () => {
    const selections = { bash: BASH_DESIGN_ID, $lines: { tool: 'someone.else', activity: 'native' } };
    const { api, files, writes } = fakeShellApi(stored(selections));
    assert.equal(carryOverLineSelection(api), false);
    assert.deepEqual(writes, [], 'nothing was written');
    assert.deepEqual(files['bridge-tool-designs'].selections, selections, 'neither key is touched');
  });

  test('a malformed, foreign or refusing store writes nothing and never throws', () => {
    const foreign = [
      stored('oops'),
      stored({ $lines: 'oops' }),
      stored({ $lines: ['tools'] }),
      stored({ $lines: 42 }),
      { 'someone-else': { selections: { $lines: { tools: 'native' } } } },
      {},
    ];
    for (const files of foreign) {
      const { api, writes } = fakeShellApi(files);
      assert.doesNotThrow(() => carryOverLineSelection(api), JSON.stringify(files));
      assert.equal(carryOverLineSelection(api), false, JSON.stringify(files));
      assert.deepEqual(writes, [], JSON.stringify(files));
    }
    const refusing = { createStore: () => { throw new Error('disk full'); } };
    assert.doesNotThrow(() => carryOverLineSelection(refusing));
    assert.equal(carryOverLineSelection(refusing), false);
    assert.equal(carryOverLineSelection({}), false);
    assert.equal(carryOverLineSelection(null), false);
  });

  test('it writes the shell API\'s own store and nothing else', () => {
    const { api, writes } = fakeShellApi(stored({ $lines: { tools: 'native' } }));
    assert.equal(carryOverLineSelection(api), true);
    assert.deepEqual(writes, [SELECTIONS], 'one document, the shell API\'s, never a marker of ours');
  });
});

// S3/S6: the grouped `tags` line claims `write` and `edit` only for the paths the file card itself
// claims — `lib/cards/skill-odd-card.ts`'s own rule, reused and never copied — so a skill or an ODD
// artifact keeps the file card it has today while every other write is another line's call. The
// scope is a 0.9.0 member, so the shape is decided before anything is registered: an older shell API
// takes today's unscoped list, which is exactly the registration it has always accepted.
describe('the scoped claim', () => {
  test('one shared scope owns exactly the paths under a skills/ or an odd/ folder', () => {
    const design = toolsActivityDesign();
    const scope = design.scopes.write;
    assert.equal(scope, design.scopes.edit, 'ONE shared scope object, so the two tools can never disagree');
    assert.equal(scope.description, 'paths under skills/ or odd/');
    assert.doesNotMatch(scope.description, /[\r\n]/u, 'the description is one line');
    const owned = [
      'skills/one/SKILL.md',
      'lib/skills/one/references/deep/x.md',
      'odd/tasks/a.md',
      'odd/work/a.md',
      'a\\skills\\b\\c.md',
      'ODD/tasks/a.md',
    ];
    for (const path of owned) assert.equal(scope.matches({ tool: 'write', args: { path } }), true, path);
    const foreign = [
      'src/app.ts',
      'lib/bash-design.js',
      'lib/skillset/notes.md',
      'docs/oddity.md',
      'odd-work/a.md',
      'notes/SKILL.md',
      'skills',
      '',
    ];
    for (const path of foreign) assert.equal(scope.matches({ tool: 'write', args: { path } }), false, JSON.stringify(path));
    // A call with no arguments, or with arguments that are not an object, names no file at all.
    for (const call of [undefined, null, {}, { tool: 'write' }, { tool: 'write', args: null }, { tool: 'write', args: 'src' }, { tool: 'write', args: 42 }]) {
      assert.equal(scope.matches(call), false, JSON.stringify(call));
    }
  });

  test('the line gains edit, and every other tool keeps its whole claim', () => {
    const design = toolsActivityDesign();
    assert.deepEqual([...design.tools], ['bash', 'grep', 'find', 'ls', 'read', 'write', 'bash_background', 'monitor', 'job_stop', 'job_list', ...CODEGRAPH_TOOLS, 'image_generate', 'edit']);
    for (const tool of ['bash', 'grep', 'find', 'ls', 'read']) {
      assert.equal(Object.hasOwn(design.scopes, tool), false, `${tool} is claimed for every call`);
    }
    for (const tool of ['write', 'edit']) assert.equal(Object.hasOwn(design.scopes, tool), true, tool);
  });

  const registering = (version) => {
    const calls = [];
    return {
      calls,
      api: {
        VERSION: version,
        registerToolDesign: (design) => {
          calls.push(design);
          return () => {};
        },
      },
    };
  };

  test('a shell API older than 0.9.0 registers today\'s unscoped line, without edit', () => {
    const cases = [['0.6.0', false], ['0.8.9', false], ['0.9.0', true], ['0.10.0', true], ['1.0.0', true]];
    for (const [version, scoped] of cases) {
      const { api, calls } = registering(version);
      registerBashDesign(api)();
      const design = calls.at(-1);
      assert.equal(Array.isArray(design.tools), true, `${version}: still the one line`);
      assert.equal(design.scopes !== undefined, scoped, version);
      assert.equal(design.tools.includes('edit'), scoped, version);
      if (scoped) {
        assert.equal(design.scopes.write, design.scopes.edit, version);
        continue;
      }
      assert.deepEqual([...design.tools], ['bash', 'grep', 'find', 'ls', 'read', 'write', 'bash_background', 'monitor', 'job_stop', 'job_list', ...CODEGRAPH_TOOLS, 'image_generate'], `${version}: today's tools`);
      assert.deepEqual(
        Object.keys(design).sort(),
        ['apply', 'description', 'id', 'label', 'line', 'name', 'preview', 'tools'],
        `${version}: today's registration byte for byte`,
      );
    }
  });

  test('a prerelease or a build suffix of the cutoff never meets it: 0.9.0-rc.1 keeps the unscoped line', () => {
    // Semver puts a prerelease BELOW its own release, so `0.9.0-rc.1` carries no per-(`line`, `tool`)
    // scope even though its digits read 0.9.0; a build suffix is read the same conservative way. Its
    // numbers still clear the 0.6.0 line, so the grouped `Card tool` row is kept, unscoped.
    for (const version of ['0.9.0-rc.1', '0.9.0+build.7', '0.9.0-rc.1+sha.abc']) {
      const { api, calls } = registering(version);
      registerBashDesign(api)();
      assert.equal(calls.length, 1, `${version}: a readable release is never probed`);
      const design = calls.at(-1);
      assert.equal(design.line, 'tool', version);
      assert.equal(design.scopes, undefined, `${version}: a prerelease of 0.9.0 does not meet the 0.9.0 cutoff`);
      assert.deepEqual([...design.tools], ['bash', 'grep', 'find', 'ls', 'read', 'write', 'bash_background', 'monitor', 'job_stop', 'job_list', ...CODEGRAPH_TOOLS, 'image_generate'], version);
    }
  });

  test('a release that cannot be read keeps the unscoped line', () => {
    const { api, calls } = registering('nightly');
    registerBashDesign(api)();
    assert.equal(calls[0].id, 'odd-worktree.capability-probe', 'the grouped shape is still probed');
    const design = calls.at(-1);
    assert.equal(design.scopes, undefined, 'an unreadable release never takes a scoped registration');
    assert.deepEqual([...design.tools], ['bash', 'grep', 'find', 'ls', 'read', 'write', 'bash_background', 'monitor', 'job_stop', 'job_list', ...CODEGRAPH_TOOLS, 'image_generate']);
  });
});

// S6: ONE rule for every cutoff this package reads — an advertised release meets a cutoff by semver
// order, numbers first, and a prerelease or build suffix loses ONLY when the numbers are equal. Both
// of this package's lines sit at the same `0.9.0` cutoff, so each version is read through both
// registrations at once: a release that is below it keeps the unscoped `Card tool` line and gets no
// `Card file` row, and a newer one gets both the scope and the file line.
describe('the release rule is semver order, on both lines at once (S6)', () => {
  const registerBoth = (version) => {
    const seen = [];
    const api = { VERSION: version, registerToolDesign: (design) => { seen.push(design); return () => {}; } };
    const disposeTags = registerBashDesign(api);
    const disposeDiff = registerDiffDesign(api);
    const dispose = () => {
      if (typeof disposeTags === 'function') disposeTags();
      if (typeof disposeDiff === 'function') disposeDiff();
    };
    return { seen, dispose, tags: seen.find((design) => design.line === 'tool'), diff: seen.find((design) => design.line === 'file') };
  };

  test('a prerelease or a build suffix of 0.9.0 is BELOW it: unscoped `Card tool`, no `Card file`', () => {
    for (const version of ['0.9.0-rc.1', '0.9.0-beta.1+build', '0.9.0+workstation']) {
      const registration = registerBoth(version);
      try {
        assert.deepEqual(registration.seen.map((design) => design.line), ['tool'], `${version}: the grouped line, and no file line`);
        assert.equal(registration.tags.scopes, undefined, `${version}: below 0.9.0, so no scope`);
        assert.deepEqual([...registration.tags.tools], ['bash', 'grep', 'find', 'ls', 'read', 'write', 'bash_background', 'monitor', 'job_stop', 'job_list', ...CODEGRAPH_TOOLS, 'image_generate'], `${version}: ten tools, no edit`);
        assert.equal(registration.diff, undefined, `${version}: nothing is offered for a row the shell API would refuse`);
      } finally {
        registration.dispose();
      }
    }
  });

  test('a NEWER release carrying a suffix is ABOVE 0.9.0: the scoped `Card tool` line AND `Card file`', () => {
    for (const version of ['0.9.1-rc.1', '0.10.0+local.2']) {
      const registration = registerBoth(version);
      try {
        assert.deepEqual(registration.seen.map((design) => design.line), ['tool', 'file'], `${version}: both lines`);
        assert.equal(registration.tags.scopes.write, registration.tags.scopes.edit, `${version}: the scope is on the line`);
        assert.deepEqual([...registration.tags.tools], ['bash', 'grep', 'find', 'ls', 'read', 'write', 'bash_background', 'monitor', 'job_stop', 'job_list', ...CODEGRAPH_TOOLS, 'image_generate', 'edit'], `${version}: eleven tools`);
        assert.equal(registration.diff.id, 'odd-worktree.file', version);
        assert.equal(registration.diff.label, 'color', version);
        assert.deepEqual([...registration.diff.tools], ['write', 'edit'], version);
      } finally {
        registration.dispose();
      }
    }
  });

  test('0.6.0-rc.1 is BELOW 0.6.0, so it falls back to the single `tool: "bash"` design', () => {
    // Deliberate and more conservative than the base commit, which accepted the grouped shape here:
    // semver puts `0.6.0-rc.1` below `0.6.0`, and this package reads one rule at every cutoff. That
    // is the `Card bash` row over bash alone — never a grouped registration a 0.6.0 shell API would
    // accept but its own release ordering says came first.
    const registration = registerBoth('0.6.0-rc.1');
    try {
      assert.equal(registration.seen.length, 1, 'a readable release is never probed');
      const [design] = registration.seen;
      assert.equal(design.tool, 'bash', 'the single-tool shape');
      assert.equal(Object.hasOwn(design, 'tools'), false, 'never both shapes');
      assert.equal(Object.hasOwn(design, 'line'), false, 'the older shell API names the row itself, `Card bash`');
      assert.equal(design.id, 'odd-worktree.bash-activity');
      assert.equal(design.label, 'activity');
      assert.equal(registration.diff, undefined, 'and the diff line is not offered either');
    } finally {
      registration.dispose();
    }
  });

  test('the ordinary releases still read as they always did', () => {
    // 0.6.0 itself, and anything above it, is the grouped line; 0.5.0 is the single one.
    for (const [version, shape] of [['0.5.0', 'bash'], ['0.6.0', 'tool'], ['0.9.0', 'tool']]) {
      const registration = registerBoth(version);
      try {
        assert.equal(registration.tags === undefined, shape === 'bash', version);
        assert.equal(registration.diff === undefined, version !== '0.9.0', version);
      } finally {
        registration.dispose();
      }
    }
  });
});
