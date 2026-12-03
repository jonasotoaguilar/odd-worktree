'use strict';
// T17 verification, independent matrix (S14 — image-generation): the five probes the independent
// verifier raised against the image login, each pinned as a regression.
//
// What this suite proves, and nothing else:
// - a FAILED lookup is not ABSENCE: a synchronous throw, a rejected promise and an unreadable
//   status are each one sanitized refusal, and the stored account login is never read beside them
//   and never dispatched;
// - only a lookup that SUCCEEDS with no credential AND a status that SUCCEEDS with
//   `configured: false` is absence, and only then does the account login serve;
// - the caller's own cancellation settles as cancelled and never starts the fallback read, even
//   when the abort lands between the status answer and that read;
// - the public OAuth refusal carries no stack and names both `/login` remedies, preferred first;
// - the loopback callback validates the request's authority: a foreign `Host` is refused with a
//   4xx and leaves the attempt available, so the genuine `Host: localhost:1455` call still
//   succeeds with 200.
//
// Nothing here reaches the network, a credential file or Pi: the registry is a fake, and the one
// loopback case binds an ephemeral 127.0.0.1 port inside this process.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const {
  ACCOUNT_CLAIM,
  ACCOUNT_MISSING_MESSAGE,
  CALLBACK_AUTHORITY,
  CALLBACK_HOST,
  CALLBACK_PATH,
  CANCELLED_MESSAGE,
  FALLBACK_PROVIDER_ID,
  LOGIN_FAILED_MESSAGE,
  LOGIN_REQUIRED_MESSAGE,
  PROVIDER_ID,
  RELOGIN_REQUIRED_MESSAGE,
  createImageAuthProvider,
  createLoopbackListener,
  resolveImageAuth,
} = require('../lib/image-generation/auth.js');

const ACCESS_TOKEN = 'synthetic-access-token-not-a-real-credential';

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

function jwt(claims) {
  return `${base64url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${base64url(JSON.stringify(claims))}.${base64url('signature')}`;
}

function accountToken(accountId) {
  return jwt({ sub: 'user-1', [ACCOUNT_CLAIM]: { chatgpt_account_id: accountId } });
}

const oauthAnswer = (accountId = 'acct-1') => ({ auth: { apiKey: accountToken(accountId) }, source: 'OAuth' });

/**
 * Pi's provider registry, faked per id. `providers[id]` is
 * `{ resolved, status, throws, statusThrows, onStatus }`; every read is recorded in order, so a
 * test can prove the second login was never consulted.
 */
function registry(providers = {}) {
  const asked = [];
  const statusAsked = [];
  return {
    asked,
    statusAsked,
    getProviderAuth(provider) {
      asked.push(provider);
      const answer = providers[provider] ?? {};
      if (answer.syncThrow !== undefined) throw answer.syncThrow;
      if (answer.throws !== undefined) return Promise.reject(answer.throws);
      return Promise.resolve(answer.resolved);
    },
    getProviderAuthStatus(provider) {
      statusAsked.push(provider);
      const answer = providers[provider] ?? {};
      if (answer.onStatus) answer.onStatus();
      if (answer.statusThrows !== undefined) throw answer.statusThrows;
      return answer.status;
    },
  };
}

/** A sanitized refusal: a fixed code, the fixed sentence, no stack, no credential, no host text. */
async function rejectsSanitized(promise, { code, message }) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof Error, 'a sanitized Error is thrown');
    assert.equal(error.code === code, true, 'the fixed code');
    assert.equal(error.message === message, true, 'the fixed sentence');
    // A refusal this module returns is never a stack trace to print.
    assert.equal(error.stack, undefined, 'the refusal carries no stack');
    assert.equal(error.message.includes(ACCESS_TOKEN), false, 'the refusal carries no credential');
    return true;
  });
}

describe('a failed lookup is never absence', () => {
  test('a synchronous throw from the preferred lookup refuses and reads no second provider', async () => {
    const secret = 'registry-internal-detail';
    const modelRegistry = registry({
      [PROVIDER_ID]: { syncThrow: new Error(secret), status: { configured: false } },
      [FALLBACK_PROVIDER_ID]: { resolved: oauthAnswer('acct-account'), status: { configured: true } },
    });

    await rejectsSanitized(resolveImageAuth({ modelRegistry }, new AbortController().signal), {
      code: 'relogin_required',
      message: RELOGIN_REQUIRED_MESSAGE,
    });
    assert.deepEqual(modelRegistry.asked, [PROVIDER_ID], 'the account login is never read after a failure');
    assert.equal(modelRegistry.asked.includes(FALLBACK_PROVIDER_ID), false);
  });

  test('a rejected promise from the preferred lookup refuses and reads no second provider', async () => {
    const secret = 'registry-async-rejection';
    const modelRegistry = registry({
      [PROVIDER_ID]: { throws: new Error(secret), status: { configured: false } },
      [FALLBACK_PROVIDER_ID]: { resolved: oauthAnswer('acct-account'), status: { configured: true } },
    });

    await rejectsSanitized(resolveImageAuth({ modelRegistry }, new AbortController().signal), {
      code: 'relogin_required',
      message: RELOGIN_REQUIRED_MESSAGE,
    });
    assert.deepEqual(modelRegistry.asked, [PROVIDER_ID], 'a rejection is not an absence');
  });

  test('an unreadable status refuses instead of falling through', async () => {
    const secret = 'status-internal-detail';
    for (const entry of [
      { statusThrows: new Error(secret) },
      { status: undefined },
      { status: {} },
      { status: { configured: 'false' } },
      { status: 'configured' },
    ]) {
      const modelRegistry = registry({
        [PROVIDER_ID]: { resolved: undefined, ...entry },
        [FALLBACK_PROVIDER_ID]: { resolved: oauthAnswer('acct-account'), status: { configured: true } },
      });
      await rejectsSanitized(resolveImageAuth({ modelRegistry }, new AbortController().signal), {
        code: 'relogin_required',
        message: RELOGIN_REQUIRED_MESSAGE,
      });
      assert.deepEqual(modelRegistry.asked, [PROVIDER_ID], `${JSON.stringify(entry)}: no fallback read`);
    }
  });

  test('a host with no status reader at all has no readable absence either', async () => {
    const asked = [];
    const modelRegistry = {
      getProviderAuth(provider) {
        asked.push(provider);
        return Promise.resolve(provider === FALLBACK_PROVIDER_ID ? oauthAnswer('acct-account') : undefined);
      },
    };

    await rejectsSanitized(resolveImageAuth({ modelRegistry }, new AbortController().signal), {
      code: 'relogin_required',
      message: RELOGIN_REQUIRED_MESSAGE,
    });
    assert.deepEqual(asked, [PROVIDER_ID], 'and the account login is never read');
  });

  test('a genuine absence still reads exactly one fallback', async () => {
    const modelRegistry = registry({
      [PROVIDER_ID]: { resolved: undefined, status: { configured: false } },
      [FALLBACK_PROVIDER_ID]: { resolved: oauthAnswer('acct-account'), status: { configured: false } },
    });

    const credential = await resolveImageAuth({ modelRegistry }, new AbortController().signal);
    assert.equal(credential.accountId, 'acct-account');
    assert.equal(credential.accessToken === accountToken('acct-account'), true, 'the account login\'s own token');
    assert.deepEqual(modelRegistry.asked, [PROVIDER_ID, FALLBACK_PROVIDER_ID], 'preferred first, fallback second');
  });

  test('a cancellation that lands before the fallback read never starts it', async () => {
    const controller = new AbortController();
    const modelRegistry = registry({
      // The status answer is the last thing the preferred read does: abort there and the fallback
      // must never even be asked for.
      [PROVIDER_ID]: { resolved: undefined, status: { configured: false }, onStatus: () => controller.abort() },
      [FALLBACK_PROVIDER_ID]: { resolved: oauthAnswer('acct-account'), status: { configured: true } },
    });

    await rejectsSanitized(resolveImageAuth({ modelRegistry }, controller.signal), {
      code: 'cancelled',
      message: CANCELLED_MESSAGE,
    });
    assert.deepEqual(modelRegistry.asked, [PROVIDER_ID], 'the fallback is never read after a cancel');
  });
});

describe('the public OAuth refusal', () => {
  const refusals = [
    ['login_required', LOGIN_REQUIRED_MESSAGE],
    ['relogin_required', RELOGIN_REQUIRED_MESSAGE],
    ['account_missing', ACCOUNT_MISSING_MESSAGE],
    ['login_failed', LOGIN_FAILED_MESSAGE],
  ];

  test('names both remedies, preferred first, and carries no stack', async () => {
    const preferred = `/login ${PROVIDER_ID}`;
    const account = `/login ${FALLBACK_PROVIDER_ID}`;
    for (const [, message] of refusals) {
      assert.ok(message.includes(preferred), 'the image login is the preferred remedy');
      assert.ok(message.includes(account), 'and the stored account login is the other one');
      assert.ok(message.indexOf(preferred) < message.indexOf(account), 'preferred before fallback');
    }

    // The one refusal a broken login flow returns, observed end to end through the provider's own
    // OAuth surface: the exchange fails and the error the host would print is sanitized.
    const provider = createImageAuthProvider();
    const sent = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      sent.push({ url, init });
      return new Response('{"error":"invalid_grant"}', { status: 401, headers: { 'content-type': 'application/json' } });
    };
    try {
      await assert.rejects(
        provider.auth.oauth.login({
          signal: new AbortController().signal,
          notify() {},
          prompt() {
            return Promise.resolve(`${CALLBACK_AUTHORITY.replace('localhost', 'http://localhost')}/auth/callback?code=code-1&state=state-1`);
          },
        }, {}),
        (error) => {
          assert.equal(error.message === LOGIN_FAILED_MESSAGE, true, 'the fixed sentence');
          assert.equal(error.stack, undefined, 'no stack reaches the host');
          assert.equal(error.message.includes('invalid_grant'), false, 'no provider text reaches the host');
          return true;
        },
      );
    } finally {
      globalThis.fetch = original;
    }
    assert.equal(sent.length <= 1, true, 'at most the one token exchange was attempted');
  });

  test('a chat-stream refusal names no provider at all', () => {
    const provider = createImageAuthProvider();
    for (const channel of ['stream', 'streamSimple']) {
      assert.throws(
        () => provider[channel]({}, {}, { apiKey: ACCESS_TOKEN }),
        (error) => {
          assert.equal(error.stack, undefined, 'no stack either');
          assert.equal(/[a-z][a-z0-9]*(?:-[a-z0-9]+)+/.test(error.message), false,
            'no provider id outside a `/login` remedy, because there is no remedy here');
          assert.equal(error.message.includes(ACCESS_TOKEN), false);
          return true;
        },
      );
    }
  });
});

describe('the loopback callback authority', () => {
  function request(port, path, host) {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: CALLBACK_HOST, port, path, method: 'GET', headers: { host } }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  test('refuses a foreign Host with 4xx and keeps the attempt for the genuine one', async () => {
    assert.equal(CALLBACK_AUTHORITY, 'localhost:1455', 'the one authority the fixed redirect names');
    const listener = await createLoopbackListener({ port: 0, state: 'state-1' });
    try {
      const foreign = await request(listener.port, `${CALLBACK_PATH}?code=stolen&state=state-1`, 'evil.example');
      assert.ok(foreign.status >= 400 && foreign.status < 500, `a 4xx, not ${foreign.status}`);
      assert.equal(foreign.body.includes('stolen'), false, 'and nothing from the query is echoed');

      const loopback = await request(listener.port, `${CALLBACK_PATH}?code=code-1&state=state-1`, '127.0.0.1:1455');
      assert.ok(loopback.status >= 400 && loopback.status < 500, 'another authority is not the fixed redirect');

      const genuine = await request(listener.port, `${CALLBACK_PATH}?code=genuine&state=state-1`, CALLBACK_AUTHORITY);
      assert.equal(genuine.status, 200, 'the attempt survived the refusals');
      const outcome = await listener.result;
      assert.equal(outcome.code === 'genuine', true, 'the accepted code');
      assert.equal(outcome.state === 'state-1', true, 'and the state it proved');
    } finally {
      listener.close();
    }
  });
});
