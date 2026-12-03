'use strict';
// T5 (S2–S6 — image-generation): the ONE image credential this package uses.
//
// Contract under test:
// - ONE provider id, `openai-codex`, read through Pi's own registry. The package registers no
//   provider and runs no login of its own: the owned provider, its authorize/token exchange,
//   PKCE, loopback listener, refresh, toAuth and `registerImageAuth` are deleted, and no network
//   seam remains in this module.
// - Only an `OAuth` credential is accepted. A stored API key, an environment key, `openai`
//   plan-sharing or any other source is refused, and there is no second provider to fall back to.
// - The account routing hint comes from that access token's own `https://api.openai.com/auth`
//   claim; without it the credential fails closed before dispatch and no account is borrowed.
// - The success shape is `{ accessToken, accountId }` and every failure is one fixed code with one
//   fixed sentence naming the Codex login Pi offers — never a login of this package.
//
// Nothing here reads a credential file or reaches the network: the registry is a fake.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const {
  ACCOUNT_CLAIM,
  ACCOUNT_MISSING_MESSAGE,
  CANCELLED_MESSAGE,
  LOGIN_REQUIRED_MESSAGE,
  PROVIDER_ID,
  RELOGIN_REQUIRED_MESSAGE,
  accountIdFromJwt,
  resolveImageAuth,
} = require('../lib/image-generation/auth.js');

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

/** A JWT-shaped string; the module reads the payload and nothing else. */
function jwt(claims) {
  return `${base64url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${base64url(JSON.stringify(claims))}.${base64url('signature')}`;
}

function accountToken(accountId) {
  return jwt({ sub: 'user-1', [ACCOUNT_CLAIM]: { chatgpt_account_id: accountId } });
}

const ACCESS_TOKEN = 'synthetic-access-token-not-a-real-credential';

// Every refusal is one fixed sentence. The ONE provider id a refusal may carry is the Codex login
// Pi offers, and only inside the remedy that names it: nothing outside that remedy may read as a
// provider, an account or a login of this package.
const REMEDY = '/login openai-codex';
const PROVIDER_ID_LIKE = /[a-z][a-z0-9]*(?:-[a-z0-9]+)+/;
function outsideRemedy(message) {
  return message.split(REMEDY).join('');
}

async function rejectsSanitized(promise, { code, message, name, secret }) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof Error, 'a sanitized Error is thrown');
    if (code !== undefined) assert.equal(error.code, code);
    if (message !== undefined) assert.equal(error.message, message);
    if (name !== undefined) assert.equal(error.name, name);
    if (secret !== undefined) assert.ok(!error.message.includes(secret), `the error must not carry ${secret}`);
    return true;
  });
}

function registry({ resolved, status, throws } = {}) {
  const calls = { auth: 0, status: 0 };
  return {
    calls,
    async getProviderAuth(provider) {
      calls.auth += 1;
      assert.equal(provider, PROVIDER_ID);
      if (throws) throw throws;
      return resolved;
    },
    getProviderAuthStatus(provider) {
      calls.status += 1;
      assert.equal(provider, PROVIDER_ID);
      return status;
    },
  };
}

describe('resolveImageAuth', () => {
  test('reads only the Codex OAuth credential Pi already holds', async () => {
    const access = accountToken('acct-1');
    const modelRegistry = registry({ resolved: { auth: { apiKey: access }, source: 'OAuth' } });

    assert.deepEqual(await resolveImageAuth({ modelRegistry }, new AbortController().signal), {
      accessToken: access,
      accountId: 'acct-1',
    });
    assert.equal(PROVIDER_ID, 'openai-codex', 'one credential source, and it is Pi\'s');
    assert.equal(modelRegistry.calls.auth, 1, 'one provider is asked, once');
  });

  test('reports the exact missing-login error, naming the login Pi offers', async () => {
    const modelRegistry = registry({ resolved: undefined, status: { configured: false } });

    await assert.rejects(resolveImageAuth({ modelRegistry }, new AbortController().signal), (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, LOGIN_REQUIRED_MESSAGE);
      assert.equal(error.message, 'Image login required. Sign in with the Codex login Pi offers (/login openai-codex).');
      assert.equal(error.code, 'login_required');
      assert.ok(error.message.includes('/login openai-codex'), 'the remedy is Pi\'s own login');
      assert.equal(PROVIDER_ID_LIKE.test(outsideRemedy(error.message)), false,
        'and no other provider or login id is named beside it');
      return true;
    });
  });

  test('distinguishes a login Pi reports but cannot resolve', async () => {
    const modelRegistry = registry({ resolved: undefined, status: { configured: true } });

    await assert.rejects(resolveImageAuth({ modelRegistry }, new AbortController().signal), (error) => {
      assert.equal(error.code, 'relogin_required');
      assert.equal(error.message, RELOGIN_REQUIRED_MESSAGE);
      assert.notEqual(error.message, LOGIN_REQUIRED_MESSAGE);
      assert.ok(error.message.includes('/login openai-codex'));
      return true;
    });
  });

  test('never accepts a credential that is not the Codex OAuth login', async () => {
    for (const source of ['stored API key', 'models_json_key', 'environment', 'OAuth ', '']) {
      for (const status of [{ configured: true }, { configured: false }]) {
        const modelRegistry = registry({
          resolved: { auth: { apiKey: accountToken('acct-1') }, source },
          status,
        });
        await rejectsSanitized(resolveImageAuth({ modelRegistry }, new AbortController().signal), {
          code: 'login_required',
          message: LOGIN_REQUIRED_MESSAGE,
          secret: 'acct-1',
        });
      }
    }
  });

  test('refuses an OAuth answer with no access token', async () => {
    for (const auth of [{}, { apiKey: '' }, { apiKey: '   ' }, undefined]) {
      const modelRegistry = registry({ resolved: { auth, source: 'OAuth' }, status: { configured: true } });
      await rejectsSanitized(resolveImageAuth({ modelRegistry }, new AbortController().signal), {
        code: 'login_required',
        message: LOGIN_REQUIRED_MESSAGE,
      });
    }
  });

  test('fails closed when the access token names no subscription account', async () => {
    for (const apiKey of [
      ACCESS_TOKEN,
      jwt({ sub: 'user-1' }),
      jwt({ [ACCOUNT_CLAIM]: { chatgpt_account_id: '   ' } }),
      jwt({ [ACCOUNT_CLAIM]: { chatgpt_account_id: 42 } }),
      jwt({ 'https://example.com/auth': { chatgpt_account_id: 'other' } }),
      jwt({ [ACCOUNT_CLAIM]: 'not-an-object' }),
    ]) {
      const modelRegistry = registry({ resolved: { auth: { apiKey }, source: 'OAuth' }, status: { configured: true } });
      await rejectsSanitized(resolveImageAuth({ modelRegistry }, new AbortController().signal), {
        code: 'account_missing',
        message: ACCOUNT_MISSING_MESSAGE,
      });
    }
  });

  test('sanitizes a failing resolution instead of guessing a fallback', async () => {
    const secret = 'registry-internal-detail';
    const modelRegistry = registry({ throws: new Error(secret), status: { configured: false } });

    await assert.rejects(resolveImageAuth({ modelRegistry }, new AbortController().signal), (error) => {
      assert.equal(error.code, 'login_required');
      assert.equal(error.message, LOGIN_REQUIRED_MESSAGE);
      assert.ok(!error.message.includes(secret));
      return true;
    });
  });

  test('requires the provider registry', async () => {
    await rejectsSanitized(resolveImageAuth({}, undefined), {
      code: 'login_required',
      message: LOGIN_REQUIRED_MESSAGE,
    });
    await rejectsSanitized(resolveImageAuth(undefined, undefined), {
      code: 'login_required',
      message: LOGIN_REQUIRED_MESSAGE,
    });
  });

  test('honours an already-aborted signal without reading credentials', async () => {
    const modelRegistry = registry({ resolved: { auth: { apiKey: accountToken('acct-1') }, source: 'OAuth' } });
    const controller = new AbortController();
    controller.abort();

    await rejectsSanitized(resolveImageAuth({ modelRegistry }, controller.signal), {
      code: 'cancelled',
      message: CANCELLED_MESSAGE,
      name: 'AbortError',
    });
    assert.equal(modelRegistry.calls.auth, 0);
  });

  test('settles a caller cancel while the host is still resolving, and absorbs the late rejection', async () => {
    let rejectLate;
    const pending = new Promise((_resolve, reject) => {
      rejectLate = reject;
    });
    const modelRegistry = {
      getProviderAuth() {
        return pending;
      },
      getProviderAuthStatus() {
        return { configured: true };
      },
    };

    const controller = new AbortController();
    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const resolving = resolveImageAuth({ modelRegistry }, controller.signal);
      controller.abort();
      await rejectsSanitized(resolving, { code: 'cancelled', message: CANCELLED_MESSAGE, name: 'AbortError' });

      rejectLate(new Error('the host refresh failed after the caller left'));
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }

    assert.deepEqual(unhandled, []);
  });

  test('no refusal names a provider as if it were the account', async () => {
    // The account line names no provider at all: the token identified no subscription account, and
    // saying which provider supplied it would read as if that were the account.
    const modelRegistry = registry({
      resolved: { auth: { apiKey: jwt({ sub: 'user-1' }) }, source: 'OAuth' },
      status: { configured: true },
    });
    await assert.rejects(resolveImageAuth({ modelRegistry }, new AbortController().signal), (error) => {
      assert.equal(error.code, 'account_missing');
      const withoutRemedy = outsideRemedy(error.message);
      assert.equal(withoutRemedy.includes('openai-codex'), false, 'no provider is named as the account');
      assert.equal(PROVIDER_ID_LIKE.test(withoutRemedy), false, 'and no other provider id appears at all');
      assert.ok(error.message.includes('This Codex login'));
      return true;
    });

    // The other two name Pi's own login because renewing it IS the remedy; neither names a login
    // or a provider of this package.
    const renewal = registry({ resolved: undefined, status: { configured: true } });
    await assert.rejects(resolveImageAuth({ modelRegistry: renewal }, new AbortController().signal), (error) => {
      assert.equal(error.code, 'relogin_required');
      assert.equal(PROVIDER_ID_LIKE.test(outsideRemedy(error.message)), false, 'no provider beside the remedy');
      assert.ok(error.message.includes(REMEDY));
      return true;
    });
    const missing = registry({ resolved: undefined, status: { configured: false } });
    await assert.rejects(resolveImageAuth({ modelRegistry: missing }, new AbortController().signal), (error) => {
      assert.equal(error.code, 'login_required');
      assert.equal(PROVIDER_ID_LIKE.test(outsideRemedy(error.message)), false, 'no provider beside the remedy');
      assert.ok(error.message.includes(REMEDY), 'the remedy is Pi\'s own login');
      assert.ok(error.message.includes('the Codex login Pi offers'));
      return true;
    });
  });
});

describe('the account hint', () => {
  test('comes from the OpenAI auth claim only', () => {
    assert.equal(accountIdFromJwt(accountToken('acct-1')), 'acct-1');
    assert.equal(accountIdFromJwt(jwt({ [ACCOUNT_CLAIM]: { chatgpt_account_id: ' acct-2 ' } })), 'acct-2');
    assert.equal(accountIdFromJwt(jwt({ 'https://example.com/auth': { chatgpt_account_id: 'other' } })), undefined);
    assert.equal(accountIdFromJwt(jwt({ [ACCOUNT_CLAIM]: { chatgpt_account_id: '' } })), undefined);
    assert.equal(accountIdFromJwt(jwt({ [ACCOUNT_CLAIM]: { chatgpt_account_id: 42 } })), undefined);
    assert.equal(accountIdFromJwt(jwt({ [ACCOUNT_CLAIM]: 'not-an-object' })), undefined);
    assert.equal(accountIdFromJwt(ACCESS_TOKEN), undefined);
    assert.equal(accountIdFromJwt(`${base64url('{}')}.not-base64url-payload.sig`), undefined);
    assert.equal(accountIdFromJwt(undefined), undefined);
    assert.equal(accountIdFromJwt(42), undefined);
    assert.equal(accountIdFromJwt(jwt([1, 2])), undefined);
  });
});

describe('what T5 deleted', () => {
  test('the owned provider, its login flow and its network seams are gone', () => {
    const auth = require('../lib/image-generation/auth.js');
    for (const gone of [
      'registerImageAuth',
      'createImageAuthProvider',
      'createLoopbackListener',
      'setAuthFetch',
      'setCallbackListener',
      'buildAuthorizeUrl',
      'generatePkce',
      'parseCallback',
    ]) {
      assert.equal(auth[gone], undefined, `${gone} no longer exists`);
    }
    assert.deepEqual(
      Object.keys(auth).sort(),
      [
        'ACCOUNT_CLAIM',
        'ACCOUNT_ID_FIELD',
        'ACCOUNT_MISSING_MESSAGE',
        'CANCELLED_MESSAGE',
        'ImageAuthError',
        'LOGIN_REQUIRED_MESSAGE',
        'PROVIDER_ID',
        'RELOGIN_REQUIRED_MESSAGE',
        'accountIdFromJwt',
        'resolveImageAuth',
      ],
      'one resolver, its codes and its account hint — nothing to register and nothing to log in with',
    );
  });
});
