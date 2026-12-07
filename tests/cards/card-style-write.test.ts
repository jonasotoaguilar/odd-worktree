'use strict';
// The WRITE side of the card style: the package's own switch writes the SAME
// strict document the host writes, into the home the reader resolves, and it
// refuses to write at all while a host is present — the choice is the host's
// then, and a document the host would not reread would only drift from what it
// shows.
//
// Every case goes through the module's public surface: `writeCardStyle` and then
// `resolveCardStyle`, so the round trip is proved instead of assumed. Every home
// is a scratch directory, and the slot and the environment are restored after
// every case, so no case reads or writes the real user's preference and one case
// can never decide another's style.
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { homedir, tmpdir } = require('node:os');
const { join } = require('node:path');
const {
	CARD_STYLE,
	CARD_STYLE_FILE,
	CARD_STYLE_SCHEMA,
	CARD_STYLE_SLOT,
	resolveCardStyle,
	writeCardStyle,
} = require('../../lib/cards/card-style.ts');

const DOCUMENT = (style) => `{"schema":${JSON.stringify(CARD_STYLE_SCHEMA)},"style":${JSON.stringify(style)}}\n`;

let scratch;
const homeOf = (name) => join(scratch, name);
const documentIn = (home) => join(home, CARD_STYLE_FILE);

function newHome(name) {
	const home = homeOf(name);
	mkdirSync(home, { recursive: true });
	return home;
}

const savedEnv = {
	GENTLE_PI_CONFIG_HOME: process.env.GENTLE_PI_CONFIG_HOME,
	GENTLE_SHELL_CONFIG_HOME: process.env.GENTLE_SHELL_CONFIG_HOME,
};

function restoreEnv() {
	for (const [key, value] of Object.entries(savedEnv)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
}

function useSlot(value) {
	if (value === undefined) delete globalThis[CARD_STYLE_SLOT];
	else globalThis[CARD_STYLE_SLOT] = value;
}

before(() => {
	scratch = mkdtempSync(join(tmpdir(), 'odd-card-style-write-'));
});

beforeEach(() => {
	useSlot(undefined);
	delete process.env.GENTLE_PI_CONFIG_HOME;
	delete process.env.GENTLE_SHELL_CONFIG_HOME;
});

afterEach(() => {
	useSlot(undefined);
	restoreEnv();
});

after(() => {
	rmSync(scratch, { recursive: true, force: true });
});

// ---- what lands on disk ----

test('the write side writes the host document and reports what it wrote', () => {
	assert.equal(typeof writeCardStyle, 'function');
	const home = newHome('writes');
	assert.deepEqual(writeCardStyle(CARD_STYLE.NEON, { GENTLE_PI_CONFIG_HOME: home }), {
		ok: true,
		style: CARD_STYLE.NEON,
		globalFile: documentIn(home),
	});
	assert.equal(readFileSync(documentIn(home), 'utf8'), DOCUMENT(CARD_STYLE.NEON));
});

test('the document is byte for byte the one the host writes, and the reader accepts it', () => {
	const home = newHome('bytes');
	for (const style of [CARD_STYLE.NEON, CARD_STYLE.FLOAT]) {
		const result = writeCardStyle(style, { GENTLE_PI_CONFIG_HOME: home });
		assert.equal(result.ok, true);
		assert.equal(
			readFileSync(documentIn(home), 'utf8'),
			DOCUMENT(style),
			'the schema, the style and one trailing newline, in that order, and nothing else',
		);
		assert.deepEqual(Object.keys(JSON.parse(readFileSync(documentIn(home), 'utf8'))), ['schema', 'style']);

		const resolution = resolveCardStyle({ gentlePiConfigHome: home });
		assert.deepEqual(
			resolution,
			{ style, source: 'file', reason: null, slot: undefined, globalFile: documentIn(home) },
			'the reader answers with the document it just wrote',
		);
	}
});

test('the write lands in the home the reader resolves, in the same order', () => {
	const piHome = newHome('env-pi');
	const shellHome = newHome('env-shell');

	// An explicit environment wins over both env vars, and over the user default.
	assert.equal(writeCardStyle(CARD_STYLE.NEON, { GENTLE_PI_CONFIG_HOME: piHome }).ok, true);
	assert.equal(readFileSync(documentIn(piHome), 'utf8'), DOCUMENT(CARD_STYLE.NEON));
	assert.equal(readdirSync(shellHome).length, 0, 'the shell home was not written');

	// The live environment, when no environment is passed: `GENTLE_PI_CONFIG_HOME` first.
	process.env.GENTLE_PI_CONFIG_HOME = piHome;
	process.env.GENTLE_SHELL_CONFIG_HOME = shellHome;
	assert.equal(writeCardStyle(CARD_STYLE.FLOAT).ok, true);
	assert.equal(readFileSync(documentIn(piHome), 'utf8'), DOCUMENT(CARD_STYLE.FLOAT));
	assert.equal(resolveCardStyle().style, CARD_STYLE.FLOAT, 'and the reader sees it');

	// Then the shell's own home, so a machine with only that one set is written there.
	delete process.env.GENTLE_PI_CONFIG_HOME;
	assert.equal(writeCardStyle(CARD_STYLE.NEON).ok, true);
	assert.equal(readFileSync(documentIn(shellHome), 'utf8'), DOCUMENT(CARD_STYLE.NEON));
	assert.equal(resolveCardStyle().globalFile, documentIn(shellHome));

	// And with neither set, the user default the reader falls back to.
	delete process.env.GENTLE_SHELL_CONFIG_HOME;
	const defaultFile = join(homedir(), '.pi', 'gentle-ai', CARD_STYLE_FILE);
	assert.equal(resolveCardStyle().globalFile, defaultFile, 'the reader resolves the user default');
});

test('the directory is created when it is missing, and no temporary file is left behind', () => {
	const home = homeOf('nested/deeper');
	assert.equal(writeCardStyle(CARD_STYLE.NEON, { GENTLE_PI_CONFIG_HOME: home }).ok, true);
	assert.equal(readFileSync(documentIn(home), 'utf8'), DOCUMENT(CARD_STYLE.NEON));
	assert.deepEqual(readdirSync(home), [CARD_STYLE_FILE], 'the document, and no `.tmp` beside it');

	// A second write replaces the document without leaving the first one's temporary behind.
	assert.equal(writeCardStyle(CARD_STYLE.FLOAT, { GENTLE_PI_CONFIG_HOME: home }).ok, true);
	assert.deepEqual(readdirSync(home), [CARD_STYLE_FILE]);
	assert.equal(readFileSync(documentIn(home), 'utf8'), DOCUMENT(CARD_STYLE.FLOAT));
});

// ---- refusals ----

test('a host owns the switch: the write is refused and nothing is written', () => {
	const home = newHome('host');
	useSlot(CARD_STYLE.NEON);

	assert.deepEqual(
		writeCardStyle(CARD_STYLE.FLOAT, { GENTLE_PI_CONFIG_HOME: home }),
		{ ok: false, reason: 'host' },
	);
	assert.deepEqual(readdirSync(home), [], 'no document and no temporary file');
	assert.equal(globalThis[CARD_STYLE_SLOT], CARD_STYLE.NEON, 'the host slot is not written either');

	// An existing document is left byte for byte as it was.
	const kept = newHome('host-existing');
	writeFileSync(documentIn(kept), DOCUMENT(CARD_STYLE.FLOAT));
	assert.deepEqual(writeCardStyle(CARD_STYLE.NEON, { GENTLE_PI_CONFIG_HOME: kept }), {
		ok: false,
		reason: 'host',
	});
	assert.equal(readFileSync(documentIn(kept), 'utf8'), DOCUMENT(CARD_STYLE.FLOAT));

	// The host's own answer still wins over that document, which is why the write is refused.
	assert.equal(resolveCardStyle({ gentlePiConfigHome: kept }).style, CARD_STYLE.NEON);
});

test('a slot holding no known style is not a host: the write proceeds', () => {
	const home = newHome('slot-unknown');
	for (const value of ['outline', '', 0, null, {}, [], 'NEON']) {
		useSlot(value);
		const result = writeCardStyle(CARD_STYLE.NEON, { GENTLE_PI_CONFIG_HOME: home });
		assert.equal(result.ok, true, `a slot holding ${JSON.stringify(value)} decides nothing`);
		assert.equal(readFileSync(documentIn(home), 'utf8'), DOCUMENT(CARD_STYLE.NEON));
		assert.equal(resolveCardStyle({ gentlePiConfigHome: home }).style, CARD_STYLE.NEON, 'the document answers');
	}
});

test('an unknown style is refused and writes nothing', () => {
	const home = newHome('invalid');
	writeFileSync(documentIn(home), DOCUMENT(CARD_STYLE.FLOAT));

	for (const style of ['ultraviolet', 'NEON', 'FLOAT', '', ' neon', 1, null, undefined, {}, [], true]) {
		assert.deepEqual(
			writeCardStyle(style, { GENTLE_PI_CONFIG_HOME: home }),
			{ ok: false, reason: 'invalid' },
			`${JSON.stringify(style)} is not a card style`,
		);
		assert.equal(readFileSync(documentIn(home), 'utf8'), DOCUMENT(CARD_STYLE.FLOAT), 'the document is untouched');
	}
	assert.deepEqual(readdirSync(home), [CARD_STYLE_FILE], 'no temporary file was created');
});

test('a write failure reports io and leaves the document that is already there', () => {
	// Something other than a writable document sits at the path: the temporary file is written and
	// the rename onto a directory is refused, so the target is left exactly as it was.
	const home = newHome('io');
	const occupant = documentIn(home);
	mkdirSync(occupant);
	writeFileSync(join(occupant, 'marker'), 'kept');

	assert.deepEqual(writeCardStyle(CARD_STYLE.NEON, { GENTLE_PI_CONFIG_HOME: home }), { ok: false, reason: 'io' });
	assert.deepEqual(readdirSync(home), [CARD_STYLE_FILE], 'the failed write left no temporary file behind');
	assert.equal(readFileSync(join(occupant, 'marker'), 'utf8'), 'kept', 'and the occupant is untouched');

	// A home that cannot be created at all is the same answer, not an exception.
	const blocked = homeOf('blocked');
	writeFileSync(blocked, 'not a directory');
	assert.deepEqual(writeCardStyle(CARD_STYLE.NEON, { GENTLE_PI_CONFIG_HOME: join(blocked, 'home') }), {
		ok: false,
		reason: 'io',
	});
	assert.equal(readFileSync(blocked, 'utf8'), 'not a directory');
});

test('it never throws, whatever it is handed', () => {
	const home = newHome('hostile');
	writeFileSync(documentIn(home), DOCUMENT(CARD_STYLE.NEON));
	useSlot(CARD_STYLE.FLOAT);
	const homes = [home, documentIn(home), join(home, 'absent'), '', 42, null, undefined, {}];
	for (const gentlePiConfigHome of homes) {
		for (const style of [CARD_STYLE.NEON, 'ultraviolet', undefined]) {
			assert.doesNotThrow(() => {
				const result = writeCardStyle(style, { GENTLE_PI_CONFIG_HOME: gentlePiConfigHome });
				assert.equal(typeof result.ok, 'boolean');
			});
		}
	}
	for (const env of [undefined, null, 42, 'x', {}, []]) {
		assert.doesNotThrow(() => writeCardStyle(CARD_STYLE.NEON, env));
	}
	// A host is present in this case, so every one of those calls was refused and nothing changed.
	assert.equal(readFileSync(documentIn(home), 'utf8'), DOCUMENT(CARD_STYLE.NEON));
	assert.equal(globalThis[CARD_STYLE_SLOT], CARD_STYLE.FLOAT, 'the slot is read, never written');
});
