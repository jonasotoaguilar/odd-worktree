'use strict';
// S32 (T33 — image-generation): the guard that stops this package's readiness tests from drifting
// away from the host again.
//
// The bug this pins: `providers/index.ts` classified `oauth`/`oauth2`/`oidc` as login sources and
// `env`/`command`/`api-key`/… as key sources, but Pi 1.8 never sends any of those from
// `getProviderAuthStatus`. It sends exactly the six literals its own `AuthStatus` declares, and the
// login/key question is a second read. So this test reads Pi's OWN declaration out of the installed
// package and fails when its `source` union gains or loses a value this reader does not classify.
//
// It reads the host's published TypeScript declaration only (never a credential, a settings document
// or anything under the agent directory but `install/releases/<version>/node_modules/…`), and it
// SKIPS with a stated reason when no Pi install is present or the declaration cannot be parsed — a
// silent pass here would restore exactly the drift it exists to prevent.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const providers = require('../../lib/image-generation/providers/index.ts');

const PACKAGE = '@earendil-works/pi-coding-agent';
const DECLARATION = path.join('dist', 'core', 'provider-composer.d.ts');

// `<agent dir>` is Pi's own: the environment variable when the shell sets it, else the default home.
function agentDir() {
  const fromEnv = typeof process.env.PI_CODING_AGENT_DIR === 'string' ? process.env.PI_CODING_AGENT_DIR.trim() : '';
  return fromEnv.length > 0 ? fromEnv : path.join(os.homedir(), '.pi', 'agent');
}

// Structured versions sort numerically; anything else (a `next` tag, a stray file) is not a release.
function versionOf(name) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-.*)?$/.exec(name);
  return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])];
}

function newestFirst(names) {
  return names
    .map((name) => ({ name, version: versionOf(name) }))
    .filter((entry) => entry.version !== null)
    .sort((left, right) => {
      for (let index = 0; index < 3; index += 1) {
        if (left.version[index] !== right.version[index]) return right.version[index] - left.version[index];
      }
      return 0;
    })
    .map((entry) => entry.name);
}

// The newest installed Pi's `AuthStatus` declaration, or a stated reason there is none to read.
function locateDeclaration() {
  const root = path.join(agentDir(), 'install', 'releases');
  let releases;
  try {
    releases = fs.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return { text: null, reason: `no Pi install found: ${root} does not exist on this machine` };
  }
  const ordered = newestFirst(releases);
  if (ordered.length === 0) {
    return { text: null, reason: `no Pi release found under ${root}: ${releases.length === 0 ? 'the directory is empty' : 'no version directory'}` };
  }
  for (const release of ordered) {
    const file = path.join(root, release, 'node_modules', PACKAGE, DECLARATION);
    try {
      const text = fs.readFileSync(file, 'utf8');
      return { text, file, release };
    } catch {
      /* try the next release: an older install may still carry the declaration */
    }
  }
  return { text: null, reason: `no ${DECLARATION} found in any installed Pi release under ${root}` };
}

// The `source?:` union of `AuthStatus`, read with a regex because this is a declaration file and the
// point is to read what Pi says, not a copy of it.
function declaredSources(declaration) {
  const authStatus = /export\s+type\s+AuthStatus\s*=\s*\{([\s\S]*?)\n\};/.exec(declaration);
  if (authStatus === null) return null;
  const union = /\bsource\?:\s*([^;]+);/.exec(authStatus[1]);
  if (union === null) return null;
  const literals = [...union[1].matchAll(/"([^"]+)"|'([^']+)'/g)].map((match) => match[1] ?? match[2]);
  return literals.length === 0 ? null : literals;
}

const located = locateDeclaration();
const declared = located.text === null ? null : declaredSources(located.text);
const skipReason = located.text === null
  ? located.reason
  : declared === null
    ? `the AuthStatus declaration in ${located.file} could not be parsed`
    : false;

test('every real credential source Pi declares is classified by this reader, and nothing else is', { skip: skipReason }, () => {
  const classified = providers.classifiedSources();
  assert.equal(Array.isArray(classified), true, 'the reader lists its real sources');
  assert.equal(new Set(classified).size, classified.length, 'and lists each one once');

  for (const source of declared) {
    assert.ok(classified.includes(source), `${located.release} declares the source "${source}", which this reader does not classify`);
    assert.notEqual(source, 'oauth', 'Pi never answers `oauth`: a stored OAuth login is `stored` plus isUsingOAuth');
  }
  for (const source of classified) {
    assert.ok(declared.includes(source), `this reader classifies "${source}", which ${located.release} no longer declares`);
  }
});

test('each declared source really classifies as an existing credential, not just as a listed name', { skip: skipReason }, () => {
  // A source the reader lists but cannot classify would leave the user in the same place as the bug:
  // `no login` / `no key` for a credential Pi really holds. So every declared literal is answered
  // through the public readers, on both provider kinds.
  for (const source of declared) {
    const keyProvider = {
      getProviderAuthStatus: (id) => (id === 'openai' ? { configured: true, source } : {}),
      isUsingOAuth: () => false,
    };
    const keyDefinition = providers.DEFINITIONS.find((definition) => definition.id === 'openai');
    assert.equal(
      providers.statusFor(keyDefinition, keyProvider),
      providers.STATUS.READY,
      `a configured "${source}" key makes openai ready`,
    );

    const login = {
      getProviderAuthStatus: (id) => (id === 'codex-images' ? { configured: true, source } : {}),
      isUsingOAuth: () => true,
    };
    assert.equal(
      providers.subscriptionStatus(login),
      providers.STATUS.READY,
      `a configured "${source}" OAuth login makes the subscription ready`,
    );
  }
});

test('a configured:false credential is absent for every provider kind, whatever its source says', { skip: skipReason }, () => {
  // Pi reports `{ configured: false, source: 'stored' }` for a stored credential that does not
  // resolve; that is an absence, never a reason to claim a credential exists.
  for (const source of declared) {
    const keyProvider = {
      getProviderAuthStatus: () => ({ configured: false, source }),
      isUsingOAuth: () => false,
    };
    const keyDefinition = providers.DEFINITIONS.find((definition) => definition.id === 'openai');
    assert.equal(providers.statusFor(keyDefinition, keyProvider), providers.STATUS.NO_KEY, source);
    assert.equal(providers.subscriptionStatus(keyProvider), providers.STATUS.NO_LOGIN, source);
  }
});
