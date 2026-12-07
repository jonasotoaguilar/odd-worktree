'use strict';
// S1-S9 (skill-triggers): a skill declares, next to its `SKILL.md`, the tool calls that should
// remind the model to read it, and the plugin turns that declaration into ONE reminder per
// session per skill, only while the skill is still unread, and ONE message naming all the skills a
// single moment matched. The pure half is exercised directly; the wiring
// half loads the extension and drives the registered handlers with the events the host sends,
// which is the only way to prove the reminder reaches `pi.sendMessage` — or that nothing does
// while `Skills+` is off, its default.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const triggers = require('../../lib/skills/skill-triggers.ts');
const { SHELL_SLOT, defaultShellApi, loadExtension } = require('../fixtures/load-extension.ts');

// Every fixture skill lives under the system temp directory and is removed when this file ends: a
// manifest is only ever read, never written inside the repository.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-skill-triggers-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

let sequence = 0;

/** One fixture skill: its `SKILL.md` and, when `manifest` is given, its own `hooks/triggers.json`. */
function writeSkill({ name, manifest, disableModelInvocation = false }: any) {
  const baseDir = path.join(scratch, `${name}-${sequence++}`);
  fs.mkdirSync(path.join(baseDir, 'hooks'), { recursive: true });
  const filePath = path.join(baseDir, 'SKILL.md');
  fs.writeFileSync(filePath, `# ${name}\n`);
  if (manifest !== undefined) {
    fs.writeFileSync(path.join(baseDir, 'hooks', 'triggers.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  }
  return { name, filePath, baseDir, disableModelInvocation };
}

/** S4: the shipped reminder text for one skill, character for character. */
const reminder = (name, filePath) => `Read and follow the skill \`${name}\`: \`${filePath}\``;

/** S4: the shipped reminder text for several skills at one moment — ONE sentence, plural. */
const remindersText = (...skills) => `Read and follow the skills ${skills.map((skill) => `\`${skill.name}\``).join(', ')}: ${skills.map((skill) => `\`${skill.path ?? skill.filePath}\``).join(', ')}`;

/** One session that already knows the skills handed in, exactly like the first `before_agent_start`. */
function sessionFor(skills) {
  const session = triggers.createTriggerSession();
  triggers.setSkills(session, skills);
  return session;
}

describe('the manifest is data (S2, S8)', () => {
  test('accepts the five kinds, a bare string as an after rule, and one object per moment', () => {
    assert.deepEqual(
      triggers.parseTriggersManifest('{"bash":["gh pr create",{"match":["git branch"],"when":"before"}],"write":["**/auth/**"],"prompt":["release"]}'),
      {
        bash: [{ when: 'after', match: ['gh pr create'] }, { when: 'before', match: ['git branch'] }],
        prompt: ['release'],
        read: [],
        write: [{ when: 'after', match: ['**/auth/**'] }],
        edit: [],
      },
      'a bare string is an after rule; when defaults to after',
    );
  });

  test('a missing `when` means after, and `before` is the only other moment', () => {
    const parsed = triggers.parseTriggersManifest('{"edit":[{"match":["src/**"]}]}');
    assert.deepEqual(parsed.edit, [{ when: 'after', match: ['src/**'] }]);
  });

  test('an unknown field, unknown kind, malformed file or bad value rejects the WHOLE manifest', () => {
    for (const text of [
      'not json',
      '[]',
      'null',
      '"bash"',
      '{"bash":["gh pr create"],"hooks":[]}',
      '{"bash":["gh pr create"],"when":"always"}',
      '{"read":[{"match":["a"],"when":"sometimes"}]}',
      '{"write":[{"match":"a"}]}',
      '{"edit":[{"unknown":true,"match":["a"]}]}',
      '{"edit":[{}]}',
      '{"bash":"gh pr create"}',
      '{"bash":[42]}',
      '{"bash":[""]}',
      '{"prompt":[null]}',
    ]) {
      assert.equal(triggers.parseTriggersManifest(text), null, text);
    }
  });

  test('a missing or rejected manifest contributes no trigger and never disturbs its siblings', () => {
    const missing = writeSkill({ name: 'no-hooks' });
    const rejected = writeSkill({ name: 'broken', manifest: '{"bash":["gh pr create"],"unknown":1}' });
    const good = writeSkill({ name: 'branch-pr', manifest: { bash: ['gh pr create'] } });
    const session = sessionFor([missing, rejected, good]);
    assert.deepEqual(triggers.noteBashCommand(session, 'gh pr create').map((hit) => hit.name), ['branch-pr']);
  });

  test('a skill whose frontmatter disables model invocation contributes no reminder (S9)', () => {
    const silent = writeSkill({ name: 'silent', manifest: { bash: ['gh pr create'], prompt: ['pr'] }, disableModelInvocation: true });
    const session = sessionFor([silent]);
    assert.deepEqual(triggers.noteBashCommand(session, 'gh pr create'), []);
    assert.deepEqual(triggers.notePrompt(session, 'pr please'), []);
  });
});

describe('the reminder text (S4)', () => {
  test('names one skill and its exact SKILL.md path, in English, with no condition left to read', () => {
    assert.equal(
      triggers.reminderText([{ name: 'branch-pr', path: '/skills/branch-pr/SKILL.md' }]),
      reminder('branch-pr', '/skills/branch-pr/SKILL.md'),
    );
    // It only fires for a skill this session never read, so a conditional would be noise to read.
    assert.doesNotMatch(
      triggers.reminderText([{ name: 'branch-pr', path: '/s/SKILL.md' }]),
      /Leé|leíste|todavía|si no|if you|not read/iu,
    );
  });

  test('names every skill of one moment in ONE plural sentence', () => {
    const pair = [{ name: 'a', path: '/a/SKILL.md' }, { name: 'b', path: '/b/SKILL.md' }];
    assert.equal(triggers.reminderText(pair), remindersText(...pair));
  });

  test('states nothing when there is no reminder at all', () => {
    assert.equal(triggers.reminderText([]), '');
    assert.equal(triggers.reminderText(undefined), '');
  });
});

describe('what matches (S3)', () => {
  test('a bash fragment matches the whole command text, case-insensitively anywhere in it', () => {
    const skill = writeSkill({ name: 'branch-pr', manifest: { bash: ['gh pr create'] } });
    const session = sessionFor([skill]);
    const hits = triggers.noteBashCommand(session, 'cd repo && GH PR CREATE --draft --title "x"');
    assert.deepEqual(hits.map((hit) => hit.name), ['branch-pr']);
    assert.equal(triggers.reminderText(hits), reminder('branch-pr', skill.filePath), 'the sentence names the skill and its path');
  });

  test('a bash command without the fragment matches nothing', () => {
    const skill = writeSkill({ name: 'branch-pr', manifest: { bash: ['gh pr create'] } });
    const session = sessionFor([skill]);
    assert.deepEqual(triggers.noteBashCommand(session, 'git status --short'), []);
  });

  test('a before fragment matches a command that has NOT run yet, one skill at a time', () => {
    const before = { match: ['gh pr create'], when: 'before' };
    const chained = writeSkill({ name: 'chained-pr', manifest: { bash: [before] } });
    const branch = writeSkill({ name: 'branch-pr', manifest: { bash: [before] } });
    const session = sessionFor([chained, branch]);
    assert.deepEqual(triggers.noteBashCall(session, 'git status'), [], 'an unrelated command is not refused');
    assert.deepEqual(triggers.noteBashCall(session, 'gh pr create --draft').map((hit) => hit.name), ['chained-pr'], 'one refusal at a time');
    assert.deepEqual(triggers.noteBashCall(session, 'gh pr create --draft').map((hit) => hit.name), ['branch-pr'], 'the second skill refuses the next attempt');
    assert.deepEqual(triggers.noteBashCall(session, 'gh pr create --draft'), [], 'each refuses at most once');
  });

  test('a prompt fragment matches the user prompt', () => {
    const skill = writeSkill({ name: 'release', manifest: { prompt: ['deploy'] } });
    const session = sessionFor([skill]);
    const hits = triggers.notePrompt(session, 'deploy the release');
    assert.deepEqual(hits.map((hit) => hit.name), ['release']);
    assert.equal(triggers.reminderText(hits), reminder('release', skill.filePath));
  });

  test('a prompt that does not match the fragment matches nothing', () => {
    const skill = writeSkill({ name: 'release', manifest: { prompt: ['deploy'] } });
    const session = sessionFor([skill]);
    assert.deepEqual(triggers.notePrompt(session, 'fix the failing tests'), []);
  });

  test('a prompt fragment is a whole phrase: "pr" is never matched inside "chained-pr" (S3)', () => {
    const skill = writeSkill({ name: 'chained-pr', manifest: { prompt: ['pr'] } });
    const matched = (text) => triggers.notePrompt(sessionFor([skill]), text).length;
    // The user's own case: `pr` shows up inside `chained-pr`, which names the skill and not a pull
    // request, so it must not remind; `chained pr`, two words, must.
    assert.equal(matched('la skill chained-pr menciona algo sobre las issues o la skill de issue?'), 0, 'a hyphen does not start a phrase');
    assert.equal(matched('usá pr-merge y merge-pr'), 0, 'nor does one end there');
    assert.equal(matched('chained pr please'), 1, 'a space does');
    assert.equal(matched('abrí el pr'), 1);
    assert.equal(matched('¿pr?'), 1, 'punctuation delimits a phrase');
  });

  test('a prompt fragment keeps the hyphens and the spaces its author wrote (S3)', () => {
    const skill = writeSkill({ name: 'merge', manifest: { prompt: ['merge-pr', 'este pr es muy grande'] } });
    const matched = (text) => triggers.notePrompt(sessionFor([skill]), text).length;
    assert.equal(matched('usá merge-pr'), 1);
    assert.equal(matched('xmerge-pr'), 0, 'a glued prefix is not the phrase');
    assert.equal(matched('merge-prs'), 0, 'nor is a glued suffix');
    assert.equal(matched('este pr es muy grande?'), 1, 'trailing punctuation never hides a phrase');
  });

  test('a prompt fragment ignores case and accents, on its own side and on the prompt\'s (S3)', () => {
    const accented = writeSkill({ name: 'chain', manifest: { prompt: ['armá la cadena', 'este pr es muy grande'] } });
    const plain = writeSkill({ name: 'plain', manifest: { prompt: ['arma la cadena', 'este pr es muy grandé'] } });
    const matched = (skill, text) => triggers.notePrompt(sessionFor([skill]), text).length;
    assert.equal(matched(accented, 'ARMA LA CADENA'), 1, 'a fragment written with accents matches a prompt without them');
    assert.equal(matched(accented, 'armá la cadena'), 1);
    assert.equal(matched(plain, 'armá la cadena'), 1, 'and a fragment without them matches a prompt with them');
    assert.equal(matched(plain, 'este pr es muy grande'), 1, 'the two sides are folded the same way');
    assert.equal(matched(plain, 'este pr es muy grande ahora'), 1);
    assert.equal(matched(accented, 'arma-las'), 0, 'folding never makes a phrase match inside a word');
  });

  test('a bash fragment ignores case and accents too (S3)', () => {
    const skill = writeSkill({ name: 'config', manifest: { bash: ['git configuración'] } });
    const session = sessionFor([skill]);
    assert.deepEqual(triggers.noteBashCommand(session, 'GIT CONFIGURACION --list').map((hit) => hit.name), ['config']);
  });

  test('a phrase matches however many spaces or tabs sit between its words (S3)', () => {
    const skill = writeSkill({ name: 'chain', manifest: { prompt: ['saca release', 'armá la cadena'] } });
    const matched = (text) => triggers.notePrompt(sessionFor([skill]), text).length;
    assert.equal(matched('saca    release'), 1, 'a run of spaces is one space');
    assert.equal(matched('saca\trelease'), 1, 'a tab is one space too');
    assert.equal(matched('saca\nrelease'), 1, 'and a line break');
    assert.equal(matched('SACA   RELÉASE'), 1, 'case and accents fold with it');
    assert.equal(matched('armá   la   cadena'), 1);
    assert.equal(matched('sacarelease'), 0, 'the words are still two');
    assert.equal(matched('saca los releases'), 0, 'and still the phrase the author wrote');
  });

  test('a bash fragment tolerates the extra spaces of a command line as well (S3)', () => {
    const skill = writeSkill({ name: 'branch', manifest: { bash: ['gh pr create'] } });
    assert.deepEqual(triggers.noteBashCommand(sessionFor([skill]), 'gh   pr    create --draft').map((hit) => hit.name), ['branch']);
  });

  test('a regular-expression-shaped fragment is matched as text, never compiled', () => {
    const skill = writeSkill({ name: 'risky', manifest: { prompt: ['^(a+)+$'] } });
    const session = sessionFor([skill]);
    assert.deepEqual(triggers.notePrompt(session, `${'a'.repeat(60)}b`), [], 'no backtracking: the fragment is text');
    assert.equal(triggers.notePrompt(session, 'try ^(a+)+$ on it').length, 1, 'and it matches its own text');
  });
});

describe('a path rule matches the file the call names (S11)', () => {
  test('a bare name pattern matches that file name wherever it lives, whatever the extension', () => {
    const skill = writeSkill({ name: 'security', manifest: { write: ['login.*'] } });
    const session = sessionFor([skill]);
    assert.deepEqual(triggers.noteToolResult(session, 'write', 'src/pages/login.tsx', '/repo').map((hit) => hit.name), ['security']);
    const other = sessionFor([skill]);
    assert.deepEqual(triggers.noteToolResult(other, 'write', 'src/pages/login-page.tsx', '/repo'), [], 'the name is the whole segment');
  });

  test('a folder pattern matches at any depth, an unrelated path matches nothing, and the tool must own the kind', () => {
    const skill = writeSkill({ name: 'security', manifest: { write: ['**/auth/**'] } });
    const session = sessionFor([skill]);
    assert.equal(triggers.noteToolResult(session, 'write', 'packages/api/src/auth/token.ts', '/repo').length, 1);
    assert.deepEqual(triggers.noteToolResult(session, 'write', 'packages/api/src/user/token.ts', '/repo'), []);
    assert.deepEqual(triggers.noteToolResult(session, 'edit', 'packages/api/src/auth/token.ts', '/repo'), [], 'a write rule is not an edit rule');
  });

  test('a hostile pattern is walked, not compiled: no pattern can backtrack', () => {
    const skill = writeSkill({ name: 'risky', manifest: { write: ['**a**a**a**a**a**a'] } });
    const session = sessionFor([skill]);
    const long = `src/${'a/'.repeat(120)}zzz.ts`;
    const started = Date.now();
    assert.deepEqual(triggers.noteToolResult(session, 'write', long, '/repo'), []);
    assert.ok(Date.now() - started < 1000, 'one pattern, one path, no blow-up');
  });

  test('`**` spans depths while `*` and `?` stay inside one segment', () => {
    assert.equal(triggers.globMatches('**/auth/**', 'packages/api/src/auth/x.ts'), true);
    assert.equal(triggers.globMatches('src/*.ts', 'src/deep/x.ts'), false, '`*` never crosses a slash');
    assert.equal(triggers.globMatches('src/?.ts', 'src/a.ts'), true);
    assert.equal(triggers.globMatches('login.*', 'src/pages/login.tsx'), false, '`*` never crosses a slash, so the whole path is not the name');
    assert.equal(triggers.globMatches('login.*', 'login.tsx'), true);
  });
  test('outside `**`, `*` and `?` the grammar is literal, and `**` may consume nothing (S11)', () => {
    assert.equal(triggers.globMatches('a**b', 'ab'), true, '`**` is zero-width between two literals');
    assert.equal(triggers.globMatches('a?b', 'a/b'), false, '`?` never crosses a slash');
    assert.equal(triggers.globMatches('[a].md', 'a.md'), false, 'a bracket is a literal character');
    assert.equal(triggers.globMatches('[a].md', '[a].md'), true);
  });
  test('the two moments are separate entries: before refuses the call, after reports it', () => {
    const skill = writeSkill({ name: 'security', manifest: {
      write: [{ match: ['**/auth/**'], when: 'before' }, { match: ['**/session/**'] }],
    } });
    const session = sessionFor([skill]);
    assert.equal(triggers.noteToolCall(session, 'write', 'src/auth/x.ts', '/repo').length, 1, 'the before entry refuses');
    assert.deepEqual(triggers.noteToolCall(session, 'write', 'src/session/x.ts', '/repo'), [], 'the after entry does not');
  });
});
describe('a path rule is checkout-independent (S11)', () => {
  test('a folder pattern matches its own segments of an absolute path from another checkout', () => {
    const skill = writeSkill({ name: 'docs-guard', manifest: { write: ['docs/*.md'] } });
    const session = sessionFor([skill]);
    assert.deepEqual(
      triggers.noteToolResult(session, 'write', '/home/someone/elsewhere/docs/a.md', '/home/someone/project'),
      [{ name: 'docs-guard', path: skill.filePath }],
      'another checkout under an unrelated cwd: the path still carries the folder the author named',
    );
    assert.deepEqual(
      triggers.noteToolResult(session, 'write', '/home/someone/elsewhere/docs/b.md', '/home/someone/project'),
      [],
      'and the skill is settled, so it speaks once',
    );
  });

  test('the same pattern matches the path the call reports relative to the session', () => {
    const skill = writeSkill({ name: 'docs-guard', manifest: { write: ['docs/*.md'] } });
    assert.deepEqual(
      triggers.noteToolResult(sessionFor([skill]), 'write', 'docs/a.md', '/home/someone/elsewhere'),
      [{ name: 'docs-guard', path: skill.filePath }],
      'a relative path resolves against the session cwd and then matches by its own segments',
    );
  });

  test('`docs/*.md` is depth one and `docs/**/*.md` is one or more levels below it, never one rule for both', () => {
    const flat = writeSkill({ name: 'docs-flat', manifest: { write: ['docs/*.md'] } });
    const deep = writeSkill({ name: 'docs-deep', manifest: { write: ['docs/**/*.md'] } });
    assert.deepEqual(
      triggers.noteToolResult(sessionFor([flat]), 'write', '/home/someone/elsewhere/docs/deep/a.md', '/home/someone/project'),
      [],
      '`*` stays inside one segment, so a nested file is not depth one',
    );
    assert.deepEqual(
      triggers.noteToolResult(sessionFor([deep]), 'write', '/home/someone/elsewhere/docs/deep/a.md', '/home/someone/project').map((hit) => hit.name),
      ['docs-deep'],
      '`**` spans the extra segment',
    );
    assert.deepEqual(
      triggers.noteToolResult(sessionFor([deep]), 'write', '/home/someone/elsewhere/docs/a.md', '/home/someone/project'),
      [],
      'and the slashes around `**` still need a segment, so a depth-one file is the flat rule\'s business',
    );
  });

  test('a dot-folder pattern matches an absolute path in another repository', () => {
    const skill = writeSkill({ name: 'ci-guard', manifest: { write: ['.github/workflows/**'] } });
    assert.deepEqual(
      triggers.noteToolResult(sessionFor([skill]), 'write', '/home/someone/other-repo/.github/workflows/ci.yml', '/home/someone/project').map((hit) => hit.name),
      ['ci-guard'],
      'a checkout this session never entered is still its own segments of the path',
    );
  });

  test('a match falls on a segment boundary, never inside a longer segment', () => {
    const skill = writeSkill({ name: 'docs-guard', manifest: { write: ['docs/*.md'] } });
    assert.deepEqual(
      triggers.noteToolResult(sessionFor([skill]), 'write', '/home/someone/elsewhere/mydocs/a.md', '/home/someone/project'),
      [],
      '`docs` is a whole segment, so `mydocs` is another folder',
    );
    assert.deepEqual(
      triggers.noteToolResult(sessionFor([skill]), 'write', 'mydocs/a.md', '/home/someone/elsewhere'),
      [],
      'the same boundary, on the cwd-relative form',
    );
  });

  test('the previous matches survive: a folder at any depth, a bare name anywhere, one segment only', () => {
    const skill = writeSkill({ name: 'pins', manifest: { write: ['**/auth/**', 'login.*', 'src/*.ts'] } });
    const matched = (inputPath) => triggers.noteToolResult(sessionFor([skill]), 'write', inputPath, '/home/someone/project').length;
    assert.equal(matched('packages/api/src/auth/x.ts'), 1, '`**/auth/**` is that folder wherever it is');
    assert.equal(matched('src/pages/login.tsx'), 1, '`login.*` is that file name anywhere');
    assert.equal(matched('src/deep/x.ts'), 0, '`src/*.ts` stays inside one segment');
  });

  test('a pattern written with `..` still fits the session relative form', () => {
    const skill = writeSkill({ name: 'up-guard', manifest: { write: [{ match: ['../docs/*.md'], when: 'before' }] } });
    assert.deepEqual(
      triggers.noteToolCall(sessionFor([skill]), 'write', '../docs/a.md', '/x/repo'),
      [{ name: 'up-guard', path: skill.filePath }],
      'a parent-relative guard keeps working exactly as it did before the suffix rule',
    );
  });

  test('a bare name and an absolute pattern both fit once the path is resolved', () => {
    for (const [pattern, input, cwd] of [
      ['README.md', '/x/docs/README.md', '/elsewhere'],
      ['README.md', '/x/docs/README.md', '/x/docs'],
      ['/x/docs/*.md', '../docs/sub/../a.md', '/x/repo'],
    ]) {
      const skill = writeSkill({ name: 'norm-guard', manifest: { write: [{ match: [pattern], when: 'before' }] } });
      assert.deepEqual(
        triggers.noteToolCall(sessionFor([skill]), 'write', input, cwd),
        [{ name: 'norm-guard', path: skill.filePath }],
        `${pattern} fits ${input} from ${cwd}`,
      );
    }
  });
  test('empty and absent paths neither trigger nor settle a rule that would match anything', () => {
    const skill = writeSkill({ name: 'all-paths', manifest: { write: [{ match: ['**'], when: 'before' }, '**'] } });
    const session = sessionFor([skill]);
    for (const input of ['', undefined]) {
      assert.deepEqual(triggers.noteToolCall(session, 'write', input, '/repo'), []);
      assert.deepEqual(triggers.noteToolResult(session, 'write', input, '/repo'), []);
    }
    assert.deepEqual(
      triggers.noteToolCall(session, 'write', '/repo/a.md', '/repo').map((hit) => hit.name),
      ['all-paths'],
      'an empty input settles nothing, so the real path still gets its one reminder',
    );
  });

  test('a deep suffix matches more than one intermediate directory', () => {
    const skill = writeSkill({ name: 'deep-docs', manifest: { write: ['docs/**/*.md'] } });
    assert.deepEqual(
      triggers.noteToolResult(sessionFor([skill]), 'write', '/x/vendor/docs/a/b/c.md', '/repo').map((hit) => hit.name),
      ['deep-docs'],
      '`**` spans every directory between the folder and the file',
    );
  });
});

describe('at most once per session, and never after the read (S5, S6)', () => {
  test('a reminder fires once and the skill is never matched again', () => {
    const skill = writeSkill({ name: 'branch-pr', manifest: { bash: ['gh pr create'], prompt: ['pr'] } });
    const session = sessionFor([skill]);
    assert.equal(triggers.noteBashCommand(session, 'gh pr create').length, 1);
    assert.deepEqual(triggers.noteBashCommand(session, 'gh pr create'), []);
    assert.deepEqual(triggers.notePrompt(session, 'pr please'), []);
  });

  test('a session that read that SKILL.md gets no reminder for it', () => {
    const skill = writeSkill({ name: 'branch-pr', manifest: { bash: ['gh pr create'], prompt: ['pr'] } });
    const unrelated = sessionFor([skill]);
    triggers.noteSkillRead(unrelated, path.join(scratch, 'unrelated.md'), scratch);
    assert.equal(triggers.noteBashCommand(unrelated, 'gh pr create').length, 1, 'a read of another path silences nothing');
    const read = sessionFor([skill]);
    triggers.noteSkillRead(read, skill.filePath, scratch);
    assert.deepEqual(triggers.noteBashCommand(read, 'gh pr create'), [], 'the read silences the bash trigger');
    assert.deepEqual(triggers.notePrompt(read, 'pr please'), [], 'and the prompt trigger');
  });

  test('a session reads each skill manifest once, not once per run', () => {
    const skill = writeSkill({ name: 'branch-pr', manifest: { bash: ['gh pr create'] } });
    const session = triggers.createTriggerSession();
    let reads = 0;
    const readManifest = (file) => { reads += 1; return triggers.readManifestDefault(file); };
    triggers.setSkills(session, [skill], { readManifest });
    triggers.setSkills(session, [skill], { readManifest });
    triggers.setSkills(session, [skill], { readManifest });
    assert.equal(reads, 1);
  });

  test('a skill with no manifest at all is judged once, not once per run', () => {
    const skill = writeSkill({ name: 'no-hooks' });
    fs.rmSync(path.join(skill.baseDir, 'hooks'), { recursive: true, force: true });
    const session = triggers.createTriggerSession();
    let attempts = 0;
    const readManifest = (file) => { attempts += 1; return triggers.readManifestDefault(file); };
    triggers.setSkills(session, [skill], { readManifest });
    triggers.setSkills(session, [skill], { readManifest });
    assert.equal(attempts, 1, 'a missing manifest is not looked for again on the next run');
  });

  test('only a small regular file is read: a directory or an oversized manifest contributes nothing', () => {
    const asDirectory = writeSkill({ name: 'dir-manifest' });
    fs.mkdirSync(path.join(asDirectory.baseDir, 'hooks', 'triggers.json'));
    const oversized = writeSkill({ name: 'fat', manifest: JSON.stringify({ bash: ['x'.repeat(20000)] }) });
    const good = writeSkill({ name: 'branch', manifest: { bash: ['git branch'] } });
    const session = sessionFor([asDirectory, oversized, good]);
    assert.deepEqual(triggers.noteBashCommand(session, 'git branch').map((hit) => hit.name), ['branch']);
    assert.deepEqual(triggers.noteBashCommand(session, 'x'.repeat(20000)), [], 'the oversized manifest was never read');
  });

  test('the reader decides on ONE descriptor: a directory, a big document and one byte past the cap are refused', () => {
    // The check and the read are the same open descriptor, so no pathname can be swapped or grown
    // between them: `fstat` answers for the inode actually read, and the read stops one byte past
    // the cap instead of trusting the size it saw.
    const asDirectory = writeSkill({ name: 'dir-reader' });
    const directory = path.join(asDirectory.baseDir, 'hooks', 'triggers.json');
    fs.mkdirSync(directory);
    assert.equal(triggers.readManifestDefault(directory), null, 'a directory is not a manifest');

    const exact = writeSkill({ name: 'edge' });
    const edge = path.join(exact.baseDir, 'hooks', 'triggers.json');
    const body = '{"bash":["git branch"]}';
    fs.writeFileSync(edge, body + ' '.repeat(16384 - body.length));
    assert.match(triggers.readManifestDefault(edge) || '', /git branch/, 'exactly 16 KiB is read');

    const over = writeSkill({ name: 'over' });
    const overFile = path.join(over.baseDir, 'hooks', 'triggers.json');
    fs.writeFileSync(overFile, body + ' '.repeat(16384 - body.length + 1));
    assert.equal(triggers.readManifestDefault(overFile), null, 'one byte past the cap is refused');

    const good = writeSkill({ name: 'ok-reader', manifest: { bash: ['git branch'] } });
    assert.match(triggers.readManifestDefault(path.join(good.baseDir, 'hooks', 'triggers.json')) || '', /git branch/);
  });

  test('an input starting with /skill:<name> counts as read', () => {
    const skill = writeSkill({ name: 'branch-pr', manifest: { bash: ['gh pr create'], prompt: ['pr'] } });
    const session = sessionFor([skill]);
    triggers.noteUserInput(session, '/skill:branch-pr open a pull request');
    assert.deepEqual(triggers.noteBashCommand(session, 'gh pr create'), [], 'the invocation settles the skill');
    assert.deepEqual(triggers.notePrompt(session, 'pr please'), [], 'and its prompt trigger too');
  });

  test('a home-relative read of SKILL.md counts as read', () => {
    // The host expands `~` before a tool sees a path, so this fixture lives under the real home
    // directory for the length of the case and is removed in the same breath. Nothing is written
    // inside the repository.
    const home = fs.mkdtempSync(path.join(os.homedir(), '.odd-skill-triggers-'));
    try {
      const baseDir = path.join(home, 'branch');
      fs.mkdirSync(path.join(baseDir, 'hooks'), { recursive: true });
      fs.writeFileSync(path.join(baseDir, 'SKILL.md'), '# branch\n');
      fs.writeFileSync(path.join(baseDir, 'hooks', 'triggers.json'), JSON.stringify({ bash: ['git branch'] }));
      const skill = { name: 'branch', filePath: path.join(baseDir, 'SKILL.md'), baseDir };
      const session = triggers.createTriggerSession();
      triggers.setSkills(session, [skill]);
      triggers.noteSkillRead(session, `~/${path.relative(os.homedir(), skill.filePath)}`, os.homedir());
      assert.deepEqual(triggers.noteBashCommand(session, 'git branch'), []);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('the wiring (S4, S7)', () => {
  const savedShellApi = globalThis[SHELL_SLOT];

  /** The extension loaded with `Skills+` On or Off and a host recorder in place of `pi.sendMessage`. */
  async function loadWithSkills(enabled, steered) {
    const shellApi = defaultShellApi();
    shellApi.api.createStore = () => ({
      get: (key, fallback) => (key === 'modules' ? { codegraph: false, worktrees: false, skills: enabled } : fallback),
      set: () => {},
      delete: () => {},
    });
    globalThis[SHELL_SLOT] = shellApi.api;
    try {
      return await loadExtension({ sendMessage: (message, options) => { steered.push([message, options]); } });
    } finally {
      if (savedShellApi === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = savedShellApi;
    }
  }

  /** Fires one host event on every handler the extension registered for it. */
  async function fire(loaded, event, payload, ctx) {
    for (const [name, handler] of loaded.hooks) {
      if (name === event) await handler(payload, ctx);
    }
  }

  /** Fires one host event and returns what each handler answered, in registration order. */
  async function fireReturning(loaded, event, payload, ctx) {
    const answers = [];
    for (const [name, handler] of loaded.hooks) {
      if (name === event) answers.push(await handler(payload, ctx));
    }
    return answers;
  }

  const countsByEvent = (loaded) => loaded.hooks.reduce((counts, [name]) => {
    counts[name] = (counts[name] || 0) + 1;
    return counts;
  }, {});

  test('on: the reminder is one steer naming the skill and its exact SKILL.md path', async () => {
    const skill = writeSkill({ name: 'branch-pr', manifest: { bash: ['gh pr create'] } });
    const steered = [];
    const loaded = await loadWithSkills(true, steered);
    await fire(loaded, 'before_agent_start', { systemPromptOptions: { skills: [skill] } }, { cwd: scratch });
    await fire(loaded, 'tool_result', { toolName: 'bash', input: { command: 'gh pr create --draft' }, isError: false }, { cwd: scratch });
    assert.deepEqual(steered, [[
      { customType: 'odd-worktree.skill-trigger', display: true, content: reminder('branch-pr', skill.filePath) },
      { deliverAs: 'steer' },
    ]]);
  });

  test('two skills matched by one command are ONE steer naming both, never two messages (S4)', async () => {
    const chained = writeSkill({ name: 'chained-pr', manifest: { bash: ['gh pr create'] } });
    const branch = writeSkill({ name: 'branch-pr', manifest: { bash: ['gh pr create'] } });
    const steered = [];
    const loaded = await loadWithSkills(true, steered);
    const ctx = { cwd: scratch };
    await fire(loaded, 'before_agent_start', { systemPromptOptions: { skills: [chained, branch] } }, ctx);
    await fire(loaded, 'tool_result', { toolName: 'bash', input: { command: 'gh pr create --draft' }, isError: false }, ctx);
    assert.deepEqual(steered, [[
      { customType: 'odd-worktree.skill-trigger', display: true, content: remindersText(chained, branch) },
      { deliverAs: 'steer' },
    ]], 'one message naming both skills');
  });

  test('two skills matched by one prompt are ONE run message naming both (S4)', async () => {
    const deploy = writeSkill({ name: 'deploy', manifest: { prompt: ['deploy'] } });
    const release = writeSkill({ name: 'release', manifest: { prompt: ['deploy'] } });
    const steered = [];
    const loaded = await loadWithSkills(true, steered);
    const answers = await fireReturning(loaded, 'before_agent_start', {
      messageType: 'user', prompt: 'deploy now', systemPromptOptions: { skills: [deploy, release] },
    }, { cwd: scratch });
    const sent = answers.filter((answer) => answer && answer.message && answer.message.customType === 'odd-worktree.skill-trigger');
    assert.deepEqual(sent, [{
      message: { customType: 'odd-worktree.skill-trigger', display: true, content: remindersText(deploy, release) },
    }], 'one run message naming both skills');
    assert.deepEqual(steered, []);
  });

  test('a first prompt reminds through the run it starts, before any bash (S3, S4)', async () => {
    const skill = writeSkill({ name: 'deploy', manifest: { prompt: ['deploy'] } });
    const steered = [];
    const loaded = await loadWithSkills(true, steered);
    const answers = await fireReturning(loaded, 'before_agent_start', {
      messageType: 'user', prompt: 'deploy now', systemPromptOptions: { skills: [skill] },
    }, { cwd: scratch });
    const sent = answers.filter((answer) => answer && answer.message && answer.message.customType === 'odd-worktree.skill-trigger');
    assert.deepEqual(sent, [{
      message: { customType: 'odd-worktree.skill-trigger', display: true, content: reminder('deploy', skill.filePath) },
    }], 'the first prompt is judged by the run it starts, not by the input that preceded it');
    assert.deepEqual(steered, []);
  });

  test('a before trigger refuses the command once, then lets it through (S10)', async () => {
    const skill = writeSkill({ name: 'chained-pr', manifest: { bash: [{ match: ['gh pr create'], when: 'before' }] } });
    const steered = [];
    const loaded = await loadWithSkills(true, steered);
    const ctx = { cwd: scratch };
    await fire(loaded, 'before_agent_start', { systemPromptOptions: { skills: [skill] } }, ctx);
    const reasons = async () => (await fireReturning(loaded, 'tool_call', { toolName: 'bash', input: { command: 'gh pr create --draft' } }, ctx))
      .filter((answer) => answer && answer.block === true).map((answer) => answer.reason);
    assert.ok((await reasons()).includes(reminder('chained-pr', skill.filePath)), 'the reminder IS the refusal');
    assert.ok((await reasons()).includes(reminder('chained-pr', skill.filePath)) === false, 'the second attempt is not refused');
    assert.deepEqual(steered, [], 'a before match refuses, never steers');
  });

  test('a write rule rides the path: after steers, before refuses (S10, S11)', async () => {
    const after = writeSkill({ name: 'session-docs', manifest: { write: ['**/session/**'] } });
    const before = writeSkill({ name: 'auth-rules', manifest: { write: [{ match: ['**/auth/**'], when: 'before' }] } });
    const steered = [];
    const loaded = await loadWithSkills(true, steered);
    const ctx = { cwd: scratch };
    await fire(loaded, 'before_agent_start', { systemPromptOptions: { skills: [after, before] } }, ctx);
    const reasons = async (inputPath) => (await fireReturning(loaded, 'tool_call', { toolName: 'write', input: { path: inputPath } }, ctx))
      .filter((answer) => answer && answer.block === true).map((answer) => answer.reason);
    assert.deepEqual(await reasons('src/session/store.ts'), [], 'an after entry never refuses');
    assert.ok((await reasons('src/auth/login.ts')).includes(reminder('auth-rules', before.filePath)), 'a before entry refuses the write');
    await fire(loaded, 'tool_result', { toolName: 'write', input: { path: 'src/session/store.ts' }, isError: false }, ctx);
    assert.deepEqual(steered.map(([message]) => message.content), [reminder('session-docs', after.filePath)], 'the after entry reports it');
  });

  test('a skill that declares both moments still reminds ONCE, whichever matches first (S5)', async () => {
    const skill = writeSkill({ name: 'both', manifest: { write: [{ match: ['**/auth/**'], when: 'before' }, { match: ['**/auth/**'] }] } });
    const steered = [];
    const loaded = await loadWithSkills(true, steered);
    const ctx = { cwd: scratch };
    await fire(loaded, 'before_agent_start', { systemPromptOptions: { skills: [skill] } }, ctx);
    const blocked = (await fireReturning(loaded, 'tool_call', { toolName: 'write', input: { path: 'src/auth/x.ts' } }, ctx))
      .filter((answer) => answer && answer.block === true);
    assert.equal(blocked.length, 1, 'the before entry refuses once');
    await fire(loaded, 'tool_result', { toolName: 'write', input: { path: 'src/auth/x.ts' }, isError: false }, ctx);
    assert.deepEqual(steered, [], 'and the after entry cannot repeat it: one reminder per skill');
  });
  test('a later prompt reminds through its own run, never as a steer from input (S3, S4)', async () => {
    const skill = writeSkill({ name: 'deploy', manifest: { prompt: ['deploy'] } });
    const steered = [];
    const loaded = await loadWithSkills(true, steered);
    const ctx = { cwd: scratch };
    const first = await fireReturning(loaded, 'before_agent_start', {
      messageType: 'user', prompt: 'fix the tests', systemPromptOptions: { skills: [skill] },
    }, ctx);
    assert.equal(first.filter((answer) => answer && answer.message && answer.message.customType === 'odd-worktree.skill-trigger').length, 0, 'a nonmatching prompt reminds nothing');
    await fire(loaded, 'input', { text: 'DEPLOY NOW', source: 'interactive' }, ctx);
    assert.deepEqual(steered, [], 'an input never consumes a prompt match as a steer');
    const second = await fireReturning(loaded, 'before_agent_start', {
      messageType: 'user', prompt: 'DEPLOY NOW', systemPromptOptions: { skills: [skill] },
    }, ctx);
    const sent = second.filter((answer) => answer && answer.message && answer.message.customType === 'odd-worktree.skill-trigger');
    assert.deepEqual(sent.map((answer) => answer.message.content), [reminder('deploy', skill.filePath)], 'the later prompt rides out on the run it starts');
  });

  test('a command that ran and failed still matches its trigger (S3)', async () => {
    const skill = writeSkill({ name: 'branch', manifest: { bash: ['git branch'] } });
    const steered = [];
    const loaded = await loadWithSkills(true, steered);
    const ctx = { cwd: scratch };
    await fire(loaded, 'before_agent_start', { systemPromptOptions: { skills: [skill] } }, ctx);
    await fire(loaded, 'tool_result', { toolName: 'bash', input: { command: 'git BRANCH --not-an-option' }, isError: true }, ctx);
    assert.deepEqual(steered.map(([message]) => message.content), [reminder('branch', skill.filePath)]);
  });

  test('a before path rule refuses a write in another checkout, whatever the session cwd (S11)', async () => {
    const skill = writeSkill({ name: 'docs-guard', manifest: { write: [{ match: ['docs/*.md'], when: 'before' }] } });
    const steered = [];
    const loaded = await loadWithSkills(true, steered);
    await fire(loaded, 'before_agent_start', { systemPromptOptions: { skills: [skill] } }, { cwd: scratch });
    const reasons = (await fireReturning(loaded, 'tool_call', { toolName: 'write', input: { path: '/home/someone/other-checkout/docs/a.md' } }, { cwd: '/unrelated/cwd' }))
      .filter((answer) => answer && answer.block === true).map((answer) => answer.reason);
    assert.deepEqual(reasons, [reminder('docs-guard', skill.filePath)], 'the reminder IS the refusal, from another checkout and another cwd');
    assert.deepEqual(steered, [], 'a before match refuses, never steers');
  });

  test('a malformed manifest contributes nothing and vetoes no event (S8)', async () => {
    const broken = writeSkill({ name: 'broken', manifest: '{"bash": [' });
    const skill = writeSkill({ name: 'branch', manifest: { bash: ['git branch'] } });
    const steered = [];
    const loaded = await loadWithSkills(true, steered);
    const ctx = { cwd: scratch };
    await fire(loaded, 'before_agent_start', { systemPromptOptions: { skills: [broken, skill] } }, ctx);
    await fire(loaded, 'tool_result', { toolName: 'bash', input: { command: 'git branch' }, isError: false }, ctx);
    assert.deepEqual(steered.map(([message]) => message.content), [reminder('branch', skill.filePath)]);
  });

  test('off (the default): nothing is registered, no manifest is read and no message is sent', async () => {
    const skill = writeSkill({ name: 'branch-pr', manifest: { bash: ['gh pr create'], prompt: ['pr'] } });
    const on = countsByEvent(await loadWithSkills(true, []));
    const offSteered = [];
    const off = await loadWithSkills(false, offSteered);
    assert.deepEqual(
      {
        before_agent_start: (on.before_agent_start || 0) - (countsByEvent(off).before_agent_start || 0),
        tool_result: (on.tool_result || 0) - (countsByEvent(off).tool_result || 0),
        input: (on.input || 0) - (countsByEvent(off).input || 0),
        tool_call: (on.tool_call || 0) - (countsByEvent(off).tool_call || 0),
      },
      // S4 (T10b): ONE observation per event, and it is the group's. The handlers themselves live in
      // `extensions/skills.ts` now and arrive as pieces on the core's channel, so the host sees one
      // registration per event when `Skills+` is on — the same four the feature always added, and the
      // two skill-read rules ride the `tool_call` one instead of registering two more.
      { before_agent_start: 1, tool_result: 1, input: 1, tool_call: 1 },
      'the observations the feature adds and nothing else',
    );
    await fire(off, 'before_agent_start', { systemPromptOptions: { skills: [skill] } }, { cwd: scratch });
    await fire(off, 'tool_result', { toolName: 'bash', input: { command: 'gh pr create' }, isError: false }, { cwd: scratch });
    await fire(off, 'tool_result', { toolName: 'read', input: { path: skill.filePath }, isError: false }, { cwd: scratch });
    await fire(off, 'input', { text: 'pr please' }, { cwd: scratch });
    assert.deepEqual(offSteered, []);
  });
});
