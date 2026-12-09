'use strict';
// S14/B–C verification suite, adopted from the independent verifier's probe: the two rules the login
// itself must keep, asserted at the module boundary a Pi host calls.
//
// B. A cross-account rotation is a specific refusal, not a silent account switch: the stored credential
//    is left byte-identical, and a same-account rotation still works.
// C. Only a POSITIVE absence of the preferred login can reach the other stored login: an unreadable
//    preferred status is a refusal of the preferred login, and the account login is never read then.
const assert = require('node:assert/strict');
const { test } = require('node:test');

const auth = require('../../lib/image-generation/auth.ts');

const token = (accountId) => `h.${Buffer.from(JSON.stringify({
  [auth.ACCOUNT_CLAIM]: { chatgpt_account_id: accountId },
})).toString('base64url')}.s`;

test('S14/B: cross-account rotation is a specific refusal; same-account rotation works', async () => {
  const stored = Object.freeze({ accountId: 'one', access: token('one'), refresh: 'fake-refresh' });
  const snapshot = JSON.stringify(stored);
  const refresh = auth.createImageAuthProvider().auth.oauth.refresh;
  let account = 'two';
  auth.setAuthFetch(async () => new Response(JSON.stringify({
    access_token: token(account), refresh_token: 'fake-rotated', expires_in: 1800,
  })));
  try {
    await assert.rejects(refresh(stored), { code: 'account_mismatch', message: auth.ACCOUNT_MISMATCH_MESSAGE });
    assert.equal(JSON.stringify(stored), snapshot);
    account = 'one';
    assert.equal((await refresh(stored)).accountId, 'one');
  } finally {
    auth.setAuthFetch(null);
  }
});

test('S14/C: only a positive absence can reach the other stored login', async () => {
  const calls = [];
  const registry: any = {
    getProviderAuth(id) {
      calls.push(id);
      if (id === 'openai-codex') return { source: 'OAuth', auth: { apiKey: token('fallback') } };
      return undefined;
    },
  };
  await assert.rejects(auth.resolveImageAuth({ modelRegistry: registry }), {
    code: 'relogin_required', login: 'preferred',
  });
  assert.deepEqual(calls.splice(0), ['codex-images']);
  registry.getProviderAuthStatus = () => ({ configured: false });
  const resolved = await auth.resolveImageAuth({ modelRegistry: registry });
  assert.equal(resolved.login, 'fallback');
  assert.equal(resolved.accountId === 'fallback', true);
  assert.deepEqual(calls, ['codex-images', 'openai-codex']);
});
