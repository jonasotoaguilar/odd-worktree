'use strict';
// tasks-board T3 (S1, S2, S4, S11, S12): `lib/tasks/tasks-panel.ts` — the `/tasks`
// command's body: resolve the clone, mount the overlay, run the loop around it.
//
// Contract under test, through a fake `ctx.ui`: no overlay UI or no repository is
// one line and nothing else; `n` and `e` open the card's own create/edit view (never the host
// editor), typing plus `enter` saves through the existing action, `esc` writes
// nothing, and no board key acts while the view is up; `x` sends and closes an
// idle agent, and on a BUSY one it only says to retry (D22) — no claim, no queue, no
// editor and no write; a change another session writes shows up while the card is open.

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const board = require('../../lib/tasks/tasks-board.ts');
const store = require('../../lib/tasks/tasks-board-store.ts');
const guard = require('../../lib/worktree/worktree-session-guard.ts');
const { openTasksPanel, NO_UI_LINE, PRESENCE_REFRESH_MS, createSessionLiveness } = require('../../lib/tasks/tasks-panel.ts');

const strip = (value) => String(value).replace(/\x1b\[[0-9;]*m/g, '');
// tasks-form-corrections S1: the description a NEW task's field opens with, as REAL text.
const GUIDE = ['# Problem Statement', '# Proposed Solution', '# Alternatives Considered', '# Additional Context'].join('\n\n');
// S14: the circle's two states, and a theme that makes them observable in real escapes
// (`warning` for an open session, the gray `dim` role for a closed one).
const CIRCLE = '●';
const WARNING = '\x1b[33m';
const GRAY = '\x1b[2m';
const roleTheme = (map) => ({
  fg: (role, text) => (map[role] === undefined ? String(text) : `${map[role]}${text}\x1b[0m`),
  bold: (text) => String(text),
});
const sessionHash = (id) => crypto.createHash('sha256').update(id).digest('hex');
const helpers = {
  visibleWidth: (text) => [...strip(text)].length,
  truncateToWidth: (text, width, ellipsis = '…') => {
    const chars = [...String(text)];
    return chars.length > width ? `${chars.slice(0, Math.max(0, width - 1)).join('')}${ellipsis}` : String(text);
  },
  matchesKey: (data, name) => data === name,
  isKeyRelease: () => false,
};

let dir;
let file;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-panel-'));
  file = store.boardFileIn(dir);
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// `scripts` is one function per overlay the panel opens; each receives the mounted
// view and its `done`, and may press keys or settle it.
function harness({ scripts = [], editorAnswers = [], idle = true, identity, prs, opened, sessions, sessionsDelay = 0, theme, presenceEnv, rows = 24 }: any = {}): any {
  const log: any = { notices: [], editors: [], sent: [], deliveries: [], pasted: [], mounts: 0, screens: [], selects: [], inputs: [], opened: [], openedIssues: [] };
  const queue = scripts.slice();
  const answers = editorAnswers.slice();
  const ctx: any = {
    cwd: dir,
    isIdle: () => idle,
    sessionManager: { getSessionId: () => 'sess-current', getSessionName: () => 'Current name' },
    ui: {
      notify: (text, level) => log.notices.push({ text, level }),
      editor: async (title, prefill) => {
        log.editors.push({ title, prefill });
        return answers.shift();
      },
      pasteToEditor: (text) => log.pasted.push(text),
      // The two host prompts the PR picker used to settle the overlay for: they stay
      // as spies so every test can prove the board never calls them again (S1).
      select: async (title, options) => {
        log.selects.push({ title, options });
        return undefined;
      },
      input: async (title) => {
        log.inputs.push(title);
        return undefined;
      },
      custom: (factory) => new Promise((resolve) => {
        log.mounts += 1;
        const tui = { terminal: { rows }, requestRender: () => {} };
        const view = factory(tui, theme || { fg: (_r, t) => String(t), bold: (t) => String(t) }, null, resolve);
        const script = queue.shift();
        if (script) {
          log.screens.push(() => view.render(110).map(strip).join('\n'));
          script(view, resolve);
        } else resolve(null);
      }),
    },
  };
  // `pasteToEditor` is the seam this design no longer uses: it stays as a spy so the
  // tests can prove the board never writes the input again.
  const pi = { sendUserMessage: (text, options) => { log.sent.push(text); log.deliveries.push(options); } };
  const seams: any = {
    helpers,
    pollMs: 10,
    // S14: the presence store lives under an agent home this test owns, so no test ever
    // reads the developer's real one — and a test that publishes a header points the
    // panel at it with `presenceEnv`.
    presenceEnv: presenceEnv || { PI_CODING_AGENT_DIR: dir },
    repoIdentity: async () => {
      if (identity === 'none') throw new Error('not a git repository');
      // A seam that names no repository at all: neither `repoName` nor `root`.
      if (identity === 'unnamed') return { commonDir: dir };
      return { root: dir, commonDir: dir, repoName: identity || path.basename(dir) };
    },
    notGitLine: (cwd) => `not a git repository: ${cwd}`,
    terminalRows: () => rows,
    repaint: () => {},
    closeOverlay: (_tui, done) => (value) => done(value),
    listPullRequests: async () => {
      if (prs === 'unavailable') return { ok: false, error: 'gh CLI not installed' };
      return { ok: true, rows: prs || [] };
    },
    listSessions: async () => {
      if (sessionsDelay > 0) await sleep(sessionsDelay);
      if (sessions === 'failing') return { ok: false, error: 'cannot list sessions' };
      return { ok: true, sessions: sessions || [] };
    },
    openPullRequest: async (_cwd, number) => {
      log.opened.push(number);
      return opened || { ok: true };
    },
    openIssue: async (_cwd, number) => {
      log.openedIssues.push(number);
      return { ok: true };
    },
  };
  return { ctx, pi, seams, log };
}

async function seed(...inputs) {
  for (const input of inputs) await store.updateBoard(file, (current) => board.createTask(current, input, 1));
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tasks = () => store.readBoard(file).board.tasks;

describe('opening', () => {
  test('a host without overlay support gets one line and nothing else', async () => {
    const { ctx, pi, seams, log } = harness();
    delete ctx.ui.custom;
    await openTasksPanel({ ctx, pi, seams });
    assert.deepEqual(log.notices, [{ text: NO_UI_LINE, level: 'info' }]);
  });

  test('outside a git repository it says so and mounts nothing', async () => {
    const { ctx, pi, seams, log } = harness({ identity: 'none' });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.notices[0].text, /not a git repository/);
    assert.equal(log.mounts, 0);
  });

  test('a damaged board is refused with its own line and the file is untouched', async () => {
    fs.writeFileSync(file, '{nope');
    const { ctx, pi, seams, log } = harness();
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(log.notices[0].level, 'error');
    assert.equal(fs.readFileSync(file, 'utf8'), '{nope');
    assert.equal(log.mounts, 0);
  });

  test('esc closes and the panel returns', async () => {
    const { ctx, pi, seams, log } = harness({ scripts: [(view) => view.handleInput('escape')] });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(log.mounts, 1);
  });
});

describe('the create/edit view (S3, S4, S8)', () => {
  // The view takes what the person types, character by character, the way a paste and a
  // keyboard both land: any printable text goes into the focused field.
  const type = (view, text) => { for (const char of text) view.handleInput(char); };

  // tasks-form-corrections S1: the four headings are REAL text the field HOLDS, so a create the
  // person confirms writes them verbatim — the template reaches the journal and the board as the
  // task's description, and nothing is painted "instead of" a field.
  test('a compact create persists the prefilled headings verbatim (S1)', async () => {
    // Judged on the JOURNAL, not only on the folded board: what the record carries is what the
    // next reader of this board sees, and there must be exactly ONE of them — the create.
    const records = () => (fs.existsSync(file)
      ? fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
      : []);
    const { ctx, pi, seams } = harness({
      rows: 10,
      scripts: [async (view, done) => {
        for (const key of ['n', 'T', 'tab']) view.handleInput(key);
        const painted = view.render(60).map(strip).join('\n');
        // The compact card cannot show all of the prefill, and there is no placeholder window to
        // pin: the field follows its caret to the END of the text it holds, which is the blank
        // line the prefill ends with.
        assert.match(painted, /^│ {3}▏ +│$/m, 'the caret alone, on the blank line under the last heading');
        assert.doesNotMatch(painted, /# Problem Statement/, 'the first heading is behind the scroll');
        assert.match(painted, /↑\/↓ caret/, 'the description scrolls with its caret, so the key is offered');
        // Asking for the confirmation writes nothing; confirming it writes the create once.
        view.handleInput('ctrl+s');
        assert.equal(records().length, 0, 'asking is not writing');
        view.handleInput('enter');
        await sleep(40);
        const appended = records();
        assert.equal(appended.length, 1, `exactly the create, nothing appended after it: ${JSON.stringify(appended)}`);
        assert.equal(appended[0].op, 'create');
        assert.equal(appended[0].task.title, 'T');
        assert.equal(appended[0].task.description, GUIDE, 'the headings are saved verbatim');
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(tasks().length, 1);
    assert.equal(tasks()[0].title, 'T');
    assert.equal(tasks()[0].description, GUIDE);
  });

  test('n opens the view in the panel body, and typing plus ctrl+s saves the task', async () => {
    const { ctx, pi, seams, log } = harness({
      scripts: [async (view, done) => {
        view.handleInput('n');
        log.popup = view.render(110).map(strip).join('\n');
        type(view, 'Fix login');
        // S5: `enter` on the title does nothing, so the description is reached with `tab`.
        view.handleInput('tab');
        type(view, 'It fails on Safari.');
        // S6/S3: `ctrl+s` asks first, and `enter` is what confirms it.
        view.handleInput('ctrl+s');
        view.handleInput('enter');
        await sleep(40);
        log.after = view.render(110).map(strip).join('\n');
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.popup, /New task/);
    assert.match(log.popup, /tab field/);
    assert.doesNotMatch(log.popup, /╭─ ✿ New task/, 'a view of the panel, never a second box (S3)');
    assert.deepEqual(log.editors, [], 'the host editor is never asked');
    assert.equal(tasks()[0].title, 'Fix login');
    // S1: the prefill ends on a blank line, so the typed text starts a line of its own instead of
    // a placeholder disappearing.
    assert.equal(tasks()[0].description, `${GUIDE}\nIt fails on Safari.`);
    assert.doesNotMatch(log.after, /New task/, 'the view closed');
    assert.match(log.after, /Backlog \(1\)/);
    assert.match(log.after, /Fix login/);
    assert.equal(log.mounts, 1, 'the board is repainted, not remounted');
  });

  test('e opens the same view prefilled with the two fields and a confirmed save writes them back', async () => {
    await seed({ title: 'Old', description: 'body' });
    const { ctx, pi, seams, log } = harness({
      scripts: [async (view, done) => {
        view.handleInput('e');
        log.popup = view.render(110).map(strip).join('\n');
        // S6: an edit asks exactly like creating.
        view.handleInput('ctrl+s');
        view.handleInput('enter');
        await sleep(40);
        log.after = view.render(110).map(strip).join('\n');
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.popup, /Edit task #1/);
    assert.match(log.popup, /Old/);
    assert.match(log.popup, /body/);
    // S8: the one ctrl key the footer names is the save; no ctrl ALIAS is ever printed.
    assert.match(log.popup, /ctrl\+s save/);
    assert.doesNotMatch(log.popup.replace(/ctrl\+s save/g, ''), /ctrl\+/);
    assert.deepEqual(log.editors, []);
    assert.equal(tasks()[0].title, 'Old');
    assert.equal(tasks()[0].description, 'body');
    assert.match(log.after, /Backlog \(1\)/);
    assert.doesNotMatch(log.after, /Edit task #/);
  });

  test('esc discards the view, writes nothing and leaves the board open', async () => {
    await seed({ title: 'Keep me' });
    const before = fs.readFileSync(file, 'utf8');
    const { ctx, pi, seams, log } = harness({
      scripts: [async (view, done) => {
        view.handleInput('n');
        type(view, 'never saved');
        view.handleInput('escape');
        await sleep(40);
        log.after = view.render(110).map(strip).join('\n');
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the journal is byte-identical');
    assert.deepEqual(tasks().map((task) => task.title), ['Keep me']);
    assert.doesNotMatch(log.after, /New task/);
    assert.match(log.after, /Backlog \(1\)/);
    assert.equal(log.mounts, 1, 'esc returns to the board, it does not close it');
  });

  test('no board key acts while the view is up', async () => {
    await seed({ title: 'T' });
    const before = fs.readFileSync(file, 'utf8');
    const { ctx, pi, seams, log } = harness({
      scripts: [async (view, done) => {
        view.handleInput('n');
        // The column moves, a move, a send, a delete and a PR link, all pressed
        // while the view holds the screen.
        for (const key of ['right', 'left', '>', 'x', 'p', 'd', 'y', 'o', '<']) view.handleInput(key);
        await sleep(40);
        log.stillOpen = view.render(110).map(strip).join('\n');
        view.handleInput('escape');
        await sleep(40);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.stillOpen, /New task/, 'the view is still the only thing on the board');
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'nothing was written');
    assert.deepEqual(log.sent, []);
    assert.deepEqual(log.selects, []);
    assert.equal(log.mounts, 1);
  });

  test('a titleless save writes nothing, and the VIEW says why (S2)', async () => {
    await seed({ title: 'Keep me' });
    const before = fs.readFileSync(file, 'utf8');
    const { ctx, pi, seams, log } = harness({
      scripts: [async (view, done) => {
        view.handleInput('n');
        view.handleInput('   ');
        view.handleInput('ctrl+s');
        view.handleInput('enter');
        await sleep(40);
        // S2: the refusal is the view's own line, and the panel is never asked to save at all —
        // so nothing is written, and no notice is posted over a screen the view still owns.
        log.refusal = view.render(110).map(strip).join('\n');
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.match(log.refusal, /New task/, 'the view is still up, with what the person typed in it');
    assert.match(log.refusal, /a task needs a title/, 'and it says what the board would have said');
    assert.deepEqual(log.notices, []);
    assert.deepEqual(log.editors, []);
  });

  test('n in another column opens nothing at all (S2)', async () => {
    await seed({ title: 'T' });
    const { ctx, pi, seams, log } = harness({
      scripts: [async (view, done) => {
        view.handleInput('right');
        view.handleInput('n');
        log.inProgress = view.render(110).map(strip).join('\n');
        view.handleInput('right');
        view.handleInput('n');
        log.done = view.render(110).map(strip).join('\n');
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.doesNotMatch(log.inProgress, /New task/);
    assert.doesNotMatch(log.done, /New task/);
    assert.equal(tasks().length, 1);
    assert.deepEqual(log.editors, []);
  });
});

describe('the frame title names the project (S13)', () => {
  // The one screen a mounted board paints, for a given identity seam.
  async function screen(options: any = {}) {
    const log: any = {};
    const { ctx, pi, seams } = harness({
      ...options,
      scripts: [async (view, done) => {
        log.screen = view.render(110).map(strip).join('\n');
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    return log.screen;
  }

  test('it reads `Tasks · <project>` with the name the repository identity gave', async () => {
    assert.match(await screen({ identity: 'odd-worktree' }), /Tasks · odd-worktree/);
  });

  test('without a `repoName` it falls back to the directory the root ends in', async () => {
    const text = await screen();
    assert.ok(text.includes(`Tasks · ${path.basename(dir)}`), text.split('\n')[0]);
  });

  test('a repository that names nothing shows the language and invents no project name', async () => {
    const text = await screen({ identity: 'unnamed' });
    assert.match(text, /Tasks/);
    // files-tasks-prompts S10: the language is a fact the panel always knows and is stated on the
    // title line; the project name is the part that may be missing, and none is invented.
    assert.match(text.split('\n')[0], /Tasks · es\b/);
  });
});

describe('sessions (S17, D14)', () => {
  async function seedOwned() {
    await seed({ title: 'Working' }, { title: 'Closed' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'other-0001', now: 5 }));
    await store.updateBoard(file, (current) => board.moveTask(current, 2, 'in_progress', { sessionId: 'ghost-0002', now: 6 }));
    await store.updateBoard(file, (current) => board.linkPr(current, 2, 9, 7, { sessionId: 'ghost-0002' }));
  }
  const show = (log) => async (view, done) => {
    await sleep(60);
    log.after = view.render(110).map(strip).join('\n');
    done(null);
  };

  test('a listed session shows its own name under the card', async () => {
    await seedOwned();
    const log: any = {};
    const { ctx, pi, seams, log: h } = harness({ sessions: [{ id: 'other-0001', name: 'Odd dedupe', path: '/s/o' }, { id: 'ghost-0002', path: '/s/g' }], scripts: [show(log)] });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.after, /Odd dedupe/);
    assert.equal(h.mounts, 1);
  });

  test('a session that no longer exists: done loses it, in progress returns to backlog (S17)', async () => {
    await seedOwned();
    // Six minutes after the task was started: past the grace a new session needs.
    const log: any = {};
    const { ctx, pi, seams } = harness({ sessions: [{ id: 'unrelated', path: '/s/u' }], scripts: [show(log)] });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(tasks()[0].status, 'backlog');
    assert.equal(tasks()[0].sessionId, null);
    assert.equal(tasks()[0].startedAt, null);
    assert.equal(tasks()[1].status, 'done');
    assert.equal(tasks()[1].sessionId, null);
    assert.equal(tasks()[1].prNumber, 9);
    assert.match(log.after, /Backlog \(1\)/);
    assert.match(log.after, /Done \(1\)/);
    assert.doesNotMatch(log.after, /no session/);
  });

  test('a task started less than five minutes ago is not released yet, and says why', async () => {
    await seed({ title: 'Just started' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'ghost-0002', now: Date.now() }));
    const log: any = {};
    const { ctx, pi, seams } = harness({ sessions: [{ id: 'unrelated', path: '/s/u' }], scripts: [show(log)] });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(tasks()[0].status, 'in_progress', 'a session with no message yet has no session file');
    assert.equal(tasks()[0].sessionId, 'ghost-0002');
    assert.match(log.after, /no session/);
  });

  test('an owner another session assigned while the listing was in flight is never cleared', async () => {
    await seed({ title: 'Re-sent' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'ghost-0002', now: 5 }));
    const { ctx, pi, seams } = harness({
      sessions: [{ id: 'unrelated', path: '/s/u' }],
      sessionsDelay: 120,
      scripts: [async (_view, done) => {
        // While the listing is in flight the card goes back to backlog and is sent
        // again by another session, so the pair the listing read is not this card.
        await store.updateBoard(file, (current) => board.moveTask(current, 1, 'backlog', { sessionId: 'ghost-0002', now: 7 }));
        await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'live-new', now: 8 }));
        await sleep(250);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(tasks()[0].status, 'in_progress');
    assert.equal(tasks()[0].sessionId, 'live-new');
  });

  test('a failed or empty listing releases nothing and marks nothing', async () => {
    for (const listing of ['failing', []]) {
      await seedOwned();
      const log: any = {};
      const { ctx, pi, seams } = harness({ sessions: listing, scripts: [show(log)] });
      await openTasksPanel({ ctx, pi, seams });
      assert.doesNotMatch(log.after, /no session/);
      assert.equal(tasks()[0].status, 'in_progress', 'an empty answer is not a deleted session');
      assert.equal(tasks()[1].sessionId, 'ghost-0002');
      fs.rmSync(file);
    }
  });

  test('a /warp fork never takes its ancestor\'s card over, and returns it by hand after the confirmation (D12, S15)', async () => {
    await seed({ title: 'Mine by fork' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-parent', now: 5 }));
    const parentFile = path.join(dir, 'parent.jsonl');
    fs.writeFileSync(parentFile, `${JSON.stringify({ type: 'session', id: 'sess-parent' })}\n`);
    const { ctx, pi, seams, log } = harness({ scripts: [async (view, done) => {
      view.handleInput('right');
      log.screen = view.render(110).map(strip).join('\n');
      // S15: the return is offered to every session, and it asks first: the key alone
      // writes nothing, and the confirmation is what applies it. tasks-form-corrections S6/S7:
      // the key is `s`, and the move is named `cancel`.
      view.handleInput('s');
      await sleep(40);
      log.asked = tasks()[0];
      view.handleInput('y');
      await sleep(40);
      log.afterReturn = tasks()[0];
      done(null);
    }] });
    ctx.sessionManager = {
      getSessionId: () => 'sess-child',
      getSessionName: () => 'Child',
      getHeader: () => ({ type: 'session', id: 'sess-child', parentSession: parentFile }),
    };
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.screen, /f done/);
    assert.match(log.screen, /s cancel/, 'the return is offered to the fork too');
    assert.equal(log.asked.status, 'in_progress', 'nothing is written before the confirmation');
    assert.equal(log.asked.sessionId, 'sess-parent');
    assert.equal(log.afterReturn.status, 'backlog');
    assert.equal(log.afterReturn.sessionId, null, 'and the fork never becomes the owner');
    assert.equal(log.mounts, 1);
  });

  // S16: `reopen` is the panel's own action name, wired through the controller like every
  // other key: the done card goes back to backlog, keeps its dates and gains `reopenedAt`.
  test('r on a done card reopens it after the confirmation, and the board keeps the dates (S16)', async () => {
    await seed({ title: 'Closed' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-current', now: 5 }));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'done', { sessionId: 'sess-current', now: 6 }));
    const { ctx, pi, seams, log } = harness({ scripts: [async (view, done) => {
      view.handleInput('right');
      view.handleInput('right');
      log.screen = view.render(110).map(strip).join('\n');
      view.handleInput('r');
      await sleep(40);
      log.asked = tasks()[0];
      view.handleInput('y');
      await sleep(40);
      done(null);
    }] });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.screen, /r reopen/);
    assert.equal(log.asked.status, 'done', 'nothing is written before the confirmation');
    const task = tasks()[0];
    assert.equal(task.status, 'backlog');
    assert.equal(task.sessionId, null);
    assert.equal(task.createdAt, 1);
    assert.equal(task.doneAt, 6);
    assert.equal(typeof task.reopenedAt, 'number');
  });
});

describe('the PR picker (S1, S8)', () => {
  // S8: the read answers open pull requests and nothing else, and even a snapshot that
  // carried more is never listed that way: the merged row is the one that must not paint.
  const PRS = [
    { number: 12, title: 'Add the board', state: 'MERGED' },
    { number: 14, title: 'Fix the card', state: 'OPEN' },
  ];
  const MORE = { number: 21, title: 'Somebody else\'s fix', state: 'OPEN' };
  // `p` is offered on an in-progress task this session owns, so every case below
  // starts from one, with the focus already on it.
  const seedOwned = async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-current', now: 5 }));
  };
  const openPicker = (view) => { view.handleInput('right'); view.handleInput('p'); };
  const type = (view, text) => { for (const char of text) view.handleInput(char); };
  const screenOf = (view) => view.render(110).map(strip).join('\n');

  test('p opens the picker inside the board with MY open pull requests, never a closed one and never a host prompt', async () => {
    await seedOwned();
    const { ctx, pi, seams, log } = harness({
      prs: PRS,
      scripts: [async (view, done) => {
        openPicker(view);
        await sleep(20);
        log.picker = screenOf(view);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.picker, /Link a PR to #1 · my open prs/);
    assert.match(log.picker, /#14 \[open\] Fix the card/);
    assert.doesNotMatch(log.picker, /#12/, 'a merged pull request is never listed');
    assert.doesNotMatch(log.picker, /ctrl\+/);
    assert.deepEqual(log.selects, [], 'the host select is never asked');
    assert.deepEqual(log.inputs, [], 'and neither is its input');
    assert.equal(log.mounts, 1, 'the board is repainted, never settled');
  });

  test('the picker asks the seam for my open PRs first, and g asks it for every open one (S8)', async () => {
    await seedOwned();
    const made = harness({
      prs: PRS,
      scripts: [async (view, done) => {
        openPicker(view);
        await sleep(20);
        log.mine = screenOf(view);
        view.handleInput('g');
        await sleep(20);
        log.all = screenOf(view);
        view.handleInput('g');
        await sleep(20);
        log.back = screenOf(view);
        done(null);
      }],
    });
    const { ctx, pi, seams, log } = made;
    log.prScopes = [];
    seams.listPullRequests = async (cwd, scope) => {
      log.prScopes.push(scope);
      return { ok: true, rows: scope === 'all' ? [...PRS, MORE] : PRS };
    };
    await openTasksPanel({ ctx, pi, seams });
    assert.deepEqual(log.prScopes, ['mine', 'all', 'mine'], 'the seam is asked for the list the box shows');
    assert.match(log.mine, /my open prs/, 'the mine list names itself');
    assert.match(log.mine, /#14 \[open\] Fix the card/);
    assert.doesNotMatch(log.mine, /#21/, 'the narrower list is exactly what the first read answered');
    assert.match(log.all, /all open prs/);
    assert.match(log.all, /#21 \[open\] Somebody else's fix/);
    assert.doesNotMatch(log.all, /#12/, 'and even the wider list never carries a closed one');
    assert.match(log.back, /my open prs/);
    assert.doesNotMatch(log.back, /#21/);
    assert.equal(log.mounts, 1);
  });

  test('enter links the highlighted pull request and closes the task with it', async () => {
    await seedOwned();
    const { ctx, pi, seams, log } = harness({
      prs: PRS,
      scripts: [async (view, done) => {
        openPicker(view);
        await sleep(20);
        view.handleInput('enter');
        await sleep(20);
        log.after = screenOf(view);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(tasks()[0].status, 'done');
    assert.equal(tasks()[0].prNumber, 14);
    assert.match(log.after, /Done \(1\)/);
    assert.doesNotMatch(log.after, /Link a PR to/);
    assert.deepEqual(log.selects, []);
    assert.deepEqual(log.inputs, []);
    assert.equal(log.mounts, 1);
  });

  test('a typed number wins over the highlight, and a URL is accepted through the one parser', async () => {
    await seedOwned();
    const { ctx, pi, seams, log } = harness({
      prs: PRS,
      scripts: [async (view, done) => {
        openPicker(view);
        await sleep(20);
        type(view, 'https://github.com/o/r/pull/99');
        log.typed = screenOf(view);
        view.handleInput('enter');
        await sleep(20);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.typed, /number: https:\/\/github\.com\/o\/r\/pull\/99/);
    assert.equal(tasks()[0].prNumber, 99);
    assert.deepEqual(log.selects, []);
    assert.deepEqual(log.inputs, []);
  });

  test('without gh the picker shows the error and a typed number still links', async () => {
    await seedOwned();
    const made = harness({
      prs: 'unavailable',
      scripts: [async (view, done) => {
        openPicker(view);
        await sleep(20);
        log.picker = screenOf(view);
        type(view, '#7');
        view.handleInput('enter');
        await sleep(20);
        done(null);
      }],
    });
    const { ctx, pi, seams, log } = made;
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.picker, /gh CLI not installed/);
    assert.match(log.picker, /Link a PR to #1/);
    assert.equal(tasks()[0].prNumber, 7);
    assert.deepEqual(log.selects, []);
    assert.deepEqual(log.inputs, []);
  });

  test('esc closes the picker and writes nothing', async () => {
    await seedOwned();
    const before = fs.readFileSync(file, 'utf8');
    const { ctx, pi, seams, log } = harness({
      prs: PRS,
      scripts: [async (view, done) => {
        openPicker(view);
        await sleep(20);
        view.handleInput('escape');
        await sleep(20);
        log.after = screenOf(view);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the journal is byte-identical');
    assert.doesNotMatch(log.after, /Link a PR to/);
    assert.match(log.after, /In progress \(1\)/);
    assert.equal(log.mounts, 1, 'esc returns to the board, it does not close it');
    assert.deepEqual(log.selects, []);
    assert.deepEqual(log.inputs, []);
  });

  test('a done task opens no picker: p changes nothing there (S16)', async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-current', now: 5 }));
    await store.updateBoard(file, (current) => board.linkPr(current, 1, 31, 5, { sessionId: 'sess-current' }));
    const { ctx, pi, seams, log } = harness({ prs: PRS, scripts: [async (view, done) => {
      view.handleInput('right');
      view.handleInput('right');
      view.handleInput('p');
      await sleep(20);
      log.picker = screenOf(view);
      done(null);
    }] });
    await openTasksPanel({ ctx, pi, seams });
    assert.doesNotMatch(log.picker, /Link a PR to/);
    assert.equal(log.mounts, 1);
    assert.equal(tasks()[0].prNumber, 31);
    assert.equal(tasks()[0].status, 'done');
    assert.deepEqual(log.selects, []);
    assert.deepEqual(log.inputs, []);
  });

  test('a closed task never asks for a PR read: p on a done card with no PR requests nothing (S9)', async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-current', now: 5 }));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'done', { sessionId: 'sess-current', now: 6 }));
    const before = fs.readFileSync(file, 'utf8');
    const made = harness({ prs: PRS, scripts: [async (view, done) => {
      view.handleInput('right');
      view.handleInput('right');
      view.handleInput('p');
      await sleep(20);
      made.log.picker = screenOf(view);
      done(null);
    }] });
    made.log.prReads = 0;
    made.seams.listPullRequests = async () => {
      made.log.prReads += 1;
      return { ok: true, rows: PRS };
    };
    await openTasksPanel({ ctx: made.ctx, pi: made.pi, seams: made.seams });
    assert.equal(made.log.prReads, 0, 'the PR list is never read for a closed task');
    assert.doesNotMatch(made.log.picker, /Link a PR to/);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'and nothing was written');
    assert.equal(made.log.mounts, 1);
  });

  test('o opens the task\'s PR through the seam and keeps the card open', async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-current', now: 5 }));
    await store.updateBoard(file, (current) => board.linkPr(current, 1, 31, 5, { sessionId: 'sess-current' }));
    const { ctx, pi, seams, log } = harness({
      scripts: [async (view, done) => {
        view.handleInput('right');
        view.handleInput('right');
        view.handleInput('o');
        await sleep(40);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.deepEqual(log.opened, [31]);
    assert.equal(log.mounts, 1);
  });
});

describe('sending and live changes', () => {
  test('x sends the description to an idle agent, moves the task and closes the card', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const { ctx, pi, seams, log } = harness({ scripts: [(view) => view.handleInput('x')] });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(log.mounts, 1);
    // D19: the claim travels with the text, first line, then a blank line and the text.
    assert.match(log.sent[0].split('\n')[0], /^\[tasks #1 - claim \d+-sess-cur\]$/);
    // S3/S6/S11: the body is the deep brief, and it carries the title AND the description, the
    // title first — the card's own text with no heading in front of it, never dropped in favour
    // of the brief's own words.
    assert.match(log.sent[0], /\n\nT\n\ndo the thing\n\n---\n\n/, 'the card\'s own text rides in the brief');
    assert.doesNotMatch(log.sent[0], /# Proposal|#1 ·|ISSUE #/, 'the task is stated once, under the tag');
    assert.match(log.sent[0], /---\n\n\S/, 'and the brief is really there');
    assert.equal(tasks()[0].status, 'in_progress');
    assert.equal(tasks()[0].sessionId, 'sess-current');
    assert.equal(tasks()[0].startedAt, Number(/claim (\d+)-/.exec(log.sent[0])[1]), 'the tag names the claim it landed');
  });

  test('x on a busy agent says to retry and changes nothing at all (D22)', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const { ctx, pi, seams, log } = harness({
      idle: false,
      scripts: [async (view) => {
        view.handleInput('x');
        await sleep(40);
        // The card stays open: the key is a retry, not a refusal that closes the board.
        log.stillOpen = view.render(110).map(strip).join('\n');
        view.handleInput('escape');
      }],
    });
    const before = fs.readFileSync(file, 'utf8');
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the journal is byte-identical');
    assert.deepEqual(log.sent, [], 'nothing is queued and nothing is dispatched');
    assert.deepEqual(log.deliveries, []);
    assert.deepEqual(log.pasted, [], 'the editor is never touched');
    assert.deepEqual(log.editors, [], 'and no editor is opened');
    assert.deepEqual(log.notices, [{ text: 'tasks: the agent is busy; press x again when it finishes', level: 'info' }]);
    assert.match(log.stillOpen, /T/, 'the card is still on screen');
    const untouched = tasks()[0];
    assert.equal(untouched.status, 'backlog', 'the card stays in Backlog');
    assert.equal(untouched.sessionId, null, 'with no owner');
    assert.equal(untouched.startedAt, null);
  });

  test('the same card sends once the agent is idle again (D22)', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const busy = harness({ idle: false, scripts: [async (view) => {
      view.handleInput('x');
      await sleep(40);
      view.handleInput('escape');
    }] });
    await openTasksPanel({ ctx: busy.ctx, pi: busy.pi, seams: busy.seams });
    assert.deepEqual(busy.log.sent, []);
    const idle = harness({ idle: true, scripts: [(view) => view.handleInput('x')] });
    await openTasksPanel({ ctx: idle.ctx, pi: idle.pi, seams: idle.seams });
    assert.equal(idle.log.sent.length, 1, 'the retry is the one dispatch');
    assert.match(idle.log.sent[0].split('\n')[0], /^\[tasks #1 - claim \d+-sess-cur\]$/);
    assert.equal(tasks()[0].status, 'in_progress');
    assert.equal(tasks()[0].sessionId, 'sess-current');
  });

  test('a manual move asks first, then repaints the card from the saved board and keeps it open', async () => {
    await seed({ title: 'T' });
    const { ctx, pi, seams, log } = harness({
      scripts: [async (view, done) => {
        view.handleInput('s');
        await sleep(40);
        log.asked = view.render(110).map(strip).join('\n');
        view.handleInput('enter');
        await sleep(40);
        log.after = view.render(110).map(strip).join('\n');
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.asked, /enter started #1/, 'the move asks before it is applied, under the key the footer offers (S15, S3)');
    assert.equal(tasks()[0].status, 'in_progress');
    assert.match(log.after, /In progress \(1\)/);
  });

  test('a change another session writes shows up while the card is open', async () => {
    await seed({ title: 'First' });
    const { ctx, pi, seams, log } = harness({
      scripts: [async (view, done) => {
        await store.updateBoard(file, (current) => board.createTask(current, { title: 'From elsewhere' }, 2));
        await sleep(80);
        log.after = view.render(110).map(strip).join('\n');
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.after, /From elsewhere/);
  });
});

describe('the live-status circle (S14, L4)', () => {
  // One published presence header, exactly the shape `lib/worktree/worktree-session-guard.ts`
  // validates, under the agent home the panel is pointed at. `corrupt` writes a file
  // whose name matches and whose body does not, which is what a half-written record or a
  // different publisher leaves behind.
  function publishPresence(home, sessionId, heartbeat, { corrupt = false } = {}) {
    const presence = path.join(home, 'gentle-agents', 'presence');
    fs.mkdirSync(presence, { recursive: true, mode: 0o700 });
    const incarnation = '00000000-0000-4000-8000-000000000001';
    const file = path.join(presence, `${sessionHash(sessionId)}.${incarnation}.header.json`);
    if (corrupt) {
      fs.writeFileSync(file, 'not a header at all');
      return;
    }
    fs.writeFileSync(file, JSON.stringify({
      schema: 1,
      sessionHash: sessionHash(sessionId),
      incarnation,
      label: 'Panel',
      heartbeat,
      generation: 1,
      counts: { running: 0, queued: 0, waiting: 0, finished: 0 },
      digest: 'a'.repeat(64),
      unavailable: null,
    }), { mode: 0o600 });
  }

  // One in-progress card of this session (`sess-current`), and one another session owns.
  async function twoCards() {
    await seed({ title: 'Mine' }, { title: 'Theirs' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-current', now: 5 }));
    await store.updateBoard(file, (current) => board.moveTask(current, 2, 'in_progress', { sessionId: 'sess-other', now: 6 }));
  }

  async function boardAfterMount(options: any = {}) {
    const harnessed = harness({
      theme: roleTheme({ warning: WARNING, dim: GRAY }),
      scripts: [async (view, done) => {
        await sleep(60);
        harnessed.screen = view.render(110);
        done(null);
      }],
      ...options,
    });
    await openTasksPanel({ ctx: harnessed.ctx, pi: harnessed.pi, seams: harnessed.seams });
    return harnessed;
  }

  test('an open session draws the working circle, a closed one the gray one', async () => {
    await twoCards();
    publishPresence(dir, 'sess-current', Date.now());
    const { screen, log } = await boardAfterMount();
    assert.equal(log.mounts, 1);
    const line = (needle) => screen.find((each) => each.includes(needle));
    assert.ok(line('Mine').includes(`${WARNING}${CIRCLE}\x1b[0m`), line('Mine'));
    assert.ok(line('Theirs').includes(`${GRAY}${CIRCLE}\x1b[0m`), line('Theirs'));
    assert.ok(!line('Theirs').includes(WARNING), 'another session is never working on this board');
  });

  test('a session whose heartbeat stopped is idle, never working', async () => {
    await twoCards();
    publishPresence(dir, 'sess-current', Date.now() - guard.PRESENCE_FRESH_MS - 1000);
    const { screen } = await boardAfterMount();
    const mine = screen.find((each) => each.includes('Mine'));
    assert.ok(mine.includes(`${GRAY}${CIRCLE}\x1b[0m`), mine);
    assert.ok(!mine.includes(WARNING), mine);
  });

  test('a missing presence store leaves every circle gray', async () => {
    await twoCards();
    const { screen, log } = await boardAfterMount();
    assert.equal(log.mounts, 1);
    for (const needle of ['Mine', 'Theirs']) {
      const line = screen.find((each) => each.includes(needle));
      assert.ok(line.includes(`${GRAY}${CIRCLE}\x1b[0m`), line);
      assert.ok(!line.includes(WARNING), line);
    }
  });

  test('a malformed presence header is skipped and the board still draws', async () => {
    await twoCards();
    publishPresence(dir, 'sess-current', Date.now(), { corrupt: true });
    const { screen, log } = await boardAfterMount();
    assert.equal(log.mounts, 1);
    const mine = screen.find((each) => each.includes('Mine'));
    assert.ok(mine.includes(`${GRAY}${CIRCLE}\x1b[0m`), mine);
    assert.equal(tasks().length, 2, 'a record nobody can read never touches the board');
  });
});

describe('the bounded presence refresh (S14)', () => {
  test('the store is asked at most once per window, however often the panel polls', async () => {
    const start = 1_700_000_000_000;
    let at = start;
    let reads = 0;
    const liveness = createSessionLiveness({
      now: () => at,
      read: async () => {
        reads += 1;
        return new Map([[sessionHash('sess-current'), at]]);
      },
    });
    // 4.9 s of a 1.5 s poll: the view may paint many frames, the store is read once.
    for (let tick = 0; tick < 49; tick += 1) {
      await liveness.refresh();
      at += 100;
    }
    assert.equal(reads, 1);
    at = start + PRESENCE_REFRESH_MS;
    await liveness.refresh();
    assert.equal(reads, 2, 'the window expired, so the store is asked again');
  });

  test('the answer is judged fresh at the instant it is asked, not when it was read', async () => {
    let at = 1_700_000_000_000;
    const liveness = createSessionLiveness({ now: () => at, read: async () => new Map([[sessionHash('open'), at]]) });
    assert.equal(liveness.sessionLive('open'), false, 'nothing has been read yet, so nobody is claimed working');
    await liveness.refresh();
    assert.equal(liveness.sessionLive('open'), true);
    at += guard.PRESENCE_FRESH_MS;
    assert.equal(liveness.sessionLive('open'), true, 'the last fresh instant still counts');
    at += 1;
    assert.equal(liveness.sessionLive('open'), false, 'one millisecond past the window is idle');
    for (const other of ['closed', '', null, undefined, 42]) {
      assert.equal(liveness.sessionLive(other), false, JSON.stringify(other));
    }
  });

  test('a read that fails means nobody is live, and the next window tries again', async () => {
    let at = 1_700_000_000_000;
    let reads = 0;
    let failing = true;
    const liveness = createSessionLiveness({
      now: () => at,
      read: async () => {
        reads += 1;
        if (failing) throw new Error('the store is unreadable');
        return new Map([[sessionHash('open'), at]]);
      },
    });
    await liveness.refresh();
    assert.equal(liveness.sessionLive('open'), false);
    failing = false;
    at += PRESENCE_REFRESH_MS;
    await liveness.refresh();
    assert.equal(reads, 2);
    assert.equal(liveness.sessionLive('open'), true);
  });

  test('only a changed answer asks for a repaint', async () => {
    let at = 1_700_000_000_000;
    let repaints = 0;
    let answer = () => new Map();
    const liveness = createSessionLiveness({ now: () => at, read: async () => answer(), onChanged: () => { repaints += 1; } });
    await liveness.refresh();
    at += PRESENCE_REFRESH_MS;
    await liveness.refresh();
    assert.equal(repaints, 0, 'a board nobody joined does not repaint');
    answer = () => new Map([[sessionHash('open'), at]]);
    at += PRESENCE_REFRESH_MS;
    await liveness.refresh();
    assert.equal(repaints, 1, 'a session that opened repaints the board');
    at += PRESENCE_REFRESH_MS;
    await liveness.refresh();
    assert.equal(repaints, 1, 'the same answer again repaints nothing');
  });
});

// S10/S11: the issue picker's read is the PANEL's — the view is synchronous — so the board
// asks once per open and hands the answer in; without `gh` the box says so and the board
// keeps working. The related issue is written with the task, through the same save.
describe('the related issue (S10, S11)', () => {
  const ISSUES = [{ number: 12, title: 'Broken pane' }, { number: 7, title: 'Slow board' }];
  const screenOf = (view) => view.render(110).map(strip).join('\n');
  const type = (view, text) => { for (const char of text) view.handleInput(char); };
  const journal = () => fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line));
  const harnessWithIssues = (options) => {
    const made = harness(options);
    made.log.issueReads = 0;
    made.log.issueReadsArgs = [];
    made.log.issueScopes = [];
    made.log.details = [];
    made.seams.listIssues = async (cwd, scope) => {
      made.log.issueReads += 1;
      made.log.issueReadsArgs.push(cwd);
      made.log.issueScopes.push(scope);
      if (options.issues === 'unavailable') return { ok: false, error: 'gh CLI not installed' };
      const rows = scope === 'all' && Array.isArray(options.allIssues) ? options.allIssues : options.issues;
      return { ok: true, rows: Array.isArray(rows) ? rows : [] };
    };
    made.seams.issueDetail = async (cwd, number) => {
      made.log.details.push({ cwd, number });
      if (options.detail === 'unavailable') return { ok: false, error: 'gh CLI not installed' };
      return { ok: true, issue: { number, title: 'Broken pane', body: 'It breaks on Safari.' } };
    };
    return made;
  };

  test('assigning an issue from the create view saves it with the task', async () => {
    const { ctx, pi, seams, log } = harnessWithIssues({
      issues: ISSUES,
      scripts: [async (view, done) => {
        view.handleInput('n');
        type(view, 'Fix login');
        view.handleInput('alt+i');
        await sleep(40);
        log.picker = screenOf(view);
        view.handleInput('enter');
        log.form = screenOf(view);
        view.handleInput('ctrl+s');
        view.handleInput('enter');
        await sleep(40);
        log.after = screenOf(view);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.picker, /#12 Broken pane/);
    assert.match(log.picker, /#7 Slow board/);
    assert.match(log.form, /issue: #12/);
    assert.equal(log.issueReads, 1, 'the list is read once per open');
    assert.equal(tasks()[0].title, 'Fix login');
    assert.equal(tasks()[0].issue, 12);
    assert.match(log.after, /#12/, 'the card carries it on the board');
    assert.deepEqual(log.selects, []);
    assert.deepEqual(log.inputs, []);
  });

  test('converting a picked issue copies its title and body into the two fields (S7)', async () => {
    const { ctx, pi, seams, log } = harnessWithIssues({
      issues: ISSUES,
      scripts: [async (view, done) => {
        view.handleInput('n');
        view.handleInput('alt+i');
        await sleep(40);
        view.handleInput('down');
        view.handleInput('c');
        await sleep(40);
        log.form = screenOf(view);
        view.handleInput('ctrl+s');
        view.handleInput('enter');
        await sleep(40);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.deepEqual(log.details.map((entry) => entry.number), [7]);
    assert.match(log.form, /Broken pane/, 'the issue title is the form title, verbatim');
    assert.doesNotMatch(log.form, /#7 Broken pane/, 'no number is composed into the title');
    assert.equal(tasks()[0].issue, 7, 'the number is related separately');
    assert.equal(tasks()[0].title, 'Broken pane');
    assert.equal(tasks()[0].description, 'It breaks on Safari.');
    assert.deepEqual(log.selects, []);
    assert.deepEqual(log.inputs, []);
  });

  test('unassigning inside the edit view writes `issue: null`', async () => {    await seed({ title: 'T', issue: 12 });
    const { ctx, pi, seams, log } = harnessWithIssues({
      issues: ISSUES,
      scripts: [async (view, done) => {
        view.handleInput('e');
        log.before = screenOf(view);
        view.handleInput('alt+u');
        view.handleInput('ctrl+s');
        view.handleInput('enter');
        await sleep(60);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.before, /issue: #12/);
    assert.equal(tasks()[0].issue, null);
    const record = journal().at(-1);
    assert.equal(record.op, 'update');
    assert.equal(record.set.issue, null);
  });

  test('a backlog card with no issue is given one, and the journal records it', async () => {
    await seed({ title: 'T' });
    const { ctx, pi, seams, log } = harnessWithIssues({
      issues: ISSUES,
      scripts: [async (view, done) => {
        view.handleInput('e');
        view.handleInput('alt+i');
        await sleep(40);
        view.handleInput('enter');
        view.handleInput('ctrl+s');
        view.handleInput('enter');
        await sleep(60);
        log.after = screenOf(view);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.equal(tasks()[0].issue, 12);
    assert.equal(tasks()[0].title, 'T');
    assert.match(log.after, /#12/);
    assert.equal(journal().at(-1).set.issue, 12);
  });

  test('without gh the picker shows the error, writes nothing, and the board still works', async () => {    await seed({ title: 'T' });
    const before = fs.readFileSync(file, 'utf8');
    const { ctx, pi, seams, log } = harnessWithIssues({
      issues: 'unavailable',
      scripts: [async (view, done) => {
        view.handleInput('n');
        view.handleInput('alt+i');
        await sleep(40);
        log.picker = screenOf(view);
        view.handleInput('escape');
        view.handleInput('escape');
        await sleep(20);
        view.handleInput('x');
        await sleep(40);
        log.after = screenOf(view);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.picker, /gh CLI not installed/);
    assert.doesNotMatch(log.picker, /#12 Broken pane/);
    // Nothing was created by the form, and the board still sends the card it had.
    assert.equal(tasks().length, 1);
    assert.equal(tasks()[0].status, 'in_progress');
    assert.equal(log.sent.length, 1);
    assert.notEqual(fs.readFileSync(file, 'utf8'), before, 'the send wrote, the escaped view did not');
    assert.deepEqual(log.selects, []);
    assert.deepEqual(log.inputs, []);
  });

  test('a failed issue read leaves the form open with the error and writes nothing', async () => {
    const { ctx, pi, seams, log } = harnessWithIssues({
      issues: ISSUES,
      detail: 'unavailable',
      scripts: [async (view, done) => {
        view.handleInput('n');
        view.handleInput('alt+i');
        await sleep(40);
        view.handleInput('c');
        await sleep(40);
        log.form = screenOf(view);
        view.handleInput('escape');
        view.handleInput('escape');
        await sleep(20);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.form, /gh CLI not installed/);
    assert.match(log.form, /Pick an issue/);
    assert.deepEqual(tasks(), []);
    assert.equal(log.mounts, 1);
  });

  test('i opens the task\'s issue through the seam and keeps the card open', async () => {
    await seed({ title: 'T', issue: 44 });
    const { ctx, pi, seams, log } = harness({
      scripts: [async (view, done) => {
        view.handleInput('i');
        await sleep(40);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.deepEqual(log.openedIssues, [44]);
    assert.deepEqual(log.opened, [], 'no pull request is opened');
    assert.equal(log.mounts, 1);
  });

  test('a task with no issue asks the seam for nothing and writes nothing', async () => {
    await seed({ title: 'T' });
    const before = fs.readFileSync(file, 'utf8');
    const { ctx, pi, seams, log } = harness({ scripts: [async (view, done) => {
      view.handleInput('i');
      await sleep(20);
      done(null);
    }] });
    await openTasksPanel({ ctx, pi, seams });
    assert.deepEqual(log.openedIssues, []);
    assert.deepEqual(log.notices, []);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the journal is byte-identical');
  });

  test('a host that cannot open a browser reports the refusal instead of throwing', async () => {
    await seed({ title: 'T', issue: 44 });
    const { ctx, pi, seams, log } = harness({ scripts: [async (view, done) => {
      view.handleInput('i');
      await sleep(40);
      done(null);
    }] });
    delete seams.openIssue;
    await openTasksPanel({ ctx, pi, seams });
    assert.deepEqual(log.notices, [{ text: 'tasks: this host cannot open an issue', level: 'error' }]);
    assert.equal(log.mounts, 1, 'and the board is still up');
  });

  // S7: the panel answers the selector's two lists — the open issues of this person first,
  // and every open issue when the same key asks for them.
  test('the picker asks for my issues first, and g asks the seam for every open issue (S7)', async () => {
    const { ctx, pi, seams, log } = harnessWithIssues({
      issues: ISSUES,
      allIssues: [...ISSUES, { number: 99, title: 'Everything' }],
      scripts: [async (view, done) => {
        view.handleInput('n');
        view.handleInput('alt+i');
        await sleep(40);
        log.mine = screenOf(view);
        view.handleInput('g');
        await sleep(40);
        log.all = screenOf(view);
        view.handleInput('g');
        await sleep(40);
        log.back = screenOf(view);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.deepEqual(log.issueScopes, ['mine', 'all', 'mine'], 'the panel is asked for the list the box shows');
    assert.match(log.mine, /my issues/);
    assert.match(log.mine, /#12 Broken pane/);
    assert.doesNotMatch(log.mine, /#99/, 'the narrower list is exactly what the first read answered');
    assert.match(log.all, /all issues/);
    assert.match(log.all, /#99 Everything/);
    assert.match(log.back, /my issues/);
    assert.doesNotMatch(log.back, /#99/);
    assert.deepEqual(tasks(), [], 'looking at either list writes nothing');
  });

  // S11: the board knows every card, so an issue another task already holds is not offered —
  // the create view lists the free one and only that one.
  test('an issue another task of this board holds is not offered (S11)', async () => {
    await seed({ title: 'Holder', issue: 12 });
    const { ctx, pi, seams, log } = harnessWithIssues({
      issues: ISSUES,
      scripts: [async (view, done) => {
        view.handleInput('n');
        view.handleInput('alt+i');
        await sleep(40);
        log.picker = screenOf(view);
        view.handleInput('enter');
        await sleep(20);
        log.form = screenOf(view);
        view.handleInput('escape');
        await sleep(20);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    assert.match(log.picker, /#7 Slow board/);
    assert.doesNotMatch(log.picker, /#12 Broken pane/, 'the issue another task holds is absent');
    assert.match(log.form, /issue: #7/, 'and the pick assigns the first issue nobody holds');
  });

  // S12: in the EDIT view's selector the issue the card already holds leads the list, marked as
  // its current one, and `enter` on that row unassigns it — the save then writes `issue: null`
  // through the same journal record as any other edit.
  test('the edit view pins the issue the card holds, and enter on it writes `issue: null` (S12)', async () => {
    await seed({ title: 'T', issue: 12 });
    const { ctx, pi, seams, log } = harnessWithIssues({
      issues: [{ number: 7, title: 'Slow board' }, { number: 12, title: 'Broken pane' }],
      scripts: [async (view, done) => {
        view.handleInput('e');
        view.handleInput('alt+i');
        await sleep(40);
        log.picker = screenOf(view);
        view.handleInput('enter');
        log.form = screenOf(view);
        view.handleInput('ctrl+s');
        view.handleInput('enter');
        await sleep(60);
        log.after = screenOf(view);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    const rows = log.picker.split('\n')
      .filter((line) => /^│ #/.test(line))
      .map((line) => line.slice(2, -1).trim());
    assert.match(log.picker, /Pick an issue for #1.*my issues/);
    assert.equal(rows[0], '#12 Broken pane · current', 'the issue it holds leads the list, marked');
    assert.equal(rows[1], '#7 Slow board');
    assert.match(log.picker, /alt\+u unassign/);
    assert.doesNotMatch(log.form, /issue: #12/, 'enter on the current row clears it, back in the edit view');
    assert.equal(tasks()[0].issue, null);
    const record = journal().at(-1);
    assert.equal(record.op, 'update');
    assert.equal(record.set.issue, null);
    assert.doesNotMatch(log.after, /#12/, 'the card no longer carries the issue');
  });

  // S12: choosing any other row replaces the issue the card holds, and the number the journal
  // records is the picked one — the form's behaviour and the stored record agree.
  test('choosing another issue in the edit view writes the replacement (S12)', async () => {
    await seed({ title: 'T', issue: 12 });
    const { ctx, pi, seams, log } = harnessWithIssues({
      issues: [{ number: 7, title: 'Slow board' }, { number: 12, title: 'Broken pane' }],
      scripts: [async (view, done) => {
        view.handleInput('e');
        view.handleInput('alt+i');
        await sleep(40);
        log.picker = screenOf(view);
        // The issue it holds leads the list, so the other one is the row right below it.
        view.handleInput('down');
        view.handleInput('enter');
        log.form = screenOf(view);
        view.handleInput('ctrl+s');
        view.handleInput('enter');
        await sleep(60);
        log.after = screenOf(view);
        done(null);
      }],
    });
    await openTasksPanel({ ctx, pi, seams });
    const rows = log.picker.split('\n')
      .filter((line) => /^│ #/.test(line))
      .map((line) => line.slice(2, -1).trim());
    assert.equal(rows[0], '#12 Broken pane · current', 'the held issue leads the list');
    assert.match(log.form, /issue: #7/, 'the picked row replaced the one it held');
    assert.doesNotMatch(log.form, /issue: #12/, 'and the old one is gone from the form');
    assert.equal(tasks()[0].issue, 7);
    const record = journal().at(-1);
    assert.equal(record.op, 'update');
    assert.equal(record.set.issue, 7, 'the replacement is what the journal records');
    assert.match(log.after, /#7/, 'the card carries the new issue');
    assert.doesNotMatch(log.after, /#12/, 'and no longer the old one');
  });
});

// S3: the panel hands the mark the create form carries to `saveText` beside the text and the
// related issue. The create flow's `alt+c` is the VIEW's half; what the board half pins here is
// that a form which was never marked writes no `createIssue` field at all — nothing is invented.
describe('a task that must create its issue (S3)', () => {
  test('a create from a form that was never marked carries no createIssue field', async () => {
    const { ctx, pi, seams, log } = harness({ scripts: [async (view, done) => {
      view.handleInput('n');
      for (const char of 'Fix login') view.handleInput(char);
      view.handleInput('ctrl+s');
      view.handleInput('enter');
      await sleep(40);
      done(null);
    }] });
    await openTasksPanel({ ctx, pi, seams });
    assert.deepEqual(log.notices, []);
    assert.equal(tasks()[0].title, 'Fix login');
    assert.equal('createIssue' in tasks()[0], false);
  });
});
