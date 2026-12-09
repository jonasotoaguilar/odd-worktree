'use strict';
// tasks-brief T3 (S3-S6), files-tasks-prompts T5 (S10) and T7 (S9): `lib/tasks/tasks-brief.ts` — what the
// board DISPATCHES when a task is sent — and `lib/tasks/tasks-language.ts`, the persisted language it is
// written in.
//
// Contract under test, as the text itself: the task's own words travel VERBATIM — the title line
// and the description, exactly what `board.agentPrompt` returns — with nothing in front of them
// (S11: no `# Proposal #<id>` heading), the instruction after them orders the exploration to be
// DELEGATED to the read-only explorer as the first action, carries Felix Rieseberg's four "Depth"
// questions, and closes by settling the open questions with the person and starting the ODD. It
// says only what the receiving orchestrator does not already know: no agent name, no tool, no
// path, no ODD format, no reason, no board. An assigned issue contributes no clause anywhere
// (S6/S11): only the create-issue mark changes the text. Nothing here renders: the brief is read
// by a model.
//
// S10 adds the SECOND variant: the same instruction in Spanish is the DEFAULT, the English file is
// the `en` variant, and which one a send carries is the persisted language document — asked at
// dispatch time, so a later `/tasks <text>` and the panel's send agree with the header. Every rule
// above is therefore checked once per language, and a variant is never allowed to borrow the
// other's words.
//
// The theory this pins lives in `pi-better` (`/home/jona/dev/upstream/pi-better`): its `helper.md`
// is the read-only helper's instruction and its README names the "Depth" prompt.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const brief = require('../../lib/tasks/tasks-brief.ts');
const language = require('../../lib/tasks/tasks-language.ts');

const SHELL_SLOT = Symbol.for('odd-worktree/shell-api/v1');
const STORE = 'odd-worktree';

const task = (overrides = {}) => ({
  id: 12,
  title: 'Fix login',
  description: 'It fails on Safari.',
  issue: null,
  ...overrides,
});

const LANGUAGES = ['es', 'en'];

// S10: what EACH variant must say. Every rule below is checked per language, so neither file can
// drift into the other's words and the Spanish default can never be an English text by accident.
const VARIANTS = {
  es: {
    firstAction: /^Tu primera acción es delegar la exploración de esta propuesta al subagente explorador de solo\s+lectura/,
    fromRepository: /y pedirle que responda desde el repositorio:/,
    questions: [
      /^1\. Qué haría acá un profesional de primer nivel que esta propuesta no pide\.$/m,
      /^2\. El material más crudo con el que empezaría/m,
      /`path:line` — en lugar del resumen\./,
      /^3\. Los métodos y las herramientas concretas que usaría\.$/m,
      /^4\. Qué, aparte de vos o de mí, mostraría que el resultado está bien\.$/m,
    ],
    closing: /Cuando vuelva, terminá de resolver conmigo las preguntas abiertas, escribí el ODD de esta\s+propuesta a partir de lo que encontró, y empezá a trabajar en él\.$/,
    issueClause: ', creá el issue relacionado',
    markedParagraph: 'Cuando vuelva, terminá de resolver conmigo las preguntas abiertas, escribí el ODD de esta'
      + '\npropuesta a partir de lo que encontró, creá el issue relacionado y empezá a trabajar en él.',
    todayParagraph: 'Cuando vuelva, terminá de resolver conmigo las preguntas abiertas, escribí el ODD de esta'
      + '\npropuesta a partir de lo que encontró, y empezá a trabajar en él.',
    // The words of the OTHER variant: a Spanish dispatch may never carry them.
    foreign: /first action|the repository|Once it is back|top professional/i,
  },
  en: {
    firstAction: /^Your first action is to delegate the exploration of this proposal to the read-only explorer\s+subagent/,
    fromRepository: /and have it answer from the repository:/,
    questions: [
      /^1\. What a top professional would do here that this proposal does not ask for\.$/m,
      /^2\. The rawest material they would start from/m,
      /`path:line` — instead of the summary\./,
      /^3\. The specific methods and tools they would use\.$/m,
      /^4\. What, other than you or me, would show the result is right\.$/m,
    ],
    closing: /Once it is back, settle the open questions with me, write the ODD of this proposal from what it\s+found, and start working on it\.$/,
    issueClause: ', create the related issue',
    markedParagraph: 'Once it is back, settle the open questions with me, write the ODD of this proposal from what it'
      + '\nfound, create the related issue and start working on it.',
    todayParagraph: 'Once it is back, settle the open questions with me, write the ODD of this proposal from what it'
      + '\nfound, and start working on it.',
    foreign: /Tu primera acción|el repositorio|Cuando vuelva|profesional de primer nivel/,
  },
};

// A shell API whose `createStore` keeps ONE in-memory document per plugin id, with the same
// `get`/`set` shape the published store has.
function fakeShellApi(initial = {}) {
  const documents = new Map(Object.entries(initial));
  const writes = [];
  const store = {
    get(key, fallback) {
      return documents.has(key) ? documents.get(key) : fallback;
    },
    set(key, value) {
      documents.set(key, value);
      writes.push([key, value]);
    },
  };
  return {
    api: { schema: 'odd-worktree/shell-api', version: 1, createStore: () => store },
    documents,
    writes,
  };
}

// Run `work` with `api` published (or with none, for a session whose shell predates the API).
function withShellApi(api, work) {
  const previous = globalThis[SHELL_SLOT];
  if (api === undefined) delete globalThis[SHELL_SLOT];
  else globalThis[SHELL_SLOT] = api;
  try {
    return work();
  } finally {
    if (previous === undefined) delete globalThis[SHELL_SLOT];
    else globalThis[SHELL_SLOT] = previous;
  }
}

const instructionPart = (text) => text.split('\n\n---\n\n')[1];
const closingParagraph = (text) => text.split('\n\n').at(-1);

describe('the deep brief a send dispatches', () => {
  test('the card\'s own text is the whole seed: the title line, then the description, no heading (S3, S11)', () => {
    const text = brief.briefPrompt(task());
    const lines = text.split('\n');
    assert.equal(lines[0], 'Fix login', 'the title is the first line, exactly as the card writes it');
    assert.equal(lines[1], '');
    assert.equal(lines[2], 'It fails on Safari.', 'the description follows it untouched');
    // S11: nothing in front of the card's own text — no `# Proposal`, no number, no issue.
    assert.doesNotMatch(text, /^# Proposal/m);
    assert.doesNotMatch(text, /#12/, 'the card number is gone from the dispatched text');
    // A task with no description still carries its title, and nothing in front of it.
    const bare = brief.briefPrompt(task({ description: '' }));
    assert.equal(bare.split('\n\n---\n\n')[0], 'Fix login', bare.slice(0, 80));
    assert.doesNotMatch(bare, /It fails on Safari/);
  });

  test('the exploration is DELEGATED to the read-only explorer, as the first action (S4, S10)', () => {
    for (const code of LANGUAGES) {
      const after = instructionPart(brief.briefPrompt(task(), code));
      assert.ok(after, `${code}: the instruction follows the seed, after one separator`);
      // The order is the FIRST sentence after the seed: the person asked for it delegated at once.
      assert.match(after, VARIANTS[code].firstAction, code);
      // It names no agent, no tool and no reason: the orchestrator knows how to delegate, and which
      // of its subagents is read-only.
      const text = brief.briefPrompt(task(), code);
      assert.doesNotMatch(text, /subagent_run|gentle-ai|background|cheaper|not one read/i, code);
    }
  });

  test('it carries the four Depth questions, answered from the repository (S5, S10)', () => {
    for (const code of LANGUAGES) {
      const text = brief.briefPrompt(task(), code);
      assert.match(text, VARIANTS[code].fromRepository, code);
      // (1) what the task does not ask for; (2) the rawest material; (3) the methods and tools;
      // (4) a check that does not come from the agent or the person.
      for (const question of VARIANTS[code].questions) assert.match(text, question, code);
    }
  });

  test('an assigned issue adds no clause and no marker anywhere in the prompt (S6, S11)', () => {
    for (const code of LANGUAGES) {
      const plain = brief.briefPrompt(task(), code);
      // The issue lives in the panel, never in the dispatched text: the same number changes nothing,
      // and neither does one the board could not trust.
      for (const issue of [77, 0, -3, 1.5, '77', undefined, null, NaN]) {
        assert.equal(brief.briefPrompt(task({ issue }), code), plain, `${code}: ${JSON.stringify(issue)}`);
      }
      assert.doesNotMatch(plain, /ISSUE #/, code);
      assert.doesNotMatch(plain, /## The issue/, code);
      assert.doesNotMatch(plain, /gh issue (view|create)/, code);
      assert.doesNotMatch(plain, /#7[0-9]/, code);
      assert.doesNotMatch(plain, /board|kanban|popup|the card\b|in progress/i, `${code}: the brief names no board state`);
    }
  });

  test('it closes by settling the questions and starting the ODD, and says nothing about its shape (S6, S10)', () => {
    for (const code of LANGUAGES) {
      const expected = VARIANTS[code];
      const text = brief.briefPrompt(task({ issue: 77 }), code);
      assert.match(text, expected.closing, code);
      assert.equal(closingParagraph(text), expected.todayParagraph, `${code}: the brief ends on the ODD`);
      // The orchestrator already knows what an ODD is, where it lives and how one is worked: not a
      // path, not a format, not a plan, and never a rewrite of the seed or an issue to create.
      assert.doesNotMatch(text, /odd\/tasks|<name>|shape|format|task by task|rewrite|gh issue/i, code);
      assert.doesNotMatch(text, /\btask\b/i, `${code}: the text never calls the proposal a task`);
      // The four questions come BEFORE the closing sentence.
      assert.ok(text.indexOf('4. ') < text.lastIndexOf(expected.todayParagraph.split('\n')[0]), code);
    }
  });

  test('the whole instruction stays short, so nothing in it is padding (S4-S6, S10)', () => {
    for (const code of LANGUAGES) {
      const instruction = instructionPart(brief.briefPrompt(task(), code));
      assert.ok(instruction.split('\n').length <= 12, `${code}: the instruction is twelve lines or fewer`);
      assert.ok(instruction.length < 800, `${code}: and under 800 characters: ${instruction.length}`);
      assert.doesNotMatch(instruction, /^## /m, `${code}: no headings: one paragraph, one list, one sentence`);
    }
  });

  test('the seed trims a description\'s edges but preserves its interior bytes (S3)', () => {
    // "Verbatim" is scoped to what `agentPrompt` returns: it has always trimmed the edges of a
    // description, and the brief keeps everything it did not trim, tab included.
    const text = brief.briefPrompt(task({ title: 'T', description: ' \t\n First line\t\n  second line  \n\t ' }));
    assert.equal(text.split('\n\n---\n\n')[0], 'T\n\nFirst line\t\n  second line');
  });

  test('the seed is the board\'s own text and nothing else, so the two can never drift (S3, S11)', () => {
    const board = require('../../lib/tasks/tasks-board.ts');
    const cases = [
      task({ title: 'T', description: 'body' }),
      task({ title: 'T', description: '' }),
      task({ title: 'T', description: ' \t\n First line\t\n  second line  \n\t ' }),
      task({ title: 'T', issue: 77 }),
      task({ title: 'T', createIssue: true }),
    ];
    for (const one of cases) {
      const text = brief.briefPrompt(one);
      // The separator is the whole boundary: what leads it is the card's own text, byte for byte.
      assert.equal(text.slice(0, text.indexOf('\n\n---\n\n')), board.agentPrompt(one), JSON.stringify(one));
      assert.ok(text.endsWith(`\n\n---\n\n${instructionPart(text)}`), 'one separator, then the brief');
    }
  });
});

// S9/L4: the second form of `/tasks` — `/tasks <text>` — carries its own shape: the person's own
// text, the same separator, the same brief. Nothing of a CARD travels with it, because there is
// no card: no claim tag, no heading, no number, and no create-issue clause to read.
describe('the plain prompt a `/tasks <text>` dispatch carries (S9, S11)', () => {
  test('the text, then the one separator, then the brief — and no tag, heading, number or issue mark', () => {
    for (const code of LANGUAGES) {
      const text = brief.textPrompt('hola', code);
      assert.equal(text, ['hola', '', '---', '', instructionPart(brief.briefPrompt(task(), code))].join('\n'), code);
      assert.equal(text.split('\n\n---\n\n').length, 2, `${code}: one separator, and the brief after it`);
      // S11/L4: «eso del [] seria lo que no aplicaria» — nothing names or claims a card.
      assert.doesNotMatch(text, /\[tasks #/, `${code}: no claim tag`);
      assert.doesNotMatch(text, /^#/m, `${code}: no heading`);
      assert.doesNotMatch(text, /ISSUE #|#\d+/, `${code}: no number and no issue mark`);
      assert.doesNotMatch(text, /creá el issue relacionado|create the related issue/, `${code}: no issue clause`);
      assert.ok(text.endsWith(VARIANTS[code].todayParagraph), `${code}: the brief is the unmarked one`);
    }
  });

  test('the person\'s own words travel byte for byte, above the one separator', () => {
    const words = '  Fix login\n\nIt fails on Safari.  \n\ttabbed  ';
    const text = brief.textPrompt(words, 'es');
    assert.equal(text.slice(0, text.indexOf('\n\n---\n\n')), words);
    assert.equal(text.split('\n\n---\n\n').length, 2);
  });

  test('it follows the language in effect, and a language the caller names wins', () => {
    // No stored document: the default, `es`. The panel's toggle and `/tasks <text>` read the one
    // document, so the header and the prompt this dispatches can never speak different languages.
    assert.match(instructionPart(brief.textPrompt('hola')), VARIANTS.es.firstAction);
    const store = fakeShellApi({ language: { schema: 1, language: 'en' } });
    assert.match(instructionPart(withShellApi(store.api, () => brief.textPrompt('hola'))), VARIANTS.en.firstAction);
    assert.match(instructionPart(withShellApi(store.api, () => brief.textPrompt('hola', 'es'))), VARIANTS.es.firstAction,
      'a named language is what the panel passes');
  });
});

// S4/S5/S10: the mark that says a task must CREATE its issue, and the prose moving to a `.md` — one
// file per language, each with its own clause and its own fallback.
//
// The paragraph each language dispatched before the mark existed is pinned here byte for byte, so
// the mark can only ADD its clause: a task without it dispatches exactly the sentence it always did.
describe('a task that must create its issue (S4, S5, S10)', () => {
  for (const code of LANGUAGES) {
    const expected = VARIANTS[code];

    test(`${code}: the mark adds its clause to the closing paragraph, and nothing else`, () => {
      const text = brief.briefPrompt(task({ createIssue: true }), code);
      assert.equal(closingParagraph(text), expected.markedParagraph);
      // It is still the LAST paragraph, and the four questions still come before it.
      assert.ok(text.endsWith(expected.markedParagraph), text.slice(-200));
      assert.ok(text.indexOf('4. ') < text.indexOf(expected.markedParagraph.split('\n')[0]));
      // The clause is the whole difference: the rest of the instruction is untouched.
      const marked = instructionPart(text).replace(expected.issueClause, ',');
      assert.equal(marked, instructionPart(brief.briefPrompt(task(), code)));
    });

    test(`${code}: without the mark the paragraph is byte-identical to the one dispatched today`, () => {
      for (const createIssue of [undefined, false, null, 0, 'true']) {
        const text = brief.briefPrompt(task({ createIssue }), code);
        assert.equal(closingParagraph(text), expected.todayParagraph, JSON.stringify(createIssue));
      }
      assert.ok(brief.briefPrompt(task(), code).endsWith(expected.todayParagraph));
    });

    // S6: the number a card relates is stated in the PANEL alone, so it silences the clause the
    // mark would add. A card holding both never comes from this code's own writes — an edit and a
    // creation both keep the pair — but a journal an older build left holding both still reads.
    test(`${code}: a card holding BOTH an issue number and the mark says nothing about the issue (S6)`, () => {
      const both = brief.briefPrompt(task({ issue: 15, createIssue: true }), code);
      assert.equal(closingParagraph(both), expected.todayParagraph);
      assert.ok(!instructionPart(both).includes(expected.issueClause), 'the number wins, so no clause');
      assert.equal(closingParagraph(brief.briefPrompt(task({ issue: 15 }), code)), expected.todayParagraph,
        'and an assigned issue on its own never carried a clause either');
    });

    test(`${code}: the prose is its own Markdown file, rendered with its one placeholder`, () => {
      const file = brief.PROMPT_FILES[code];
      assert.ok(fs.existsSync(file), `${code}: the prose lives beside the others in assets/prompts/tasks`);
      const template = fs.readFileSync(file, 'utf8').trim();
      assert.equal(template.split('{{issue}}').length - 1, 1, `${code}: the placeholder is stated once`);
      assert.doesNotMatch(template, /^# Proposal/m, 'the seed and its heading stay in code');
      assert.doesNotMatch(template, /tasks-claim-tag|TASKS CLAIM/i, 'the claim tag stays in code');
      assert.doesNotMatch(template, expected.foreign, `${code}: the file is written in its own language`);
      assert.match(template, expected.firstAction, `${code}: the variant is the one this language names`);
      // What a send dispatches is the seed, the separator, and THAT file with the one substitution.
      assert.equal(instructionPart(brief.briefPrompt(task(), code)), template.replace('{{issue}}', ','));
      assert.equal(instructionPart(brief.briefPrompt(task({ createIssue: true }), code)),
        template.replace('{{issue}}', expected.issueClause));
      // The file is what the module loaded, so an edit to the prose is what the next send carries.
      assert.equal(brief.readPromptFile(file), template);
    });

    test(`${code}: a missing, empty or unusable file falls back to its own language, never throws`, () => {
      const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `tasks-brief-${code}-`));
      try {
        const missing = path.join(scratch, 'tasks-brief.md');
        assert.equal(brief.readPromptFile(missing), null, 'a missing file reads as nothing');
        assert.equal(brief.instructionFrom(missing, 'SENTINEL'), 'SENTINEL', 'the fallback is used instead');
        const empty = path.join(scratch, 'empty.md');
        fs.writeFileSync(empty, '  \n\n ', 'utf8');
        assert.equal(brief.readPromptFile(empty), null, 'an empty file is not prose');
        // A file that lost the placeholder would silently drop the create-issue clause: unusable.
        const stale = path.join(scratch, 'stale.md');
        fs.writeFileSync(stale, expected.todayParagraph, 'utf8');
        assert.equal(brief.instructionFrom(stale, 'SENTINEL'), 'SENTINEL', 'prose without its one substitution is not prose');
        const fallback = brief.INSTRUCTION_FALLBACKS[code];
        assert.match(fallback, expected.firstAction, `${code}: the fallback is that language's own order`);
        assert.equal(fallback.split('{{issue}}').length - 1, 1, 'and its one substitution');
        assert.doesNotMatch(fallback, expected.foreign, `${code}: and it borrows nothing from the other variant`);
      } finally {
        fs.rmSync(scratch, { recursive: true, force: true });
      }
    });
  }
});

// S10: which variant a dispatch carries — the language document, asked at THAT moment, with `es`
// as the default.
describe('the language a send carries (S10)', () => {
  const english = () => fakeShellApi({ language: { schema: 1, language: 'en' } });

  test('a dispatch is Spanish by default, English once the document says so', () => {
    assert.match(instructionPart(withShellApi(undefined, () => brief.briefPrompt(task()))),
      VARIANTS.es.firstAction, 'no published shell API: the default, es');
    assert.match(instructionPart(withShellApi(english().api, () => brief.briefPrompt(task()))),
      VARIANTS.en.firstAction, 'the document says en');
  });

  test('the document is asked at the dispatch, so a later send follows a later choice', () => {
    const store = fakeShellApi();
    const before = withShellApi(store.api, () => brief.briefPrompt(task()));
    assert.match(instructionPart(before), VARIANTS.es.firstAction);
    withShellApi(store.api, () => language.toggleTaskLanguage());
    const after = withShellApi(store.api, () => brief.briefPrompt(task()));
    assert.match(instructionPart(after), VARIANTS.en.firstAction, 'the same document, asked again');
    assert.doesNotMatch(instructionPart(after), VARIANTS.en.foreign, 'and never both languages at once');
  });

  test('a language the caller names wins over the document, so the panel can pass its own', () => {
    const store = english();
    const named = withShellApi(store.api, () => brief.briefPrompt(task({ createIssue: true }), 'es'));
    assert.match(instructionPart(named), VARIANTS.es.firstAction);
    assert.match(named, /creá el issue relacionado/, 'the clause is the named language\'s too');
    for (const other of [undefined, null, '', 'fr', 42, {}]) {
      const text = withShellApi(store.api, () => brief.briefPrompt(task(), other));
      assert.match(instructionPart(text), VARIANTS.en.firstAction, JSON.stringify(other));
    }
  });

  test('a malformed or unreadable document is the default, never a broken send', () => {
    for (const document of [
      undefined,
      null,
      'es',
      [],
      { schema: 2, language: 'en' },
      { schema: 1 },
      { schema: 1, language: 'fr' },
      { language: 'en' },
    ]) {
      const store = fakeShellApi(document === undefined ? {} : { language: document });
      assert.match(instructionPart(withShellApi(store.api, () => brief.briefPrompt(task()))),
        VARIANTS.es.firstAction, JSON.stringify(document));
    }
    const hostile = { createStore: () => ({ get: () => { throw new Error('disk'); }, set: () => {} }) };
    assert.match(instructionPart(withShellApi(hostile, () => brief.briefPrompt(task()))),
      VARIANTS.es.firstAction, 'a throwing store never breaks a dispatch');
  });
});

// S10: the persisted choice behind `lib/tasks/tasks-language.ts` — one document, read synchronously,
// keeping every other key, `es` for every doubt and nothing written without a store.
describe('the persisted language (S10)', () => {
  test('a stored choice is what every reader sees, and `es` is what an empty store answers', () => {
    assert.equal(language.readTaskLanguage(undefined), 'es');
    assert.equal(language.readTaskLanguage({}), 'es');
    assert.equal(language.readTaskLanguage(null), 'es');
    assert.equal(language.readTaskLanguage(fakeShellApi().api), 'es');
    assert.equal(language.readTaskLanguage(fakeShellApi({ language: { schema: 1, language: 'en' } }).api), 'en');
    assert.equal(language.readTaskLanguage(fakeShellApi({ language: { schema: 1, language: 'es' } }).api), 'es');
  });

  test('one document, with its own schema and language, keeps every other key of the store', () => {
    const store = fakeShellApi({
      identity: { schema: 1, name: 'Jona' },
      modules: { codegraph: true },
      language: { schema: 1, language: 'en', kept: 'yes' },
    });
    assert.equal(language.writeTaskLanguage(store.api, 'es'), true);
    assert.deepEqual(store.documents.get('language'), { schema: 1, language: 'es', kept: 'yes' }, 'the document, and its other keys');
    assert.deepEqual(store.documents.get('identity'), { schema: 1, name: 'Jona' }, 'the identity document is untouched');
    assert.deepEqual(store.documents.get('modules'), { codegraph: true }, 'and so is modules');
    assert.deepEqual(store.writes, [['language', { schema: 1, language: 'es', kept: 'yes' }]], 'one key, one write');
  });

  test('a write refuses a language that is not one, and answers whether it wrote', () => {
    const store = fakeShellApi();
    for (const value of [undefined, null, '', 'fr', 'ES', 1, {}, ['en']]) {
      assert.equal(language.writeTaskLanguage(store.api, value), false, JSON.stringify(value));
    }
    assert.deepEqual(store.writes, [], 'a refused value writes nothing');
    assert.equal(language.writeTaskLanguage({ createStore: () => { throw new Error('disk'); } }, 'en'), false);
    assert.equal(language.writeTaskLanguage(null, 'en'), false);
  });

  test('the toggle flips es/en, persists the choice and answers the language now in effect', () => {
    const store = fakeShellApi();
    assert.equal(language.toggleTaskLanguage(store.api), 'en');
    assert.deepEqual(store.documents.get('language'), { schema: 1, language: 'en' });
    assert.equal(language.toggleTaskLanguage(store.api), 'es');
    assert.deepEqual(store.documents.get('language'), { schema: 1, language: 'es' });
    // A document nobody can repair reads as the default, and the toggle starts from there.
    const broken = fakeShellApi({ language: { schema: 3, language: 'en' } });
    assert.equal(language.toggleTaskLanguage(broken.api), 'en');
    assert.deepEqual(broken.documents.get('language'), { schema: 1, language: 'en' }, 'a wrong schema is replaced');
  });

  test('with no shell API the language is `es` and nothing is written', () => {
    assert.equal(withShellApi(undefined, () => {
      assert.equal(language.currentTaskLanguage(), 'es');
      assert.equal(language.toggleCurrentTaskLanguage(), 'es', 'a toggle that cannot persist answers the unchanged language');
      return language.currentTaskLanguage();
    }), 'es');
    const hostile = { schema: 'odd-worktree/shell-api', version: 1, createStore: () => { throw new Error('disk'); } };
    assert.equal(withShellApi(hostile, () => language.toggleCurrentTaskLanguage()), 'es');
  });

  // S10: whether a store is reachable at all, asked BEFORE the key is offered. It is a READ — the
  // panel asks it on every paint — so it makes no document and writes nothing, and a session whose
  // shell publishes no store is a session whose toggle cannot persist.
  test('a store is reachable exactly when the api can make one a document can be set on', () => {
    for (const api of [undefined, null, {}, { createStore: 'nope' }, { createStore: () => null }, { createStore: () => undefined }]) {
      assert.equal(language.canWriteTaskLanguage(api), false, JSON.stringify(api));
    }
    const api = fakeShellApi().api;
    assert.equal(language.canWriteTaskLanguage(api), true);
    // A store without the one write it would need is not a store this module can persist into.
    assert.equal(language.canWriteTaskLanguage({ createStore: () => ({}) }), false);
    assert.equal(language.canWriteTaskLanguage({ createStore: () => ({ get: () => undefined }) }), false);
    assert.equal(language.canWriteTaskLanguage({ createStore: () => ({ get: () => undefined, set: () => {} }) }), true);
    // A store that cannot even be made never breaks the paint that asks.
    assert.equal(language.canWriteTaskLanguage({ createStore: () => { throw new Error('disk'); } }), false);
  });

  // S10: reachability is what the module can know BEFORE the first write. A store that answers
  // `get`/`set` and then refuses the write — the verifier's `EISDIR` — is only discoverable at that
  // write: the language stays where it was, the failure is remembered, and the question answers
  // `false` from then on so no panel offers a key that cannot act.
  test('a store whose own write throws keeps the language, is remembered, and is never offered again', () => {
    const store = fakeShellApi();
    const api = {
      ...store.api,
      createStore: () => ({
        get: (key, fallback) => (store.documents.has(key) ? store.documents.get(key) : fallback),
        set: () => {
          throw Object.assign(new Error('EISDIR: illegal operation on a directory'), { code: 'EISDIR' });
        },
      }),
    };
    assert.equal(language.canWriteTaskLanguage(api), true, 'the store answers that a document can be set');
    assert.equal(language.toggleTaskLanguage(api), 'es', 'the language stays where it was');
    assert.equal(language.readTaskLanguage(api), 'es', 'and nothing was stored');
    assert.equal(language.canWriteTaskLanguage(api), false, 'the failure is remembered');
    assert.equal(language.toggleTaskLanguage(api), 'es', 'the toggle answers the unchanged language, not one that would vanish');
    // A store that writes fine is unaffected by this one's failure.
    const working = fakeShellApi();
    assert.equal(language.canWriteTaskLanguage(working.api), true);
    assert.equal(language.toggleTaskLanguage(working.api), 'en');
    assert.equal(language.canWriteTaskLanguage(working.api), true, 'a write that happened keeps the key');
  });

  test('the published api is what a paint asks when it names none, and no answer ever writes', () => {
    assert.equal(withShellApi(undefined, () => language.canWriteTaskLanguage()), false, 'no published store');
    const store = fakeShellApi();
    assert.equal(withShellApi(store.api, () => language.canWriteTaskLanguage()), true);
    assert.deepEqual(store.writes, [], 'the question makes no document');
    assert.equal(store.documents.size, 0);
    assert.equal(withShellApi(store.api, () => language.canWriteTaskLanguage(undefined)), true);
    assert.deepEqual(store.writes, [], 'and asking twice still writes nothing');
  });

  test('the published store is what a paint reads, so the header and a dispatch never disagree', () => {
    const store = fakeShellApi();
    assert.equal(withShellApi(store.api, () => language.toggleCurrentTaskLanguage()), 'en');
    assert.equal(withShellApi(store.api, () => language.currentTaskLanguage()), 'en');
    assert.match(instructionPart(withShellApi(store.api, () => brief.briefPrompt(task()))), VARIANTS.en.firstAction);
  });
});
