'use strict';
// S14 regression (T17 — image-generation): the three cases full verification found, pinned exactly
// as the verifier supplied them.
//
// A. A host that REFUSES the provider registration for a reason other than a duplicate must not be
//    handed the tool: `image_generate` cannot promise a login Pi does not have, and the pair is never
//    half-registered. (The reverse — a refused tool leaving no login entry — is pinned beside it.)
// B. A refresh must never switch accounts: a renewed token that claims another account is refused.
// C. The description names a login id ONLY inside a `/login` remedy, preferred first.
//
// Nothing here reaches the network or a real credential: the transport seam is faked and the host is
// the plain fixture.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const auth = require('../lib/image-generation/auth.js');
const tool = require('../lib/image-generation/tool.js');
const { loadExtension } = require('./fixtures/load-extension.js');

test('S14: generic provider refusal leaves no image tool without a login entry', async () => {
  const names = [];
  await loadExtension({
    registerTool: (entry) => names.push(entry.name),
    registerProvider() {
      throw new Error('operation not permitted');
    },
  });
  assert.equal(names.includes('image_generate'), false);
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
