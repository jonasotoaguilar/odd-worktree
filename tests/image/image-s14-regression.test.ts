'use strict';
// S14 regression (T17 — image-generation): the cases full verification found, kept as the verifier
// supplied them except where a case encoded a host contract Pi 1.8 does not have.
//
// A. AMENDED (see the source evidence in the Log of `odd/tasks/image-generation.md`): the original
//    case assumed a factory `registerProvider` whose refusal could be attributed (duplicate vs
//    permission) and rolled back. Pi 1.8 has neither: the factory write is queued and applied blind,
//    `ExtensionAPI` exposes no registry, and `unregisterProvider` removes another extension's entry
//    without an owner check. What is pinned instead is the contract the host does offer — the factory
//    writes the tool only, and ONE session_start event registers the native login after asking
//    `ctx.modelRegistry.getProvider`, never overwriting and never removing anything.
// B. A refresh must never switch accounts: a renewed token that claims another account is refused.
// C. The description names a login id ONLY inside a `/login` remedy, preferred first, and every
//    refusal names only the remedy the state it reports can actually reach: the preferred login when
//    the preferred login is present but unusable (blank or claimless token, failed lookup, a rejected
//    request), and the account login when the preferred login is genuinely absent and THAT one fails.
//    T26 (S15) adds the last state: with NEITHER login present there is no ready provider at all, so
//    the tool answers the no-provider sentence and resolves no credential.
//
// Nothing here reaches the network or a real credential: the transport seam is faked and the host is
// the plain fixture.

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const auth = require('../../lib/image-generation/auth.ts');
const tool = require('../../lib/image-generation/tool.ts');
const { loadExtension } = require('../fixtures/load-extension.ts');
const { assertSameText, assertTextOmits } = require('../_support/redaction.ts');

// A. AMENDED for the CONFIRMED Pi 1.8 contract (source evidence in the Log of
//    `odd/tasks/image-generation.md`): the factory has no registry, a factory `registerProvider` is
//    queued and applied BLIND (a duplicate id silently merges/overwrites another extension's), a
//    deferred flush failure is not observable, and `unregisterProvider` deletes entries without an
//    owner check. The verifier's original case assumed a factory refusal could be attributed and
//    undone; it is replaced by the contract the host actually offers — the factory writes the tool
//    only, and ONE session_start event registers the native login when `ctx.modelRegistry` cannot
//    show that id.
test('S14: the factory writes no provider, and the login lands once at session start when absent', async () => {
  const providers = [];
  const { tools, hooks } = await loadExtension({ registerProvider: (provider) => providers.push(provider.id) });
  assert.deepEqual(providers, [], 'a factory registration would be queued and applied blind');
  assert.equal(tools.has('image_generate'), true, 'the tool is registered once, at the factory');
  // The count, not a proxy: whatever other units attach, exactly ONE session_start handler is this
  // package's image login — the one that writes `codex-images` when the registry reports no login.
  let imageHandlers = 0;
  for (const [event, handler] of hooks) {
    if (event !== 'session_start') continue;
    const before = providers.length;
    try {
      handler({ reason: 'startup' }, { modelRegistry: { getProvider: () => undefined } });
    } catch {
      // Another unit's session handler needs a fuller ctx; only this package's write is counted.
    }
    if (providers.slice(before).includes('codex-images')) imageHandlers += 1;
  }
  assert.equal(imageHandlers, 1, 'exactly one image login handler is attached');
  assert.deepEqual(providers.filter((id) => id === 'codex-images'), ['codex-images'], 'and it registers once, when the registry could not show it');
});

test('S14: an existing id or an unreadable registry is never overwritten, and nothing is removed', async () => {
  const cases = [
    ['another extension owns the id', { getProvider: (id) => ({ id }) }],
    ['a composed provider serves it', { getProvider: () => ({ models: [] }) }],
    ['the lookup throws', { getProvider: () => { throw new Error('registry-internal-detail'); } }],
    ['the registry exposes no lookup', {}],
    ['there is no registry', undefined],
  ];
  for (const [label, modelRegistry] of cases) {
    const providers = [];
    const removed = [];
    const { hooks } = await loadExtension({
      registerProvider: (provider) => providers.push(provider.id),
      unregisterProvider: (id) => removed.push(id),
    });
    for (const [event, handler] of hooks) {
      if (event !== 'session_start') continue;
      try {
        handler({ reason: 'startup' }, { modelRegistry });
      } catch {
        // Another unit's handler; only this package's writes are counted.
      }
    }
    assert.deepEqual(providers, [], `${label}: nothing is written`);
    assert.deepEqual(removed, [], `${label}: and nothing is removed`);
  }
});

test('S14: refresh refuses a credential for a different account', async () => {
  const jwt = (id) => `x.${Buffer.from(JSON.stringify({
    [auth.ACCOUNT_CLAIM]: { chatgpt_account_id: id },
  })).toString('base64url')}.x`;
  auth.setAuthFetch(async () => new Response(JSON.stringify({
    access_token: jwt('different-account'),
    refresh_token: 'mock-rotated',
    expires_in: 1800,
  })));
  try {
    await assert.rejects(auth.createImageAuthProvider().auth.oauth.refresh({
      access: jwt('original-account'),
      accountId: 'original-account',
      refresh: 'mock-refresh',
    }), (error) => !('stack' in error));
  } finally {
    auth.setAuthFetch(null);
  }
});

test('S14: tool description names login IDs only in ordered remedies', () => {
  const description = tool.createImageGenerateTool({}).description;
  const first = description.indexOf('/login codex-images');
  assert.ok(first >= 0 && first < description.indexOf('/login openai-codex'));
  assert.doesNotMatch(
    description.replaceAll('/login codex-images', '').replaceAll('/login openai-codex', ''),
    /codex-images|openai-codex/,
  );
});

// ---------------------------------------------------------------------------------------------------
// Blocker C: the remedy names the login that actually failed.
//
// The five states, each run through the REAL resolver and the REAL transport with Pi's registry and
// `fetch` faked, so what is observed is the shipped wiring and not a stub's opinion. Every case
// records which provider was asked, in which order, and whether anything was dispatched.
// ---------------------------------------------------------------------------------------------------

const ENDPOINT = 'https://chatgpt.com/backend-api/codex/responses';
const ACCOUNT_ID = 'acct-regression-1';
const claims = (extra) => `h.${Buffer.from(JSON.stringify({ sub: 'user-1', ...extra })).toString('base64url')}.s`;
const THE_TOKEN = claims({ [auth.ACCOUNT_CLAIM]: { chatgpt_account_id: ACCOUNT_ID } });
const CLAIMLESS = claims({});

// The sentences, verbatim: one remedy per state, and the one that state can reach.
const BOTH = 'image generation needs the ChatGPT subscription login. Run /login codex-images and retry, or use the ChatGPT/Codex account login Pi already holds (/login openai-codex); no other billing is used.';
const PREFERRED = 'image generation needs its image login renewed. Run /login codex-images again and retry; no other billing is used.';
const FALLBACK = 'image generation needs the account login renewed. Run /login openai-codex again and retry; no other billing is used.';
const PRE_PREFERRED = `image generation cannot use the stored token: it carries no subscription account. Run /login codex-images again and retry; no other billing is used. Nothing was sent.`;
const PRE_FALLBACK = `image generation cannot use the stored token: it carries no subscription account. Run /login openai-codex again and retry; no other billing is used. Nothing was sent.`;
const REJECTED_PREFERRED = 'image generation was rejected. Run /login codex-images again and retry; no other billing is used.';
const REJECTED_FALLBACK = 'image generation was rejected. Run /login openai-codex again and retry; no other billing is used.';

const scratch = [];
after(() => {
  for (const dir of scratch) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the OS temp directory cleans what it cannot */ }
  }
});

// Pi's registry, faked at its two boundaries. `state` is what each provider id answers:
//   { kind: 'absent' }             a successful read that reports no login
//   { kind: 'blank' }              a present credential with no token at all
//   { kind: 'claimless' }          a token that identifies no subscription account
//   { kind: 'throws' }             a read that fails
//   { kind: 'token', token }       a usable OAuth credential
function registry(state) {
  const authReads = [];
  const statusReads = [];
  return {
    authReads,
    statusReads,
    getProviderAuth(id) {
      authReads.push(id);
      const answer = state[id] ?? { kind: 'absent' };
      if (answer.kind === 'throws') return Promise.reject(new Error('registry-internal-detail'));
      if (answer.kind === 'absent') return Promise.resolve(undefined);
      if (answer.kind === 'blank') return Promise.resolve({ source: 'OAuth', auth: { apiKey: '' } });
      if (answer.kind === 'claimless') return Promise.resolve({ source: 'OAuth', auth: { apiKey: CLAIMLESS } });
      return Promise.resolve({ source: 'OAuth', auth: { apiKey: answer.token } });
    },
    getProviderAuthStatus(id) {
      statusReads.push(id);
      const present = (state[id] ?? { kind: 'absent' }).kind !== 'absent';
      // S32: Pi reports a stored credential and never an `oauth` source, and a stored credential that
      // does not resolve is `configured: false` with `source: 'stored'`.
      return present ? { configured: true, source: 'stored' } : { configured: false, source: 'stored' };
    },
    isUsingOAuth(model) {
      // The subscription ids are OAuth-only logins: every state above is a login or its absence.
      return model.provider === 'codex-images' || model.provider === 'openai-codex';
    },
  };
}

// The one outbound seam. A 401 answer is the backend rejecting the credential it was sent.
function stubFetch(status) {
  const calls = [];
  globalThis.fetch = (async (url, init) => {
    calls.push({ url, init });
    return { status, ok: status >= 200 && status < 300, text: async () => 'native transport detail', body: { cancel: () => {} } };
  }) as any;
  return calls;
}

async function callThroughRealWiring(state, { fetchStatus = 0 } = {}) {
  const agentRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-s14-'));
  scratch.push(agentRoot);
  const modelRegistry = registry(state);
  const calls = fetchStatus === 0 ? stubFetch(0) : stubFetch(fetchStatus);
  const realFetch = globalThis.fetch;
  try {
    const subject = tool.createImageGenerateTool({ env: { PI_CODING_AGENT_DIR: agentRoot } });
    const result = await subject.execute('call-1', { prompt: 'a red fox' }, undefined, undefined, {
      cwd: process.cwd(),
      modelRegistry,
      sessionManager: { getSessionId: () => 's14-session' },
    });
    const text = result.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
    return { result, text, calls, modelRegistry, agentRoot };
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('S14: a preferred login that is present but unusable names the preferred remedy, and only it', async () => {
  for (const [label, state, expected] of [
    ['a blank OAuth token', { 'codex-images': { kind: 'blank' } }, PREFERRED],
    ['a token with no account claim', { 'codex-images': { kind: 'claimless' } }, PRE_PREFERRED],
    ['a lookup that failed', { 'codex-images': { kind: 'throws' } }, PREFERRED],
  ]) {
    const { result, text, calls, modelRegistry } = await callThroughRealWiring(state);
    assert.equal(result.isError, true, label);
    assertSameText(text, expected);
    assertTextOmits(text, /\/login openai-codex/, `${label}: the account login is never offered for a preferred failure`);
    assert.equal(calls.length, 0, `${label}: nothing is dispatched`);
    // The preferred login is read first, and the fallback is never reached after a preferred failure.
    assert.equal(modelRegistry.authReads[0], 'codex-images', `${label}: the preferred login is read first`);
    assert.equal(modelRegistry.authReads.includes('openai-codex'), false, `${label}: and the fallback is never read`);
  }
});

test('S14: a fallback failure after genuine absence names the account login, and only it', async () => {
  for (const [label, state, expected] of [
    ['a blank OAuth token', { 'codex-images': { kind: 'absent' }, 'openai-codex': { kind: 'blank' } }, FALLBACK],
    ['a token with no account claim', { 'codex-images': { kind: 'absent' }, 'openai-codex': { kind: 'claimless' } }, PRE_FALLBACK],
    ['a lookup that failed', { 'codex-images': { kind: 'absent' }, 'openai-codex': { kind: 'throws' } }, FALLBACK],
  ]) {
    const { result, text, calls, modelRegistry } = await callThroughRealWiring(state);
    assert.equal(result.isError, true, label);
    assertSameText(text, expected);
    assertTextOmits(text, /\/login codex-images/, `${label}: the preferred remedy is not offered for a fallback failure`);
    assert.equal(calls.length, 0, `${label}: nothing is dispatched`);
    assert.deepEqual(modelRegistry.authReads, ['codex-images', 'openai-codex'],
      `${label}: the preferred login, then the account login, and only in that order`);
  }
});

// T26 (S15) supersedes the "both remedies" state at the TOOL boundary: with no login at all there is
// no ready provider, so the selection is empty and the answer is the no-provider sentence — which
// names where to configure one instead of a login this tool could not resolve.
test('S14: no login at all is the no-provider sentence, and no credential is read', async () => {
  const { result, text, calls, modelRegistry } = await callThroughRealWiring({});
  assert.equal(result.isError, true);
  assertSameText(text, 'image_generate has no image provider configured: connect one with /login or add an API key in Pi, or install a local model with /image-generation. Nothing was sent.');
  assert.equal(calls.length, 0, 'nothing is dispatched');
  assert.deepEqual(modelRegistry.authReads, [], 'and no login is resolved at all');
});

test('S14: a rejected preferred credential names the preferred remedy, after exactly one dispatch', async () => {
  const { result, text, calls } = await callThroughRealWiring(
    { 'codex-images': { kind: 'token', token: THE_TOKEN } },
    { fetchStatus: 401 },
  );
  assert.equal(result.isError, true);
  assertSameText(text, REJECTED_PREFERRED);
  assertTextOmits(text, /\/login openai-codex/, 'the account login is never offered for a rejected preferred credential');
  assert.equal(calls.length, 1, 'one dispatch, no retry');
  assert.equal(calls[0].url, ENDPOINT, 'and only to the one fixed route');
  assert.equal(calls[0].init.headers.authorization === `Bearer ${THE_TOKEN}`, true, 'carrying the preferred credential');
});

test('S14: a rejected fallback credential names the account remedy, after exactly one dispatch', async () => {
  const { result, text, calls } = await callThroughRealWiring(
    { 'codex-images': { kind: 'absent' }, 'openai-codex': { kind: 'token', token: THE_TOKEN } },
    { fetchStatus: 401 },
  );
  assert.equal(result.isError, true);
  assertSameText(text, REJECTED_FALLBACK);
  assertTextOmits(text, /\/login codex-images/, 'the preferred remedy is not offered for a rejected fallback credential');
  assert.equal(calls.length, 1, 'one dispatch, no retry');
  assert.equal(calls[0].init.headers.authorization === `Bearer ${THE_TOKEN}`, true, 'carrying the account credential');
});
