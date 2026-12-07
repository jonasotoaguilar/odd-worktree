'use strict';
// T10 (S8, S13 — video-generation): the closed catalog, the `videoGeneration` settings block and
// the effective-option/preflight contract the two tools and `/video-generation` build against.
//
// Contract under test:
// - The catalog is FOUR sections in a fixed order — video, tts, music, engine — each with its
//   options in a fixed order. Every option is `{id, label, kind: 'local'|'api', service?}` and the
//   local `synth` is the one option that needs no install and no key (`alwaysReady`). The catalog
//   and its lookups are frozen: there is no runtime registration, so a later task cannot widen
//   what `/video-generation` offers.
// - The block is one namespaced key, `videoGeneration`, inside Pi's own settings documents: global
//   at `<agent dir>/settings.json`, project at `<cwd>/.pi/settings.json` only while Pi reports the
//   project trusted. Reading asks the host view (`pi.getSettings()`) first and the two documents
//   second, project over global. No environment variable supplies a value.
// - One key per section, and its value must be an option id OF THAT SECTION: `video: 'piper'` is
//   refused, because a wrong value is not a downgrade, it is a refusal.
// - A write replaces ONE value span and copies every other byte through — neighbouring keys,
//   unknown block keys, indentation, line endings and key ORDER — and lands through a
//   same-directory temporary file renamed into place. A symlinked project target is refused with
//   nothing written.
// - `effectiveOption` is the stored choice, project over global, or `undefined`.
// - `preflight` reads state only. A stored choice that is not ready is NEVER replaced by another
//   option: the section reports that option's state and ONE fixed remedy sentence naming the
//   section and `/video-generation`. With no stored choice the first ready option in catalog order
//   becomes the choice and is written as the GLOBAL default exactly once, and only when something
//   is ready; with none ready nothing is written and the state is `unconfigured`.
//
// Every fixture lives in a scratch OS temp directory outside the worktree and is removed here.

const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { WorkspaceError } = require('../../lib/video-generation/errors.ts');
const sections = require('../../lib/video-generation/sections.ts');
const settings = require('../../lib/video-generation/settings.ts');
const resolve = require('../../lib/video-generation/resolve.ts');

const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-settings-')));
  scratch.push(dir);
  return dir;
}

after(() => {
  for (const dir of scratch) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // The OS temp directory owns what it will not remove.
    }
  }
});

/** One agent directory and one trusted project, each with its own settings document. */
function settingsFixture() {
  const root = scratchDir();
  const agent = path.join(root, 'agent');
  const cwd = path.join(root, 'project');
  fs.mkdirSync(agent, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  return {
    root,
    agent,
    cwd,
    env: { PI_CODING_AGENT_DIR: agent },
    trusted: { cwd, isProjectTrusted: () => true },
    untrusted: { cwd, isProjectTrusted: () => false },
    globalFile: path.join(agent, 'settings.json'),
    projectFile: path.join(cwd, '.pi', 'settings.json'),
  };
}

function writeDocument(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

function readDocument(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readText(file) {
  return fs.readFileSync(file, 'utf8');
}

/** One fixed sentence, one code: the refusal shape every video-generation module shares. */
function refuses(call, message, code) {
  assert.throws(call, (error) => {
    assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error && error.name}`);
    assert.equal(error.message, message);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

const SECTION_INVALID = 'A video generation section is one of video, tts, music and engine.';
const INVALID_KEY = 'That key is not one of the video generation sections.';
const INVALID_VALUE = 'That value is not an option of that video generation section.';
const UNTRUSTED = 'The project video settings document is used only when Pi trusts this project.';
const SYMLINK_REFUSED =
  'The project video settings path resolves outside the project, so it was not written.';
const WRITE_FAILED =
  'The video settings document could not be written; the previous document is unchanged.';

function option(sectionId, optionId) {
  const found = sections.optionsOf(sectionId).find((entry) => entry.id === optionId);
  assert.ok(found, `${sectionId}/${optionId} is not in the catalog`);
  return found;
}

/** A probe that answers the given states and records the option ids it was asked about. */
function probeFrom(states) {
  const calls = [];
  const probe = (optionId) => {
    calls.push(optionId);
    return Object.prototype.hasOwnProperty.call(states, optionId) ? states[optionId] : 'unconfigured';
  };
  probe.calls = calls;
  return probe;
}

const ALL_UNCONFIGURED = probeFrom({});

/** Records every global default preflight asks to write. */
function defaultWriter() {
  const calls = [];
  const writeDefault = (entry) => {
    calls.push(entry);
  };
  writeDefault.calls = calls;
  return writeDefault;
}

describe('the closed catalog', () => {
  test('four sections in the fixed order, each option in its fixed order', () => {
    assert.deepEqual(sections.sectionIds, ['video', 'tts', 'music', 'engine']);
    assert.deepEqual(
      sections.optionsOf('video').map((entry) => entry.id),
      ['pexels', 'pixabay', 'wan21-t2v-1.3b-q4', 'wan22-ti2v-5b-q3', 'wan22-ti2v-5b-q4', 'wan22-ti2v-5b-q8'],
    );
    assert.deepEqual(
      sections.optionsOf('tts').map((entry) => entry.id),
      ['piper', 'azure', 'elevenlabs', 'google'],
    );
    assert.deepEqual(
      sections.optionsOf('music').map((entry) => entry.id),
      ['freesound', 'synth'],
    );
    assert.deepEqual(
      sections.optionsOf('engine').map((entry) => entry.id),
      ['ffmpeg', 'hyperframes'],
    );
  });

  test('every option states its id, label and kind, and an API option names its service', () => {
    assert.deepEqual(option('video', 'pexels'), {
      id: 'pexels',
      label: 'Pexels',
      kind: 'api',
      service: 'pexels',
    });
    assert.deepEqual(option('video', 'pixabay'), {
      id: 'pixabay',
      label: 'Pixabay',
      kind: 'api',
      service: 'pixabay',
    });
    // T6 (S9, L8): the four local Wan entries are options of the `video` section, in pool order, each
    // with the entry id as its option id and a label that names the family and the quantization.
    for (const [id, label] of [
      ['wan21-t2v-1.3b-q4', 'Wan 2.1 1.3B · Q4_K_M'],
      ['wan22-ti2v-5b-q3', 'Wan 2.2 5B · Q3_K_S'],
      ['wan22-ti2v-5b-q4', 'Wan 2.2 5B · Q4_K_M'],
      ['wan22-ti2v-5b-q8', 'Wan 2.2 5B · Q8_0'],
    ]) {
      assert.deepEqual(option('video', id), { id, label, kind: 'local' });
    }
    assert.deepEqual(option('tts', 'piper'), { id: 'piper', label: 'Piper', kind: 'local' });
    assert.deepEqual(option('tts', 'azure'), {
      id: 'azure',
      label: 'Azure',
      kind: 'api',
      service: 'azure',
    });
    assert.deepEqual(option('tts', 'elevenlabs'), {
      id: 'elevenlabs',
      label: 'ElevenLabs',
      kind: 'api',
      service: 'elevenlabs',
    });
    assert.deepEqual(option('music', 'freesound'), {
      id: 'freesound',
      label: 'Freesound',
      kind: 'api',
      service: 'freesound',
    });
    assert.deepEqual(option('engine', 'ffmpeg'), {
      id: 'ffmpeg',
      label: 'ffmpeg',
      kind: 'local',
    });
    assert.deepEqual(option('engine', 'hyperframes'), {
      id: 'hyperframes',
      label: 'HyperFrames',
      kind: 'local',
    });
    for (const section of sections.SECTIONS) {
      for (const entry of section.options) {
        assert.ok(entry.kind === 'local' || entry.kind === 'api', `${entry.id} has no kind`);
        if (entry.kind === 'api') assert.equal(typeof entry.service, 'string', `${entry.id} has no service`);
        if (entry.kind === 'local') assert.equal('service' in entry, false, `${entry.id} names a service`);
      }
    }
  });

  test('the local synth needs no install and no key, and no other option claims that', () => {
    assert.equal(option('music', 'synth').kind, 'local');
    assert.equal(option('music', 'synth').alwaysReady, true);
    for (const section of sections.SECTIONS) {
      for (const entry of section.options) {
        if (entry.id === 'synth') continue;
        assert.equal('alwaysReady' in entry, false, `${entry.id} claims to be always ready`);
      }
    }
  });

  test('the catalog and its lookups are frozen, with no runtime registration', () => {
    assert.deepEqual(Object.keys(sections).sort(), ['SECTIONS', 'isOption', 'optionsOf', 'sectionIds']);
    assert.equal(Object.isFrozen(sections.SECTIONS), true);
    assert.equal(Object.isFrozen(sections.sectionIds), true);
    for (const section of sections.SECTIONS) {
      assert.equal(Object.isFrozen(section), true);
      assert.equal(Object.isFrozen(section.options), true);
      for (const entry of section.options) assert.equal(Object.isFrozen(entry), true);
    }
    assert.throws(() => {
      sections.SECTIONS.push({ id: 'image', label: 'Image', options: [] });
    }, TypeError);
    assert.throws(() => {
      sections.optionsOf('video').push({ id: 'youtube', label: 'YouTube', kind: 'api' });
    }, TypeError);
    assert.throws(() => {
      sections.optionsOf('video')[0].id = 'youtube';
    }, TypeError);
    assert.deepEqual(sections.optionsOf('video').map((entry) => entry.id), [
      'pexels', 'pixabay', 'wan21-t2v-1.3b-q4', 'wan22-ti2v-5b-q3', 'wan22-ti2v-5b-q4', 'wan22-ti2v-5b-q8',
    ]);
  });

  test('a section outside the catalog is refused with one sentence', () => {
    refuses(() => sections.optionsOf('image'), SECTION_INVALID, 'section_invalid');
    refuses(() => sections.optionsOf(undefined), SECTION_INVALID, 'section_invalid');
  });

  test('isOption answers only for an option of that section', () => {
    assert.equal(sections.isOption('video', 'pexels'), true);
    assert.equal(sections.isOption('video', 'piper'), false);
    assert.equal(sections.isOption('tts', 'pexels'), false);
    assert.equal(sections.isOption('video', 'PEXELS'), false);
    assert.equal(sections.isOption('video', ''), false);
    assert.equal(sections.isOption('video', 42), false);
    assert.equal(sections.isOption('image', 'pexels'), false);
  });
});

describe('the videoGeneration settings block', () => {
  test('one key per section and no other key', () => {
    assert.equal(settings.NAMESPACE, 'videoGeneration');
    assert.deepEqual(settings.SETTING_KEYS, ['video', 'tts', 'music', 'engine']);
    assert.deepEqual(settings.SETTING_KEYS, sections.sectionIds);
  });

  test('the global document is the agent settings file, the project document under .pi', () => {
    const fixture = settingsFixture();
    assert.equal(
      settings.documentPath({ document: 'global', env: fixture.env }),
      path.join(fixture.agent, 'settings.json'),
    );
    assert.equal(
      settings.documentPath({ document: 'project', ctx: fixture.trusted, env: fixture.env }),
      path.join(fixture.cwd, '.pi', 'settings.json'),
    );
    assert.equal(
      settings.documentPath({ document: 'global', env: {} }),
      path.join(os.homedir(), '.pi', 'agent', 'settings.json'),
    );
  });

  test('every option of a section is an accepted value of that key', () => {
    for (const sectionId of sections.sectionIds) {
      for (const entry of sections.optionsOf(sectionId)) {
        const fixture = settingsFixture();
        const result = settings.writeVideoSetting({
          document: 'global',
          key: sectionId,
          value: entry.id,
          env: fixture.env,
        });
        assert.deepEqual(result, {
          document: 'global',
          path: fixture.globalFile,
          key: sectionId,
          value: entry.id,
        });
        assert.deepEqual(readDocument(fixture.globalFile), {
          [settings.NAMESPACE]: { [sectionId]: entry.id },
        });
      }
    }
  });

  test('an option of another section, an unknown option and an unknown key are refused', () => {
    const fixture = settingsFixture();
    writeText(fixture.globalFile, '{\n  "theme": "dark"\n}\n');
    const before = readText(fixture.globalFile);

    refuses(
      () =>
        settings.writeVideoSetting({
          document: 'global',
          key: 'video',
          value: 'piper',
          env: fixture.env,
        }),
      INVALID_VALUE,
      'invalid_value',
    );
    refuses(
      () =>
        settings.writeVideoSetting({
          document: 'global',
          key: 'tts',
          value: 'youtube',
          env: fixture.env,
        }),
      INVALID_VALUE,
      'invalid_value',
    );
    refuses(
      () =>
        settings.writeVideoSetting({
          document: 'global',
          key: 'image',
          value: 'pexels',
          env: fixture.env,
        }),
      INVALID_KEY,
      'invalid_key',
    );
    refuses(
      () =>
        settings.writeVideoSetting({ document: 'elsewhere', key: 'video', value: 'pexels', env: fixture.env }),
      'The video settings target must be `global` or `project`.',
      'invalid_document',
    );
    assert.equal(readText(fixture.globalFile), before);
  });

  test('project over global, and the project document is read only while trusted', () => {
    const fixture = settingsFixture();
    writeDocument(fixture.globalFile, {
      theme: 'dark',
      [settings.NAMESPACE]: { video: 'pexels', tts: 'piper', music: 'freesound', engine: 'ffmpeg' },
    });
    writeDocument(fixture.projectFile, { [settings.NAMESPACE]: { tts: 'azure', engine: 'hyperframes' } });

    assert.deepEqual(settings.readVideoSettings({ ctx: fixture.trusted, env: fixture.env }), {
      video: 'pexels',
      tts: 'azure',
      music: 'freesound',
      engine: 'hyperframes',
    });
    assert.deepEqual(settings.readVideoSettings({ ctx: fixture.untrusted, env: fixture.env }), {
      video: 'pexels',
      tts: 'piper',
      music: 'freesound',
      engine: 'ffmpeg',
    });
  });

  test('a stored value that is not an option of its section is ignored, not guessed at', () => {
    const fixture = settingsFixture();
    writeDocument(fixture.globalFile, {
      [settings.NAMESPACE]: { video: 'piper', tts: 'azure', music: 7, engine: null, extra: 'ffmpeg' },
    });
    assert.deepEqual(settings.readVideoSettings({ ctx: fixture.untrusted, env: fixture.env }), {
      tts: 'azure',
    });
  });

  test('the host settings view is read first, and a throwing view falls back to the documents', () => {
    const fixture = settingsFixture();
    writeDocument(fixture.globalFile, { [settings.NAMESPACE]: { tts: 'piper' } });
    const pi = {
      getSettings: () => ({ [settings.NAMESPACE]: { tts: 'elevenlabs', video: 'pixabay', future: 1 } }),
    };
    assert.deepEqual(settings.readVideoSettings({ pi, ctx: fixture.untrusted, env: fixture.env }), {
      tts: 'elevenlabs',
      video: 'pixabay',
    });

    const throwing = {
      getSettings() {
        throw new Error('host settings unavailable');
      },
    };
    assert.deepEqual(settings.readVideoSettings({ pi: throwing, ctx: fixture.untrusted, env: fixture.env }), {
      tts: 'piper',
    });

    // The host view IS Pi's resolved truth: when it holds no block, the documents are not re-read.
    const withoutBlock = { getSettings: () => ({ theme: 'dark' }) };
    assert.deepEqual(settings.readVideoSettings({ pi: withoutBlock, ctx: fixture.untrusted, env: fixture.env }), {});
  });

  test('a malformed document is a refusal, not an empty block', () => {
    const fixture = settingsFixture();
    writeText(fixture.globalFile, '{\n  "videoGeneration": {"tts": "piper",}\n}\n');
    refuses(
      () => settings.readVideoSettings({ ctx: fixture.untrusted, env: fixture.env }),
      'The video settings document is not a JSON object.',
      'invalid_file',
    );
  });

  test('a write changes one value span and copies every other byte through, key order included', () => {
    const fixture = settingsFixture();
    const before = [
      '{',
      '  "theme": "dark",',
      '  "packages": ["one", "two"],',
      '  "videoGeneration": {',
      '    "video": "pexels",',
      '    "tts": "piper",',
      '    "engine": "ffmpeg"',
      '  },',
      '  "z": 1',
      '}',
      '',
    ].join('\n');
    writeText(fixture.globalFile, before);

    settings.writeVideoSetting({ document: 'global', key: 'tts', value: 'azure', env: fixture.env });

    const expected = before.replace('"tts": "piper"', '"tts": "azure"');
    assert.equal(readText(fixture.globalFile), expected);
    assert.deepEqual(fs.readdirSync(fixture.agent), ['settings.json']);
  });

  test('a new key is inserted in the block\'s own style and a new block in the document\'s', () => {
    const fixture = settingsFixture();
    writeText(fixture.globalFile, '{\r\n\t"theme": "dark",\r\n\t"videoGeneration": {\r\n\t\t"tts": "piper"\r\n\t}\r\n}\r\n');
    settings.writeVideoSetting({ document: 'global', key: 'engine', value: 'ffmpeg', env: fixture.env });
    assert.equal(
      readText(fixture.globalFile),
      '{\r\n\t"theme": "dark",\r\n\t"videoGeneration": {\r\n\t\t"tts": "piper",\r\n\t\t"engine": "ffmpeg"\r\n\t}\r\n}\r\n',
    );

    writeText(fixture.globalFile, '{\n  "theme": "dark"\n}\n');
    settings.writeVideoSetting({ document: 'global', key: 'video', value: 'pixabay', env: fixture.env });
    assert.equal(
      readText(fixture.globalFile),
      '{\n  "theme": "dark",\n  "videoGeneration": {"video": "pixabay"}\n}\n',
    );

    const empty = settingsFixture();
    settings.writeVideoSetting({ document: 'global', key: 'music', value: 'synth', env: empty.env });
    assert.equal(
      readText(empty.globalFile),
      '{\n  "videoGeneration": {\n    "music": "synth"\n  }\n}\n',
    );
  });

  test('an ambiguous document is refused instead of guessed at', () => {
    const fixture = settingsFixture();
    const duplicates = [
      // the key being written appears twice: which of them is "the" value is ambiguous
      '{\n  "videoGeneration": {"tts": "piper", "tts": "azure"}\n}\n',
      // the block itself appears twice
      '{\n  "videoGeneration": {"tts": "piper"},\n  "videoGeneration": {"music": "synth"}\n}\n',
      // the block is not an object
      '{\n  "videoGeneration": ["tts", "piper"]\n}\n',
    ];
    for (const ambiguous of duplicates) {
      writeText(fixture.globalFile, ambiguous);
      refuses(
        () => settings.writeVideoSetting({ document: 'global', key: 'tts', value: 'piper', env: fixture.env }),
        WRITE_FAILED,
        'write_failed',
      );
      assert.equal(readText(fixture.globalFile), ambiguous);
    }

    const malformed = '{\n  "videoGeneration": {"tts": "piper",}\n}\n';
    writeText(fixture.globalFile, malformed);
    refuses(
      () => settings.writeVideoSetting({ document: 'global', key: 'tts', value: 'azure', env: fixture.env }),
      WRITE_FAILED,
      'write_failed',
    );
    assert.equal(readText(fixture.globalFile), malformed);
  });

  test('a failed rename leaves the previous document and no temporary file', () => {
    const fixture = settingsFixture();
    const before = '{\n  "videoGeneration": {\n    "tts": "piper"\n  }\n}\n';
    writeText(fixture.globalFile, before);
    const failingFs = {
      ...fs,
      renameSync() {
        const error: any = new Error('injected rename failure');
        error.code = 'EIO';
        throw error;
      },
    };
    refuses(
      () =>
        settings.writeVideoSetting({
          document: 'global',
          key: 'tts',
          value: 'azure',
          env: fixture.env,
          fs: failingFs,
        }),
      WRITE_FAILED,
      'write_failed',
    );
    assert.equal(readText(fixture.globalFile), before);
    assert.deepEqual(
      fs.readdirSync(fixture.agent).filter((name) => name.endsWith('.tmp')),
      [],
    );
  });

  test('an untrusted project write is refused and creates nothing', () => {
    const fixture = settingsFixture();
    refuses(
      () =>
        settings.writeVideoSetting({
          document: 'project',
          key: 'tts',
          value: 'azure',
          ctx: fixture.untrusted,
          env: fixture.env,
        }),
      UNTRUSTED,
      'untrusted_project',
    );
    assert.equal(fs.existsSync(fixture.projectFile), false);
  });

  test('a symlinked project target is refused and nothing outside the project is written', () => {
    const fixture = settingsFixture();
    const outside = path.join(fixture.root, 'outside');
    fs.mkdirSync(outside);

    fs.symlinkSync(outside, path.join(fixture.cwd, '.pi'), 'dir');
    refuses(
      () =>
        settings.writeVideoSetting({
          document: 'project',
          key: 'tts',
          value: 'azure',
          ctx: fixture.trusted,
          env: fixture.env,
        }),
      SYMLINK_REFUSED,
      'symlink_refused',
    );
    assert.equal(fs.existsSync(path.join(outside, 'settings.json')), false);

    fs.unlinkSync(path.join(fixture.cwd, '.pi'));
    fs.mkdirSync(path.join(fixture.cwd, '.pi'));
    const outsideFile = path.join(outside, 'settings.json');
    writeText(outsideFile, '{\n  "theme": "dark"\n}\n');
    fs.symlinkSync(outsideFile, fixture.projectFile, 'file');
    refuses(
      () =>
        settings.writeVideoSetting({
          document: 'project',
          key: 'video',
          value: 'pexels',
          ctx: fixture.trusted,
          env: fixture.env,
        }),
      SYMLINK_REFUSED,
      'symlink_refused',
    );
    assert.equal(readText(outsideFile), '{\n  "theme": "dark"\n}\n');
  });

  test('a project write lands in the project document beside the global one', () => {
    const fixture = settingsFixture();
    settings.writeVideoSetting({
      document: 'global',
      key: 'tts',
      value: 'piper',
      ctx: fixture.trusted,
      env: fixture.env,
    });
    settings.writeVideoSetting({
      document: 'project',
      key: 'tts',
      value: 'azure',
      ctx: fixture.trusted,
      env: fixture.env,
    });
    assert.deepEqual(readDocument(fixture.globalFile), { [settings.NAMESPACE]: { tts: 'piper' } });
    assert.deepEqual(readDocument(fixture.projectFile), { [settings.NAMESPACE]: { tts: 'azure' } });
    assert.deepEqual(settings.readVideoSettings({ ctx: fixture.trusted, env: fixture.env }), {
      tts: 'azure',
    });
  });
});

describe('the effective option', () => {
  test('the stored value, and undefined when none is stored', () => {
    assert.equal(resolve.effectiveOption('tts', { settings: { tts: 'azure' } }), 'azure');
    assert.equal(resolve.effectiveOption('tts', { settings: {} }), undefined);
    assert.equal(resolve.effectiveOption('tts', {}), undefined);
    assert.equal(resolve.effectiveOption('tts'), undefined);
  });

  test('a stored value of another section is not an effective option', () => {
    assert.equal(resolve.effectiveOption('tts', { settings: { tts: 'pexels' } }), undefined);
    assert.equal(resolve.effectiveOption('video', { settings: { tts: 'pexels' } }), undefined);
  });

  test('effectiveOption refuses a section outside the catalog', () => {
    refuses(() => resolve.effectiveOption('image', { settings: {} }), SECTION_INVALID, 'section_invalid');
  });
});

describe('preflight', () => {
  test('all four sections in catalog order by default, every one ready', async () => {
    const probe = probeFrom({
      pexels: 'ready',
      piper: 'ready',
      freesound: 'ready',
      ffmpeg: 'ready',
    });
    const result = await resolve.preflight({ settings: {}, probe });
    assert.equal(result.ok, true);
    assert.deepEqual(
      result.sections.map((entry) => entry.section),
      ['video', 'tts', 'music', 'engine'],
    );
    assert.deepEqual(
      result.sections.map((entry) => entry.option),
      ['pexels', 'piper', 'freesound', 'ffmpeg'],
    );
    for (const entry of result.sections) {
      assert.equal(entry.state, 'ready');
      assert.equal(entry.remedy, null);
    }
  });

  test('an asked subset is answered in catalog order and nothing else', async () => {
    const probe = probeFrom({ ffmpeg: 'ready', azure: 'ready' });
    const result = await resolve.preflight({
      sections: ['engine', 'tts'],
      settings: {},
      probe,
    });
    assert.deepEqual(
      result.sections.map((entry) => entry.section),
      ['tts', 'engine'],
    );
    assert.deepEqual(
      result.sections.map((entry) => entry.option),
      ['azure', 'ffmpeg'],
    );
    assert.equal(result.ok, true);
    assert.deepEqual(probe.calls, ['piper', 'azure', 'ffmpeg']);
  });

  test('a section outside the catalog is refused before anything is probed', async () => {
    const probe = probeFrom({});
    await assert.rejects(
      resolve.preflight({ sections: ['image'], settings: {}, probe }),
      (error) => {
        assert.ok(error instanceof WorkspaceError);
        assert.equal(error.message, SECTION_INVALID);
        assert.equal(error.code, 'section_invalid');
        return true;
      },
    );
    await assert.rejects(
      resolve.preflight({ sections: 'video', settings: {}, probe }),
      (error) => {
        assert.ok(error instanceof WorkspaceError);
        assert.equal(error.message, 'The sections to check must be a list of video generation sections.');
        assert.equal(error.code, 'sections_invalid');
        return true;
      },
    );
    assert.deepEqual(probe.calls, []);
  });

  test('without an injected readiness probe nothing is claimed', async () => {
    await assert.rejects(resolve.preflight({ sections: ['engine'], settings: {} }), (error) => {
      assert.ok(error instanceof WorkspaceError);
      assert.equal(error.message, 'A readiness check must be a function that answers the state of one option.');
      assert.equal(error.code, 'probe_invalid');
      return true;
    });
  });

  test('without a stored choice the first ready option in catalog order becomes the choice', async () => {
    const probe = probeFrom({ pexels: 'no key', pixabay: 'ready' });
    const writeDefault = defaultWriter();
    const result = await resolve.preflight(ask(['video'], { probe, writeDefault }));
    const [video] = result.sections;
    assert.equal(video.section, 'video');
    assert.equal(video.option, 'pixabay');
    assert.equal(video.state, 'ready');
    assert.equal(video.remedy, null);
    assert.equal(result.ok, true);
    assert.deepEqual(writeDefault.calls, [{ document: 'global', key: 'video', value: 'pixabay' }]);
  });

  test('the first-run default is written exactly once per unconfigured section', async () => {
    const probe = probeFrom({ piper: 'ready', ffmpeg: 'ready' });
    const writeDefault = defaultWriter();
    const result = await resolve.preflight(ask(['engine', 'tts'], { probe, writeDefault }));
    assert.equal(result.ok, true);
    assert.deepEqual(writeDefault.calls, [
      { document: 'global', key: 'tts', value: 'piper' },
      { document: 'global', key: 'engine', value: 'ffmpeg' },
    ]);
  });

  test('nothing is written while none is ready, and the state is unconfigured', async () => {
    const writeDefault = defaultWriter();
    const result = await resolve.preflight(
      ask(['engine'], {
        probe: probeFrom({ ffmpeg: 'not installed', hyperframes: 'not installed' }),
        writeDefault,
      }),
    );
    assert.equal(result.ok, false);
    assert.deepEqual(result.sections, [
      {
        section: 'engine',
        option: null,
        state: 'unconfigured',
        remedy: 'The engine section has no ready option; configure one with /video-generation.',
      },
    ]);
    assert.deepEqual(writeDefault.calls, []);
  });

  test('a stored choice that is not ready is never replaced, and the remedy names its option', async () => {
    const writeDefault = defaultWriter();
    const result = await resolve.preflight(
      ask(['tts'], {
        settings: { tts: 'piper' },
        probe: probeFrom({ piper: 'not installed', azure: 'ready' }),
        writeDefault,
      }),
    );
    assert.equal(result.ok, false);
    assert.deepEqual(result.sections, [
      {
        section: 'tts',
        option: 'piper',
        state: 'not installed',
        remedy: 'The tts section is set to piper, which is not ready; configure it with /video-generation.',
      },
    ]);
    assert.deepEqual(writeDefault.calls, []);
  });

  test('a stored choice with no key is not swapped for a ready local option', async () => {
    const writeDefault = defaultWriter();
    const result = await resolve.preflight(
      ask(['music'], {
        settings: { music: 'freesound' },
        probe: probeFrom({ freesound: 'no key', synth: 'ready' }),
        writeDefault,
      }),
    );
    assert.equal(result.ok, false);
    assert.deepEqual(result.sections, [
      {
        section: 'music',
        option: 'freesound',
        state: 'no key',
        remedy: 'The music section is set to freesound, which is not ready; configure it with /video-generation.',
      },
    ]);
    assert.deepEqual(writeDefault.calls, []);
  });

  test('the ready stored choice is ok and writes nothing', async () => {
    const writeDefault = defaultWriter();
    const result = await resolve.preflight(
      ask(['music'], {
        settings: { music: 'freesound' },
        probe: probeFrom({ freesound: 'ready' }),
        writeDefault,
      }),
    );
    assert.equal(result.ok, true);
    assert.deepEqual(result.sections, [{ section: 'music', option: 'freesound', state: 'ready', remedy: null }]);
    assert.deepEqual(writeDefault.calls, []);
  });

  test('ok is false when any asked section is not ready, and every remedy is that section\'s', async () => {
    const result = await resolve.preflight({ settings: {}, probe: ALL_UNCONFIGURED });
    assert.equal(result.ok, false);
    assert.deepEqual(result.sections, [
      {
        section: 'video',
        option: null,
        state: 'unconfigured',
        remedy: 'The video section has no ready option; configure one with /video-generation.',
      },
      {
        section: 'tts',
        option: null,
        state: 'unconfigured',
        remedy: 'The tts section has no ready option; configure one with /video-generation.',
      },
      {
        section: 'music',
        option: 'synth',
        state: 'ready',
        remedy: null,
      },
      {
        section: 'engine',
        option: null,
        state: 'unconfigured',
        remedy: 'The engine section has no ready option; configure one with /video-generation.',
      },
    ]);
  });

  test('the local synth is always ready and is never probed for an install', async () => {
    const probe = probeFrom({});
    const writeDefault = defaultWriter();
    const result = await resolve.preflight(ask(['music'], { probe, writeDefault }));
    assert.deepEqual(result.sections, [{ section: 'music', option: 'synth', state: 'ready', remedy: null }]);
    assert.deepEqual(probe.calls, ['freesound']);
    assert.deepEqual(writeDefault.calls, [{ document: 'global', key: 'music', value: 'synth' }]);
  });

  test('without a writeDefault the first ready option is still reported and nothing is written', async () => {
    const result = await resolve.preflight(ask(['video'], { probe: probeFrom({ pexels: 'ready' }) }));
    assert.equal(result.ok, true);
    assert.deepEqual(result.sections, [{ section: 'video', option: 'pexels', state: 'ready', remedy: null }]);
  });

  test('preflight is asynchronous and reads state only, never the network or the documents', async () => {
    const fixture = settingsFixture();
    const pending = resolve.preflight({
      sections: ['engine'],
      settings: {},
      probe: probeFrom({ ffmpeg: 'ready' }),
      writeDefault: defaultWriter(),
    });
    assert.equal(typeof pending.then, 'function');
    await pending;
    assert.equal(fs.existsSync(fixture.globalFile), false);
    assert.equal(fs.existsSync(fixture.projectFile), false);
  });
});

/** The one argument `preflight` takes: an asked section list plus the injected rest. */
function ask(list, rest) {
  return { sections: list, ...rest };
}

describe('preflight with an asynchronous probe (the real readiness probe is async)', () => {
  const asyncProbe = (states) => async (optionId) => states[optionId] ?? 'unconfigured';

  test('a ready option answered through a promise is ready, first-run default included', async () => {
    const written = [];
    const result = await resolve.preflight({
      sections: ['engine'],
      settings: {},
      probe: asyncProbe({ ffmpeg: 'ready' }),
      writeDefault: async (entry) => { written.push(entry); },
    });
    assert.deepEqual(result.sections.map((s) => [s.section, s.option, s.state]), [['engine', 'ffmpeg', 'ready']]);
    assert.equal(result.ok, true);
    assert.deepEqual(written, [{ document: 'global', key: 'engine', value: 'ffmpeg' }]);
  });

  test('a stored choice whose promise says not ready is reported with its state, never replaced', async () => {
    const result = await resolve.preflight({
      sections: ['tts'],
      settings: { tts: 'azure' },
      probe: asyncProbe({ azure: 'no key', elevenlabs: 'ready' }),
    });
    assert.deepEqual(result.sections.map((s) => [s.option, s.state]), [['azure', 'no key']]);
    assert.equal(result.ok, false);
  });

  test('the first ready option is chosen in catalog order and later options are not asked once one is ready', async () => {
    const asked = [];
    const probe = async (id) => { asked.push(id); return id === 'pexels' ? 'ready' : 'no key'; };
    const result = await resolve.preflight({ sections: ['video'], settings: {}, probe, writeDefault: () => {} });
    assert.equal(result.sections[0].option, 'pexels');
    assert.deepEqual(asked, ['pexels']);
  });
});

// --- T9 (S21): which document holds each key ------------------------------------------------

// The merged read answers the VALUE and never where it came from, and the panel's header has to
// say which document supplied it. This is the smallest read that answers that, per key.
describe('the document each section key came from (S21)', () => {
  test('global only, project only, and both with the project winning', () => {
    const fixture = settingsFixture();
    const block = { video: 'pexels', tts: 'piper', music: 'synth', engine: 'ffmpeg' };

    writeDocument(fixture.globalFile, { videoGeneration: { ...block } });
    assert.deepEqual(
      settings.readVideoSettingScopes({ ctx: fixture.trusted, env: fixture.env }),
      { video: 'global', tts: 'global', music: 'global', engine: 'global' },
      'a global document states global for each of its keys',
    );

    writeDocument(fixture.projectFile, { videoGeneration: { video: 'pixabay' } });
    assert.deepEqual(
      settings.readVideoSettingScopes({ ctx: fixture.trusted, env: fixture.env }),
      { video: 'project', tts: 'global', music: 'global', engine: 'global' },
      'a key in both documents is the project document, which is the one the merged read takes',
    );
    assert.equal(
      settings.readVideoSettings({ ctx: fixture.trusted, env: fixture.env }).video,
      'pixabay',
      'and the merged read agrees with the scope the header names',
    );

    assert.equal(
      settings.readVideoSettingScopes({ ctx: fixture.untrusted, env: fixture.env }).video,
      'global',
      'an untrusted project document is never opened, so nothing there is a scope',
    );
  });

  test('a project-only value answers project and nothing else', () => {
    const fixture = settingsFixture();
    writeDocument(fixture.projectFile, { videoGeneration: { tts: 'elevenlabs' } });
    assert.deepEqual(
      settings.readVideoSettingScopes({ ctx: fixture.trusted, env: fixture.env }),
      { tts: 'project' },
      'only the keys the project document really holds',
    );
    assert.deepEqual(
      settings.readVideoSettingScopes({ ctx: fixture.untrusted, env: fixture.env }),
      {},
      'and an untrusted project supplies none of them',
    );
  });

  test('a value that is not an option of its section is not a scope either', () => {
    const fixture = settingsFixture();
    writeDocument(fixture.globalFile, { videoGeneration: { video: 'piper', unknown: 'x' } });
    assert.deepEqual(
      settings.readVideoSettingScopes({ ctx: fixture.trusted, env: fixture.env }),
      {},
      'the scope of a wrong value would be a claim about a default nobody has',
    );
    assert.deepEqual(settings.readVideoSettingScopes({ env: fixture.env }), {}, 'an unreadable document answers nothing');
  });
});
