'use strict';
// T17 (S14 — image-generation): the image login is an entry in Pi's OWN `/login` menu, and the
// credential resolution the image tool uses.
//
// Contract under test:
// - ONE auth-only provider this package registers through Pi: `codex-images`, displayed as
//   `Codex Images (ChatGPT subscription)`, whose only useful surface is `auth.oauth` — no chat
//   models and no chat streaming. `/login codex-images` is Pi's own menu entry, never a command.
// - the OAuth protocol this package owns: the fixed authorize/token endpoints, the public client,
//   the fixed loopback redirect, PKCE S256, a random state, the three extra authorize flags, and
//   exact redirect + state validation on the way back;
// - the credential is `{type:'oauth', access, refresh, expires, accountId}` and the account hint is
//   read from the `https://api.openai.com/auth` claim only — never guessed, never borrowed from
//   another provider, never pulled out of a second account;
// - the token answer is bounded and read without redirects, and every failure is a sanitized error
//   with a fixed code and a fixed sentence: no credential, body, URL or provider text escapes;
// - resolution prefers `codex-images` and falls back to the ChatGPT/Codex account login Pi already
//   stores (`openai-codex`) ONLY when the first holds no credential at all: never after a failure,
//   never for another account, never an API key and never the `openai` plan-sharing token;
// - registration never fights another extension: a refused id leaves the tool registered, and the
//   resolver asks the REGISTRY for that id, so either registrant serves it.
//
// Nothing here reaches the network or a real credential. The token endpoint is an injected fetch
// that only records what it was handed, and the one case that exercises the real loopback listener
// binds an ephemeral 127.0.0.1 port inside this process.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');

const {
  ACCOUNT_CLAIM,
  ACCOUNT_MISMATCH_MESSAGE,
  ACCOUNT_MISSING_MESSAGE,
  AUTHORIZE_URL,
  CALLBACK_AUTHORITY,
  CALLBACK_HOST,
  CALLBACK_PATH,
  CALLBACK_PORT,
  CANCELLED_MESSAGE,
  CLIENT_ID,
  FALLBACK_PROVIDER_ID,
  ImageAuthError,
  LOGIN_FAILED_MESSAGE,
  LOGIN_KINDS,
  LOGIN_REQUIRED_MESSAGE,
  MAX_BODY_BYTES,
  MAX_MANUAL_INPUT_BYTES,
  PROVIDER_ID,
  PROVIDER_NAME,
  REDIRECT_URI,
  RELOGIN_REQUIRED_MESSAGE,
  SCOPES,
  TOKEN_URL,
  accountIdFromJwt,
  buildAuthorizeUrl,
  createImageAuthProvider,
  createLoopbackListener,
  generatePkce,
  parseCallback,
  registerImageAuth,
  resolveImageAuth,
  setAuthFetch,
  setCallbackListener,
} = require('../../lib/image-generation/auth.ts');

const { assertSanitized, hasNoSecret, shape } = require('../_support/redaction.ts');

const ACCESS_TOKEN = 'synthetic-access-token-not-a-real-credential';
const REFRESH_TOKEN = 'synthetic-refresh-token-not-a-real-credential';

// The two remedies a refusal may name, preferred first, and never a login of this package's own
// beyond the id Pi lists.
const PREFERRED_REMEDY = '/login codex-images';
const FALLBACK_REMEDY = '/login openai-codex';

afterEach(() => {
  setAuthFetch(null);
  setCallbackListener(null);
});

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

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function tokenAnswer(overrides = {}) {
  return jsonResponse({
    access_token: accountToken('acct-1'),
    refresh_token: REFRESH_TOKEN,
    expires_in: 3600,
    token_type: 'Bearer',
    ...overrides,
  });
}

/** Records every request and answers with what `respond` produces. */
function recordingFetch(respond) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const next = await respond(url, options, calls.length);
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetchImpl, calls };
}

function oauth() {
  return createImageAuthProvider().auth.oauth;
}

/** A valid token answer whose JSON is exactly `size` bytes, so a bound can be tested at its edge. */
function loginAnswerOfSize(size) {
  const base = {
    access_token: accountToken('acct-1'),
    refresh_token: REFRESH_TOKEN,
    expires_in: 3600,
    pad: '',
  };
  const padding = size - Buffer.byteLength(JSON.stringify(base), 'utf8');
  assert.ok(padding >= 0, 'the requested size must still fit the credential fields');
  return JSON.stringify({ ...base, pad: 'a'.repeat(padding) });
}

/** An interaction that answers the manual-code prompt with `answer`, or with a callback URL that
 * carries the state the flow just announced. */
function manualInteraction(options: any = {}) {
  const events = [];
  const prompts = [];
  const controller = new AbortController();
  return {
    signal: controller.signal,
    events,
    prompts,
    controller,
    notify(event) {
      events.push(event);
    },
    prompt(request) {
      prompts.push(request);
      if (options.pending) {
        return new Promise((_resolve, reject) => {
          if (options.ignoreAbort || !request.signal) return;
          request.signal.addEventListener(
            'abort',
            () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })),
            { once: true },
          );
        });
      }
      if (typeof options.answer === 'string') return Promise.resolve(options.answer);
      const announced = new URL(events.find((event) => event.type === 'auth_url').url);
      const state = options.state ?? announced.searchParams.get('state');
      const code = options.code ?? 'code-1';
      const encodedState = encodeURIComponent(state);
      if (options.error) return Promise.resolve(`${REDIRECT_URI}?error=${encodeURIComponent(options.error)}&state=${encodedState}`);
      return Promise.resolve(`${REDIRECT_URI}?code=${encodeURIComponent(code)}&state=${encodedState}`);
    },
  };
}

async function announcedEvent(interaction) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const event = interaction.events.find((candidate) => candidate.type === 'auth_url');
    if (event) return event;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('login never announced an auth_url');
}

async function rejectsSanitized(promise, options: any = {}) {
  await assert.rejects(promise, (error) => {
    // ONE helper decides what a sanitized refusal is: own type, fixed code, fixed sentence, no
    // stack and no native field. Its failure names the broken rule, never the error it looked at.
    assertSanitized(error, { expectedMessage: options.message, code: options.code, name: options.name });
    // A boolean about the markers, never the value: a failing expectation renders true/false.
    if (options.secret !== undefined) assert.equal(hasNoSecret(error.message), true, 'the refusal carries no credential marker');
    return true;
  });
}

/**
 * Pi's provider registry, faked per provider id: `providers[id]` is
 * `{ resolved, status, throws, syncThrow, statusThrows, onStatus }`. Every id it is asked about is
 * recorded IN ORDER, so a test can prove that a fallback was never consulted after a failure.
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
      // A synchronous throw and a rejected promise are two different failures, and both are
      // failures: neither may read as "nothing is stored".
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

const oauthAnswer = (accountId = 'acct-1', source = 'OAuth') => ({ resolved: { auth: { apiKey: accountToken(accountId) }, source } });

describe('the codex-images provider', () => {
  test('is one auth-only provider registered through Pi, in Pi\'s own /login menu', () => {
    const registered = [];
    const result = registerImageAuth({
      registerProvider(provider) {
        registered.push(provider);
      },
    });

    assert.equal(result, true);
    assert.equal(registered.length, 1);
    const provider = registered[0];
    assert.equal(provider.id, PROVIDER_ID);
    assert.equal(PROVIDER_ID, 'codex-images', 'the id Pi lists in `/login`');
    assert.equal(FALLBACK_PROVIDER_ID, 'openai-codex', 'and the account login it falls back to is Pi\'s own');
    assert.equal(provider.name, PROVIDER_NAME);
    assert.equal(provider.name, 'Codex Images (ChatGPT subscription)');
    assert.deepEqual(provider.getModels(), []);

    const auth = provider.auth && provider.auth.oauth;
    assert.ok(auth, 'the provider carries native OAuth auth');
    assert.equal(typeof auth.name, 'string');
    assert.equal(auth.isSubscription, true);
    assert.equal(typeof auth.login, 'function');
    assert.equal(typeof auth.refresh, 'function');
    assert.equal(typeof auth.toAuth, 'function');
  });

  test('refuses chat traffic without echoing what it was given or naming a provider', () => {
    const provider = createImageAuthProvider();
    for (const channel of ['stream', 'streamSimple']) {
      assert.throws(
        () => provider[channel]({}, {}, { apiKey: ACCESS_TOKEN }),
        (error) => {
          assert.ok(error instanceof Error);
          assert.equal(error.message.includes(ACCESS_TOKEN), false, 'no credential is echoed');
          assert.equal(/[a-z][a-z0-9]*(?:-[a-z0-9]+)+/.test(error.message), false,
            'and no provider id is printed outside a `/login` remedy — there is no remedy here');
          assert.equal(error.stack === undefined, true, 'a refusal carries no stack');
          return true;
        },
      );
    }
  });

  test('refuses an absent or unreadable stored credential instead of a native error', async () => {
    // A projection boundary: `toAuth` is called by Pi with whatever it stored, and reading a
    // property of nothing is not a refusal this module may hand back as a TypeError.
    const hostile = [undefined, null, {}, { access: '' }, { access: '   ' }, { access: 42 }, { get access() { throw new Error('inner-detail'); } }];
    for (const stored of hostile) {
      await rejectsSanitized(oauth().toAuth(stored), { code: 'relogin_required', message: RELOGIN_REQUIRED_MESSAGE });
    }
  });

  test('projects only the access token into request auth', async () => {
    const auth = oauth();
    const projected = await auth.toAuth({ type: 'oauth', access: ACCESS_TOKEN, refresh: REFRESH_TOKEN, expires: 0 });
    assert.deepEqual(Object.keys(projected), ['apiKey'], 'one field, and it is the request key');
    assert.equal(projected.apiKey === ACCESS_TOKEN, true, 'the access token is projected unchanged');
  });

  test('needs a Pi extension API that can register a provider, and never throws without one', () => {
    for (const api of [undefined, {}, { registerProvider: 'not a function' }]) {
      assert.equal(registerImageAuth(api), false, 'no registration, and no throwing host');
    }
  });

  test('a duplicate registration MERGES in Pi 1.8; only an invalid config throws', () => {
    // Pi 1.8 does not refuse a second provider with the same id: the call is valid, it is accepted, and
    // the later registration wins — a valid duplicate silently merges/overwrites whoever registered that
    // id first. Only a STRUCTURALLY invalid config throws. So `registerImageAuth`'s `false` means "the host
    // threw", never "someone else owns this id", and that merge is exactly why the extension checks
    // `ctx.modelRegistry.getProvider` at session start instead of relying on a refusal to tell it.
    const merged = [];
    assert.equal(registerImageAuth({ registerProvider: (provider) => merged.push(provider) }), true,
      'a duplicate registration is accepted and merged, so the call reports success');
    assert.deepEqual(merged.map((provider) => provider.id), ['codex-images'], 'with the provider this package built');

    const attempted = [];
    const result = registerImageAuth({
      registerProvider: (provider) => {
        attempted.push(provider.id);
        throw new Error('models must be an array');
      },
    });
    assert.equal(result, false, 'a structurally invalid config is the one refusal, and it is reported, not thrown');
    assert.deepEqual(attempted, ['codex-images'], 'after exactly one attempt');
  });

  test('the resolver asks the REGISTRY for that id, so either registrant serves it', async () => {
    // Whichever provider the registry holds under `codex-images` serves the tool: this package's own
    // registration when it landed, or the one that was there before (a merge means the registry, not a
    // refusal, is what says who serves the id).
    const registered = [];
    assert.equal(registerImageAuth({ registerProvider: (provider) => registered.push(provider) }), true,
      'Pi accepted the registration: a duplicate is merged, not refused');
    assert.deepEqual(registered.map((provider) => provider.id), ['codex-images']);
    const shared = oauthAnswer('acct-other-extension');
    const modelRegistry = registry({ [PROVIDER_ID]: shared });

    const resolved = await resolveImageAuth({ modelRegistry }, new AbortController().signal);
    assert.deepEqual(shape(resolved), { type: 'object', keys: ['accessToken', 'accountId', 'login'] }, 'the one credential shape, plus the opaque routing kind');
    assert.equal(resolved.login, 'preferred', 'and WHICH login it came from: an enum, never a credential');
    assert.equal(resolved.accountId === 'acct-other-extension', true, 'the account the registry named');
    assert.equal(resolved.accessToken === shared.resolved.auth.apiKey, true, 'and the token that registry holds');
    assert.deepEqual(modelRegistry.asked, [PROVIDER_ID], 'the registered provider is asked by id');
  });
});

describe('the authorize request', () => {
  test('is the fixed endpoint with the fixed client, redirect, scopes and flags', () => {
    const url = new URL(buildAuthorizeUrl({ challenge: 'challenge-1', state: 'state-1' }));

    assert.equal(`${url.origin}${url.pathname}`, AUTHORIZE_URL);
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: SCOPES,
      code_challenge: 'challenge-1',
      code_challenge_method: 'S256',
      state: 'state-1',
      id_token_add_organizations: 'true',
      codex_cli_simplified_flow: 'true',
      originator: 'pi',
    });
    assert.deepEqual(
      url.searchParams.getAll('scope').join(' ').split(' '),
      ['openid', 'profile', 'email', 'offline_access'],
    );
    assert.equal(REDIRECT_URI, 'http://localhost:1455/auth/callback');
    assert.equal(CLIENT_ID, 'app_EMoamEEZ73f0CkXaXp7hrann');
    assert.equal(AUTHORIZE_URL, 'https://auth.openai.com/oauth/authorize');
    assert.equal(TOKEN_URL, 'https://auth.openai.com/oauth/token');
  });

  test('never repeats a PKCE verifier or a state', () => {
    const first = generatePkce();
    const second = generatePkce();

    assert.equal(/^[A-Za-z0-9_-]{43,128}$/.test(first.verifier), true, 'the verifier is base64url of the right length');
    // Booleans, never the verifier or the challenge: a failing assertion renders true/false, not
    // a one-time secret.
    assert.equal(
      first.challenge === crypto.createHash('sha256').update(first.verifier, 'ascii').digest('base64url'),
      true,
      'the challenge is S256 of its own verifier',
    );
    assert.equal(first.verifier !== second.verifier, true, 'a fresh verifier per login');
    assert.equal(first.challenge !== second.challenge, true, 'and a fresh challenge per login');
  });
});

describe('callback validation', () => {
  test('accepts the exact callback origin and path, and ignores optional OAuth response fields', () => {
    for (const candidate of [
      `${REDIRECT_URI}?code=code-1&scope=openid+profile&state=state-1`,
      `${REDIRECT_URI}?code=code-1&state=state-1`,
    ]) {
      const parsed = parseCallback(candidate);
      assert.deepEqual(Object.keys(parsed).sort(), ['code', 'state'], 'exactly the two values the flow needs');
      assert.equal(parsed.code === 'code-1', true, 'the code the callback carried');
      assert.equal(parsed.state === 'state-1', true, 'and its state');
    }

    const refused = [
      `http://127.0.0.1:1455/auth/callback?code=code-1&state=state-1`,
      `https://localhost:1455/auth/callback?code=code-1&state=state-1`,
      `http://localhost:1456/auth/callback?code=code-1&state=state-1`,
      `http://localhost:1455/callback?code=code-1&state=state-1`,
      `http://localhost:1455/auth/callback/extra?code=code-1&state=state-1`,
      `http://user:pass@localhost:1455/auth/callback?code=code-1&state=state-1`,
      `http://localhost:1455/auth/../auth/callback?code=code-1&state=state-1`,
      `http://localhost:1455/auth/callback/../callback?code=code-1&state=state-1`,
      `${REDIRECT_URI}?code=code-1&state=state-1#`,
      `${REDIRECT_URI}?code=code-1&state=state-1#fragment`,
      `${REDIRECT_URI}?code=code-1&code=code-2&state=state-1`,
      `${REDIRECT_URI}?code=code-1&state=state-1&state=state-2`,
      `${REDIRECT_URI}?code=code-1&state=state-1&error=access_denied`,
      `${REDIRECT_URI}?state=state-1`,
      `${REDIRECT_URI}?code=code-1`,
      `${REDIRECT_URI}?code=&state=state-1`,
      '',
      'not a url',
      `${REDIRECT_URI}?code=code-1&state=${'x'.repeat(MAX_MANUAL_INPUT_BYTES)}`,
    ];
    for (const candidate of refused) {
      assert.throws(
        () => parseCallback(candidate),
        (error) => {
          assert.equal(error.message === LOGIN_FAILED_MESSAGE, true, 'the fixed sentence');
          return true;
        },
        `refused: ${candidate.slice(0, 60)}`,
      );
    }
  });

  test('refuses a callback that reports a provider error, without echoing it', () => {
    assert.throws(
      () => parseCallback(`${REDIRECT_URI}?error=access_denied&error_description=secret-detail&state=state-1`),
      (error) => {
        assert.equal(error.message === LOGIN_FAILED_MESSAGE, true, 'the fixed sentence');
        assert.equal(error.message.includes('access_denied'), false, 'no provider text');
        assert.equal(error.message.includes('secret-detail'), false, 'no provider detail');
        return true;
      },
    );
  });
});

describe('the login flow', () => {
  test('announces the authorize URL and exchanges the pasted code for a credential', async () => {
    const access = accountToken('acct-1');
    const { fetchImpl, calls } = recordingFetch(() => tokenAnswer({ access_token: access }));
    setAuthFetch(fetchImpl);

    const before = Date.now();
    const interaction = manualInteraction();
    const credential = await oauth().login(interaction, {});

    const event = interaction.events[0];
    assert.equal(event.type, 'auth_url');
    assert.equal(typeof event.instructions, 'string');
    const authorize = new URL(event.url);
    assert.equal(authorize.searchParams.get('client_id'), CLIENT_ID);
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(authorize.searchParams.get('state'));

    assert.equal(interaction.prompts.length, 1);
    assert.equal(interaction.prompts[0].type, 'manual_code');
    assert.ok(interaction.prompts[0].signal, 'the manual prompt is cancellable by the callback');

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, TOKEN_URL);
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].options.redirect, 'error');
    assert.equal(calls[0].options.headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.equal(calls[0].options.signal, interaction.signal);

    const body = new URLSearchParams(calls[0].options.body);
    assert.deepEqual([...body.keys()].sort(), [
      'client_id',
      'code',
      'code_verifier',
      'grant_type',
      'redirect_uri',
    ]);
    assert.equal(body.get('grant_type'), 'authorization_code');
    assert.equal(body.get('code') === 'code-1', true, 'the pasted code is what was exchanged');
    assert.equal(body.get('client_id'), CLIENT_ID);
    assert.equal(body.get('redirect_uri'), REDIRECT_URI);
    assert.equal(
      authorize.searchParams.get('code_challenge') === crypto.createHash('sha256').update(body.get('code_verifier'), 'ascii').digest('base64url'),
      true,
      'the announced challenge is S256 of the verifier that was sent',
    );

    assert.equal(credential.type, 'oauth');
    assert.equal(credential.access === access, true, 'the access token the answer carried is stored');
    assert.equal(credential.refresh === REFRESH_TOKEN, true, 'and so is its refresh token');
    assert.equal(credential.accountId, 'acct-1');
    assert.ok(credential.expires >= before + 3600 * 1000 - 120 * 1000);
    assert.ok(credential.expires <= Date.now() + 3600 * 1000);
  });

  test('takes the code from the loopback callback and cancels the prompt', async () => {
    const access = accountToken('acct-1');
    setAuthFetch(recordingFetch(() => tokenAnswer({ access_token: access })).fetchImpl);

    let settle;
    let closed = false;
    let context;
    setCallbackListener((received) => {
      context = received;
      return {
        port: CALLBACK_PORT,
        result: new Promise((resolve) => {
          settle = resolve;
        }),
        close() {
          closed = true;
        },
      };
    });

    const interaction = manualInteraction({ pending: true });
    const login = oauth().login(interaction, {});
    const event = await announcedEvent(interaction);
    const state = new URL(event.url).searchParams.get('state');
    assert.equal(context.state === state, true, 'the listener received the announced state');
    settle({ code: 'server-code', state });

    const credential = await login;
    assert.equal(credential.access === access, true, 'the loopback code was exchanged for that token');
    assert.equal(closed, true);
    assert.equal(interaction.prompts.length, 1);
    assert.equal(interaction.prompts[0].signal.aborted, true);
  });

  test('falls back to manual entry when the callback port cannot be bound', async () => {
    setAuthFetch(recordingFetch(() => tokenAnswer()).fetchImpl);
    setCallbackListener(() => {
      throw Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' });
    });

    const interaction = manualInteraction();
    const credential = await oauth().login(interaction, {});

    assert.equal(interaction.events[0].type, 'auth_url');
    assert.equal(interaction.prompts[0].type, 'manual_code');
    assert.equal(credential.accountId, 'acct-1');
  });

  test('refuses a callback whose state is not the announced one', async () => {
    const { fetchImpl, calls } = recordingFetch(() => tokenAnswer());
    setAuthFetch(fetchImpl);

    await rejectsSanitized(oauth().login(manualInteraction({ state: 'a-different-state' }), {}), {
      code: 'login_failed',
      message: LOGIN_FAILED_MESSAGE,
    });
    assert.equal(calls.length, 0);
  });

  test('refuses a loopback answer whose state is not the announced one', async () => {
    const { fetchImpl, calls } = recordingFetch(() => tokenAnswer());
    setAuthFetch(fetchImpl);
    setCallbackListener(() => ({
      result: Promise.resolve({ code: 'server-code', state: 'a-different-state' }),
      close() {},
    }));

    await rejectsSanitized(oauth().login(manualInteraction({ pending: true }), {}), {
      code: 'login_failed',
      message: LOGIN_FAILED_MESSAGE,
    });
    assert.equal(calls.length, 0);
  });

  test('refuses a provider error parameter instead of exchanging it', async () => {
    const { fetchImpl, calls } = recordingFetch(() => tokenAnswer());
    setAuthFetch(fetchImpl);

    await rejectsSanitized(oauth().login(manualInteraction({ error: 'access_denied' }), {}), {
      code: 'login_failed',
      message: LOGIN_FAILED_MESSAGE,
    });
    assert.equal(calls.length, 0);
  });

  test('refuses a pasted redirect that is not the fixed one', async () => {
    const { fetchImpl, calls } = recordingFetch(() => tokenAnswer());
    setAuthFetch(fetchImpl);

    await rejectsSanitized(
      oauth().login(manualInteraction({ answer: `http://127.0.0.1:1455/auth/callback?code=code-1&state=state-1` }), {}),
      { code: 'login_failed', message: LOGIN_FAILED_MESSAGE },
    );
    assert.equal(calls.length, 0);
  });

  test('sanitizes a rejected token exchange', async () => {
    const secret = 'invalid_grant-provider-detail';
    const { fetchImpl, calls } = recordingFetch(() =>
      new Response(JSON.stringify({ error: 'invalid_grant', error_description: secret }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );
    setAuthFetch(fetchImpl);

    await rejectsSanitized(oauth().login(manualInteraction(), {}), {
      code: 'login_failed',
      message: LOGIN_FAILED_MESSAGE,
      secret,
    });
    assert.equal(calls.length, 1);
  });

  test('bounds the token answer body', async () => {
    const oversized = `oversized-${'a'.repeat(MAX_BODY_BYTES)}`;
    const { fetchImpl } = recordingFetch(() =>
      new Response(JSON.stringify({ access_token: oversized, refresh_token: REFRESH_TOKEN, expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    setAuthFetch(fetchImpl);

    await rejectsSanitized(oauth().login(manualInteraction(), {}), {
      code: 'login_failed',
      message: LOGIN_FAILED_MESSAGE,
      secret: 'oversized',
    });
  });

  test('refuses a token answer without the credential fields', async () => {
    for (const answer of [
      { access_token: accountToken('acct-1'), refresh_token: REFRESH_TOKEN },
      { refresh_token: REFRESH_TOKEN, expires_in: 3600 },
      { access_token: accountToken('acct-1'), expires_in: 3600 },
      { access_token: '', refresh_token: REFRESH_TOKEN, expires_in: 3600 },
      { access_token: accountToken('acct-1'), refresh_token: REFRESH_TOKEN, expires_in: 0 },
      'not-json',
    ]) {
      const { fetchImpl } = recordingFetch(() =>
        answer === 'not-json'
          ? new Response('not-json', { status: 200, headers: { 'content-type': 'application/json' } })
          : jsonResponse(answer),
      );
      setAuthFetch(fetchImpl);

      await rejectsSanitized(oauth().login(manualInteraction(), {}), {
        code: 'login_failed',
        message: LOGIN_FAILED_MESSAGE,
      });
    }
  });

  test('cancels the login when the interaction its own signal aborts', async () => {
    const { fetchImpl, calls } = recordingFetch(() => tokenAnswer());
    setAuthFetch(fetchImpl);

    const interaction = manualInteraction({ pending: true, ignoreAbort: true });
    const login = oauth().login(interaction, {});
    await announcedEvent(interaction);
    interaction.controller.abort();

    await rejectsSanitized(login, { code: 'cancelled', message: CANCELLED_MESSAGE, name: 'AbortError' });
    assert.equal(calls.length, 0);
  });

  test('accepts an answer of exactly the body bound and refuses one byte more', async () => {
    const atLimit = loginAnswerOfSize(MAX_BODY_BYTES);
    setAuthFetch(recordingFetch(() => new Response(atLimit, { status: 200 })).fetchImpl);
    const credential = await oauth().login(manualInteraction(), {});
    assert.equal(credential.accountId, 'acct-1');

    const overLimit = loginAnswerOfSize(MAX_BODY_BYTES + 1);
    setAuthFetch(recordingFetch(() => new Response(overLimit, { status: 200 })).fetchImpl);
    await rejectsSanitized(oauth().login(manualInteraction(), {}), {
      code: 'login_failed',
      message: LOGIN_FAILED_MESSAGE,
      secret: 'aaaa',
    });
  });

  test('cancels the native reader when the token answer is one byte over the limit', async () => {
    let cancels = 0;
    setAuthFetch(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.alloc(MAX_BODY_BYTES));
        controller.enqueue(Buffer.from(' '));
      },
      cancel() { cancels++; },
    })));
    await assert.rejects(oauth().refresh({ refresh: REFRESH_TOKEN }), {
      code: 'login_failed',
      message: LOGIN_FAILED_MESSAGE,
    });
    assert.equal(cancels, 1);
  });

  test('settles on the caller deadline while a token body has stalled, without awaiting its cancel', async () => {
    let cancels = 0;
    const stalled = {
      ok: true,
      status: 200,
      body: {
        getReader() {
          return {
            read() {
              return new Promise(() => {});
            },
          };
        },
        cancel() {
          cancels += 1;
          return new Promise(() => {});
        },
      },
    };
    setAuthFetch(recordingFetch(() => stalled).fetchImpl);

    const interaction = manualInteraction();
    const login = oauth().login(interaction, {});
    await announcedEvent(interaction);
    interaction.controller.abort();

    await rejectsSanitized(login, { code: 'cancelled', message: CANCELLED_MESSAGE, name: 'AbortError' });
    assert.equal(cancels, 1);
  });

  test('discards an unread non-2xx token answer without reading it', async () => {
    let reads = 0;
    let cancels = 0;
    const refused = {
      ok: false,
      status: 401,
      body: {
        getReader() {
          reads += 1;
          throw new Error('a refused answer must not be read');
        },
        cancel() {
          cancels += 1;
        },
      },
    };
    setAuthFetch(recordingFetch(() => refused).fetchImpl);

    await rejectsSanitized(oauth().login(manualInteraction(), {}), {
      code: 'login_failed',
      message: LOGIN_FAILED_MESSAGE,
    });
    assert.equal(reads, 0);
    assert.equal(cancels, 1);
  });

  test('fails closed when the token identifies no subscription account', async () => {
    const answer = (overrides) => () => tokenAnswer(overrides);
    for (const overrides of [
      { access_token: jwt({ sub: 'user-1' }) },
      { access_token: jwt({ [ACCOUNT_CLAIM]: { chatgpt_account_id: '   ' } }) },
      { access_token: jwt({ [ACCOUNT_CLAIM]: { chatgpt_account_id: 42 } }) },
      { access_token: ACCESS_TOKEN },
    ]) {
      setAuthFetch(recordingFetch(answer(overrides)).fetchImpl);
      await rejectsSanitized(oauth().login(manualInteraction(), {}), {
        code: 'account_missing',
        message: ACCOUNT_MISSING_MESSAGE,
      });
    }
  });

  test('reads the account hint from the access token only, never the id token', async () => {
    setAuthFetch(
      recordingFetch(() =>
        tokenAnswer({ access_token: jwt({ sub: 'user-1' }), id_token: accountToken('acct-from-id-token') }),
      ).fetchImpl,
    );

    await rejectsSanitized(oauth().login(manualInteraction(), {}), {
      code: 'account_missing',
      message: ACCOUNT_MISSING_MESSAGE,
      secret: 'acct-from-id-token',
    });
  });
});

describe('the refresh hook', () => {
  test('rotates the credential at the fixed token endpoint, for the same account', async () => {
    const rotated = accountToken('acct-1');
    const { fetchImpl, calls } = recordingFetch(() =>
      tokenAnswer({ access_token: rotated, refresh_token: 'refresh-2', expires_in: 1800 }),
    );
    setAuthFetch(fetchImpl);

    const signal = new AbortController().signal;
    const credential = await oauth().refresh(
      { type: 'oauth', access: ACCESS_TOKEN, refresh: REFRESH_TOKEN, expires: 0, accountId: 'acct-1' },
      signal,
    );

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, TOKEN_URL);
    assert.equal(calls[0].options.redirect, 'error');
    assert.equal(calls[0].options.signal, signal);
    const body = new URLSearchParams(calls[0].options.body);
    assert.deepEqual([...body.keys()].sort(), ['client_id', 'grant_type', 'refresh_token']);
    assert.equal(body.get('grant_type'), 'refresh_token');
    assert.equal(body.get('client_id'), CLIENT_ID);
    assert.equal(body.get('refresh_token') === REFRESH_TOKEN, true, 'the stored refresh token is what was sent');

    assert.equal(credential.type, 'oauth');
    assert.equal(credential.access === rotated, true, 'the rotated token replaces the old one');
    assert.equal(credential.refresh === 'refresh-2', true, 'and the rotated refresh token too');
    assert.equal(credential.accountId, 'acct-1', 'the renewal stays on the account the login is bound to');
  });

  test('refuses a renewal that comes back for a different account', async () => {
    // A rotated token for another ChatGPT account is not a renewal of this login: it is refused
    // before it can be stored, and the sentence names the image login only — renewing it is the one
    // remedy this state can reach, and no second account is ever offered.
    for (const claimed of ['acct-2', 'acct-11', 'acct-different']) {
      setAuthFetch(
        recordingFetch(() => tokenAnswer({ access_token: accountToken(claimed), refresh_token: 'refresh-2' })).fetchImpl,
      );
      await rejectsSanitized(
        oauth().refresh(
          { type: 'oauth', access: ACCESS_TOKEN, refresh: REFRESH_TOKEN, expires: 0, accountId: 'acct-1' },
          new AbortController().signal,
        ),
        { code: 'account_mismatch', message: ACCOUNT_MISMATCH_MESSAGE },
      );
    }
    // One remedy, the one this state can reach, and no bare provider id anywhere else.
    const stripped = ACCOUNT_MISMATCH_MESSAGE.split(PREFERRED_REMEDY).join('');
    assert.equal(ACCOUNT_MISMATCH_MESSAGE.includes(PREFERRED_REMEDY), true, 'renewing the image login is the remedy');
    assert.equal(ACCOUNT_MISMATCH_MESSAGE.includes(FALLBACK_REMEDY), false, 'the account login is not offered here');
    assert.equal(/[a-z][a-z0-9]*(?:-[a-z0-9]+)+/.test(stripped), false, 'and no id appears outside that remedy');
  });

  test('keeps the account and the refresh token the rotation did not replace', async () => {
    const bare = jwt({ sub: 'user-1' });
    setAuthFetch(recordingFetch(() => tokenAnswer({ access_token: bare, refresh_token: undefined })).fetchImpl);

    const credential = await oauth().refresh(
      { type: 'oauth', access: ACCESS_TOKEN, refresh: REFRESH_TOKEN, expires: 0, accountId: 'acct-1' },
      new AbortController().signal,
    );

    assert.equal(credential.accountId, 'acct-1');
    assert.equal(credential.refresh === REFRESH_TOKEN, true, 'the refresh token the rotation did not replace');
  });

  test('fails closed when neither the rotated token nor the credential names an account', async () => {
    setAuthFetch(recordingFetch(() => tokenAnswer({ access_token: jwt({ sub: 'user-1' }) })).fetchImpl);

    await rejectsSanitized(
      oauth().refresh({ type: 'oauth', access: ACCESS_TOKEN, refresh: REFRESH_TOKEN, expires: 0 }, new AbortController().signal),
      { code: 'account_missing', message: ACCOUNT_MISSING_MESSAGE },
    );
  });

  test('sanitizes a rejected refresh', async () => {
    const secret = 'refresh-rejected-provider-detail';
    setAuthFetch(
      recordingFetch(() =>
        new Response(JSON.stringify({ error: 'invalid_grant', error_description: secret }), { status: 400 }),
      ).fetchImpl,
    );

    await rejectsSanitized(
      oauth().refresh({ type: 'oauth', access: ACCESS_TOKEN, refresh: REFRESH_TOKEN, expires: 0 }, new AbortController().signal),
      { code: 'login_failed', message: LOGIN_FAILED_MESSAGE, secret },
    );
  });

  test('refuses a stored credential it cannot read instead of a native error', async () => {
    for (const stored of [{}, { refresh: 42 }, { refresh: '   ' }, { get refresh() { throw new Error('inner-detail'); } }, undefined]) {
      await rejectsSanitized(oauth().refresh(stored, new AbortController().signal), {
        code: 'relogin_required',
        message: RELOGIN_REQUIRED_MESSAGE,
      });
    }
  });

  test('refuses to refresh a credential with no refresh token', async () => {
    const { fetchImpl, calls } = recordingFetch(() => tokenAnswer());
    setAuthFetch(fetchImpl);

    await rejectsSanitized(
      oauth().refresh({ type: 'oauth', access: ACCESS_TOKEN, refresh: '', expires: 0 }, new AbortController().signal),
      { code: 'relogin_required', message: RELOGIN_REQUIRED_MESSAGE },
    );
    assert.equal(calls.length, 0);
  });
});

describe('resolveImageAuth prefers codex-images and falls back only when it is absent', () => {
  test('uses the image login when it holds an OAuth credential', async () => {
    const primary = oauthAnswer('acct-1');
    const modelRegistry = registry({ [PROVIDER_ID]: primary, [FALLBACK_PROVIDER_ID]: oauthAnswer('acct-fallback') });

    const resolved = await resolveImageAuth({ modelRegistry }, new AbortController().signal);
    assert.deepEqual(shape(resolved), { type: 'object', keys: ['accessToken', 'accountId', 'login'] }, 'the one credential shape, plus the opaque routing kind');
    assert.equal(resolved.login, 'preferred', 'and WHICH login it came from: an enum, never a credential');
    assert.equal(resolved.accountId === 'acct-1', true, 'the account the preferred login claims');
    assert.equal(resolved.accessToken === primary.resolved.auth.apiKey, true, 'and its own token');
    assert.deepEqual(modelRegistry.asked, [PROVIDER_ID], 'the account login is never consulted');
  });

  test('uses the stored ChatGPT/Codex account login when the image login is absent', async () => {
    const fallback = oauthAnswer('acct-account');
    const modelRegistry = registry({
      [PROVIDER_ID]: { resolved: undefined, status: { configured: false } },
      [FALLBACK_PROVIDER_ID]: fallback,
    });

    const resolved = await resolveImageAuth({ modelRegistry }, new AbortController().signal);
    assert.deepEqual(shape(resolved), { type: 'object', keys: ['accessToken', 'accountId', 'login'] }, 'the one credential shape, plus the opaque routing kind');
    assert.equal(resolved.login, 'fallback', 'and WHICH login it came from: an enum, never a credential');
    assert.equal(resolved.accountId === 'acct-account', true, 'the account the fallback claims');
    assert.equal(resolved.accessToken === fallback.resolved.auth.apiKey, true, 'and its own token');
    assert.deepEqual(modelRegistry.asked, [PROVIDER_ID, FALLBACK_PROVIDER_ID], 'preferred first, fallback second');
  });

  test('carries WHICH login failed, so a refusal names the remedy its state can reach', async () => {
    // Blocker C: every refusal says which login it is about — the image login when that login is
    // present but unusable, the account login when the image login was genuinely absent and THAT one
    // fails, and both only when neither is stored. The value is an opaque enum: no id, no token, no
    // account id travels with it.
    const absent = { resolved: undefined, status: { configured: false } };
    const cases = [
      ['a blank image credential', { [PROVIDER_ID]: { resolved: { auth: { apiKey: '' }, source: 'OAuth' }, status: { configured: true } } }, 'login_required', LOGIN_KINDS.PREFERRED],
      ['a claimless image token', { [PROVIDER_ID]: { resolved: { auth: { apiKey: jwt({ sub: 'user-1' }) }, source: 'OAuth' }, status: { configured: true } } }, 'account_missing', LOGIN_KINDS.PREFERRED],
      ['an image lookup that failed', { [PROVIDER_ID]: { throws: new Error('lookup') } }, 'relogin_required', LOGIN_KINDS.PREFERRED],
      ['a blank account credential after genuine absence', { [PROVIDER_ID]: absent, [FALLBACK_PROVIDER_ID]: { resolved: { auth: { apiKey: '' }, source: 'OAuth' }, status: { configured: true } } }, 'login_required', LOGIN_KINDS.FALLBACK],
      ['a claimless account token', { [PROVIDER_ID]: absent, [FALLBACK_PROVIDER_ID]: { resolved: { auth: { apiKey: jwt({ sub: 'user-1' }) }, source: 'OAuth' }, status: { configured: true } } }, 'account_missing', LOGIN_KINDS.FALLBACK],
      ['an account lookup that failed', { [PROVIDER_ID]: absent, [FALLBACK_PROVIDER_ID]: { throws: new Error('lookup') } }, 'relogin_required', LOGIN_KINDS.FALLBACK],
      ['no login at all', { [PROVIDER_ID]: absent, [FALLBACK_PROVIDER_ID]: absent }, 'login_required', LOGIN_KINDS.BOTH],
    ];
    for (const [label, providers, code, kind] of cases) {
      const modelRegistry = registry(providers);
      await assert.rejects(resolveImageAuth({ modelRegistry }, new AbortController().signal), (error) => {
        assert.equal(error.code, code, label);
        assert.equal(error.login, kind, `${label}: the kind the sentence will use`);
        assert.equal(error.login.includes(PROVIDER_ID) || error.login.includes(FALLBACK_PROVIDER_ID), false, `${label}: an enum, never an id`);
        return true;
      }, label);
      // The account login is read only after the image login answered with nothing.
      assert.deepEqual(modelRegistry.asked, kind === LOGIN_KINDS.PREFERRED ? [PROVIDER_ID] : [PROVIDER_ID, FALLBACK_PROVIDER_ID], `${label}: the read order`);
    }
  });

  test('reports the exact missing-login error, naming both remedies in order', async () => {
    const modelRegistry = registry({
      [PROVIDER_ID]: { resolved: undefined, status: { configured: false } },
      [FALLBACK_PROVIDER_ID]: { resolved: undefined, status: { configured: false } },
    });

    await assert.rejects(resolveImageAuth({ modelRegistry }, new AbortController().signal), (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.code, 'login_required');
      assert.equal(error.message === LOGIN_REQUIRED_MESSAGE, true, 'the fixed missing-login sentence');
      assert.ok(error.message.includes(PREFERRED_REMEDY), 'the remedy names the image login first');
      assert.ok(error.message.includes(FALLBACK_REMEDY), 'and the account login Pi already holds');
      assert.ok(
        error.message.indexOf(PREFERRED_REMEDY) < error.message.indexOf(FALLBACK_REMEDY),
        'preferred before fallback',
      );
      return true;
    });
  });

  test('distinguishes a login Pi reports but cannot resolve, from either provider', async () => {
    const primaryUnresolved = registry({
      [PROVIDER_ID]: { resolved: undefined, status: { configured: true } },
      [FALLBACK_PROVIDER_ID]: oauthAnswer('acct-account'),
    });
    await assert.rejects(resolveImageAuth({ modelRegistry: primaryUnresolved }, new AbortController().signal), (error) => {
      assert.equal(error.code, 'relogin_required');
      assert.equal(error.message === RELOGIN_REQUIRED_MESSAGE, true, 'the fixed renewal sentence');
      assert.equal(error.message === LOGIN_REQUIRED_MESSAGE, false, 'never the missing-login one');
      return true;
    });
    assert.deepEqual(primaryUnresolved.asked, [PROVIDER_ID], 'the account login is never consulted');
    assert.deepEqual(primaryUnresolved.statusAsked, [PROVIDER_ID], 'only the preferred login is asked about');

    const fallbackUnresolved = registry({
      [PROVIDER_ID]: { resolved: undefined, status: { configured: false } },
      [FALLBACK_PROVIDER_ID]: { resolved: undefined, status: { configured: true } },
    });
    await assert.rejects(resolveImageAuth({ modelRegistry: fallbackUnresolved }, new AbortController().signal), (error) => {
      assert.equal(error.code, 'relogin_required');
      assert.equal(error.message === RELOGIN_REQUIRED_MESSAGE, true, 'the fixed renewal sentence');
      return true;
    });
    assert.deepEqual(fallbackUnresolved.asked, [PROVIDER_ID, FALLBACK_PROVIDER_ID], 'one login, then the other');
  });

  test('never switches to the account login after the image login answers with a credential', async () => {
    for (const source of ['stored API key', 'models_json_key', 'environment', 'openai plan-sharing', 'OAuth ', '']) {
      for (const status of [{ configured: true }, { configured: false }]) {
        const modelRegistry = registry({
          [PROVIDER_ID]: { resolved: { auth: { apiKey: accountToken('acct-1') }, source }, status },
          [FALLBACK_PROVIDER_ID]: oauthAnswer('acct-account'),
        });
        await rejectsSanitized(resolveImageAuth({ modelRegistry }, new AbortController().signal), {
          code: 'login_required',
          message: LOGIN_REQUIRED_MESSAGE,
          secret: 'acct-1',
        });
        assert.deepEqual(modelRegistry.asked, [PROVIDER_ID], `${source}: no second provider after a refusal`);
      }
    }
  });

  test('never accepts a credential from another source at either provider', async () => {
    const modelRegistry = registry({
      [PROVIDER_ID]: { resolved: { auth: { apiKey: accountToken('acct-1') }, source: 'stored API key' } },
      [FALLBACK_PROVIDER_ID]: { resolved: { auth: { apiKey: accountToken('acct-2') }, source: 'stored API key' } },
    });
    await rejectsSanitized(resolveImageAuth({ modelRegistry }, new AbortController().signal), {
      code: 'login_required',
      message: LOGIN_REQUIRED_MESSAGE,
      secret: 'acct-1',
    });
    assert.equal(modelRegistry.asked.includes(FALLBACK_PROVIDER_ID), false, 'an API key is never a reason to ask again');
  });

  test('refuses an OAuth answer with no access token instead of falling back', async () => {
    for (const auth of [{}, { apiKey: '' }, { apiKey: '   ' }]) {
      const modelRegistry = registry({
        [PROVIDER_ID]: { resolved: { auth, source: 'OAuth' }, status: { configured: true } },
        [FALLBACK_PROVIDER_ID]: oauthAnswer('acct-account'),
      });
      await rejectsSanitized(resolveImageAuth({ modelRegistry }, new AbortController().signal), {
        code: 'login_required',
        message: LOGIN_REQUIRED_MESSAGE,
      });
      assert.deepEqual(modelRegistry.asked, [PROVIDER_ID], 'a present but broken credential is not "absent"');
    }
  });

  test('fails closed when the access token names no subscription account, borrowing none', async () => {
    const claimless = [
      ACCESS_TOKEN,
      jwt({ sub: 'user-1' }),
      jwt({ [ACCOUNT_CLAIM]: { chatgpt_account_id: '   ' } }),
      jwt({ [ACCOUNT_CLAIM]: { chatgpt_account_id: 42 } }),
      jwt({ 'https://example.com/auth': { chatgpt_account_id: 'other' } }),
      jwt({ [ACCOUNT_CLAIM]: 'not-an-object' }),
    ];
    for (const apiKey of claimless) {
      // A preferred login that resolves but names no account fails closed: the account login
      // Pi already holds is never read, because that would be an account switch.
      const preferred = registry({
        [PROVIDER_ID]: { resolved: { auth: { apiKey }, source: 'OAuth' }, status: { configured: true } },
        [FALLBACK_PROVIDER_ID]: oauthAnswer('acct-from-the-other-login'),
      });
      await rejectsSanitized(resolveImageAuth({ modelRegistry: preferred }, new AbortController().signal), {
        code: 'account_missing',
        message: ACCOUNT_MISSING_MESSAGE,
        secret: 'acct-from-the-other-login',
      });
      assert.deepEqual(preferred.asked, [PROVIDER_ID], 'the fallback is never read after this refusal');

      // The same token at the fallback position fails closed too: it is not the preferred login,
      // and no third provider exists.
      const fallback = registry({
        [PROVIDER_ID]: { resolved: undefined, status: { configured: false } },
        [FALLBACK_PROVIDER_ID]: { resolved: { auth: { apiKey }, source: 'OAuth' }, status: { configured: true } },
      });
      await rejectsSanitized(resolveImageAuth({ modelRegistry: fallback }, new AbortController().signal), {
        code: 'account_missing',
        message: ACCOUNT_MISSING_MESSAGE,
      });
      assert.deepEqual(fallback.asked, [PROVIDER_ID, FALLBACK_PROVIDER_ID], 'two logins, and no third');
    }
  });

  test('treats a failed lookup as a refusal, never as absence', async () => {
    const secret = 'registry-internal-detail';
    // A throw, a rejection and an unreadable status are FAILURES: each one is a sanitized refusal
    // and the account login is never read beside it. The status the registry reports does not
    // change that — a broken read is not proof that nothing is stored.
    const failures = [
      { syncThrow: new Error(secret), status: { configured: false } },
      { throws: new Error(secret), status: { configured: false } },
      { syncThrow: new Error(secret), status: { configured: true } },
      { resolved: undefined, statusThrows: new Error(secret) },
      { resolved: undefined, status: undefined },
      { resolved: undefined, status: {} },
      { resolved: undefined, status: { configured: 'false' } },
    ];
    for (const entry of failures) {
      const modelRegistry = registry({
        [PROVIDER_ID]: entry,
        [FALLBACK_PROVIDER_ID]: oauthAnswer('acct-account'),
      });
      await assert.rejects(resolveImageAuth({ modelRegistry }, new AbortController().signal), (error) => {
        assert.equal(error.code, 'relogin_required', JSON.stringify(Object.keys(entry)));
        assert.equal(error.message === RELOGIN_REQUIRED_MESSAGE, true, 'the fixed renewal sentence');
        assert.equal(error.message.includes(secret), false, 'the registry\'s own text never escapes');
        assert.equal(error.stack === undefined, true, 'a refusal carries no stack');
        return true;
      });
      assert.deepEqual(modelRegistry.asked, [PROVIDER_ID], 'no second provider after a failure');
    }
  });

  test('falls through only on a successful read that reports no login, and reads one fallback', async () => {
    const modelRegistry = registry({
      [PROVIDER_ID]: { resolved: undefined, status: { configured: false } },
      [FALLBACK_PROVIDER_ID]: oauthAnswer('acct-account'),
    });
    const credential = await resolveImageAuth({ modelRegistry }, new AbortController().signal);
    assert.equal(credential.accountId, 'acct-account');
    assert.deepEqual(modelRegistry.asked, [PROVIDER_ID, FALLBACK_PROVIDER_ID], 'preferred first, fallback second');
  });

  test('a cancel that lands before the fallback read never starts it', async () => {
    const controller = new AbortController();
    const modelRegistry = registry({
      [PROVIDER_ID]: { resolved: undefined, status: { configured: false }, onStatus: () => controller.abort() },
      [FALLBACK_PROVIDER_ID]: oauthAnswer('acct-account'),
    });
    await rejectsSanitized(resolveImageAuth({ modelRegistry }, controller.signal), {
      code: 'cancelled',
      message: CANCELLED_MESSAGE,
      name: 'AbortError',
    });
    assert.deepEqual(modelRegistry.asked, [PROVIDER_ID], 'the account login is never read after a cancel');
  });

  test('refuses a host answer it cannot read instead of a native error', async () => {
    // The registry answer is untrusted input too: a getter that throws is a failed lookup, never a
    // native error and never a reason to read the account login.
    const answers = [
      () => ({ get source() { throw new Error('inner-detail'); } }),
      () => ({ get auth() { throw new Error('inner-detail'); }, source: 'OAuth' }),
      () => ({ auth: { get apiKey() { throw new Error('inner-detail'); } }, source: 'OAuth' }),
    ];
    for (const answer of answers) {
      const modelRegistry = {
        getProviderAuth: () => answer(),
        getProviderAuthStatus: () => ({ configured: true }),
      };
      await rejectsSanitized(resolveImageAuth({ modelRegistry }, new AbortController().signal), {
        code: 'relogin_required',
        message: RELOGIN_REQUIRED_MESSAGE,
      });
    }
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

  test('honours an already-aborted signal without reading either credential', async () => {
    const modelRegistry = registry({ [PROVIDER_ID]: oauthAnswer('acct-1'), [FALLBACK_PROVIDER_ID]: oauthAnswer('acct-2') });
    const controller = new AbortController();
    controller.abort();

    await rejectsSanitized(resolveImageAuth({ modelRegistry }, controller.signal), {
      code: 'cancelled',
      message: CANCELLED_MESSAGE,
      name: 'AbortError',
    });
    assert.deepEqual(modelRegistry.asked, []);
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

  test('no refusal names a provider except inside the remedy it gives', async () => {
    const stripped = (message) => message.split(PREFERRED_REMEDY).join('').split(FALLBACK_REMEDY).join('');
    const providerLike = /[a-z][a-z0-9]*(?:-[a-z0-9]+)+/;

    // Every fixed sentence, including the login-failure one the OAuth surface returns: each names
    // both remedies, preferred first, and names no provider anywhere else.
    for (const message of [LOGIN_REQUIRED_MESSAGE, RELOGIN_REQUIRED_MESSAGE, ACCOUNT_MISSING_MESSAGE, LOGIN_FAILED_MESSAGE]) {
      assert.equal(providerLike.test(stripped(message)), false, 'no provider id outside a `/login` remedy');
      assert.equal(message.includes(PREFERRED_REMEDY), true, 'the image login is the preferred remedy');
      assert.equal(message.includes(FALLBACK_REMEDY), true, 'and the account login is the other one');
      assert.equal(message.indexOf(PREFERRED_REMEDY) < message.indexOf(FALLBACK_REMEDY), true, 'preferred before fallback');
    }

    const cases = [
      [{ [PROVIDER_ID]: { resolved: undefined, status: { configured: false } }, [FALLBACK_PROVIDER_ID]: { resolved: undefined, status: { configured: false } } }],
      [{ [PROVIDER_ID]: { resolved: undefined, status: { configured: true } } }],
      [{ [PROVIDER_ID]: { resolved: { auth: { apiKey: jwt({ sub: 'user-1' }) }, source: 'OAuth' } } }],
    ];
    for (const providers of cases) {
      const modelRegistry = registry(providers);
      await assert.rejects(resolveImageAuth({ modelRegistry }, new AbortController().signal), (error) => {
        assert.equal(providerLike.test(stripped(error.message)), false, 'no provider outside the remedy');
        assert.equal(stripped(error.message).includes('account'), true, 'an account is never named as a provider');
        assert.equal(error.stack === undefined, true, 'and no refusal carries a stack');
        return true;
      });
    }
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

describe('the loopback callback listener', () => {
  // The fixed redirect's own authority: the browser reaches the callback at `localhost:1455`, so
  // that is the only Host this listener answers. Every request below carries it unless a test is
  // deliberately probing another one.
  function request(port, path, host = CALLBACK_AUTHORITY) {
    return new Promise<any>((resolve, reject) => {
      const req = http.request({ host: CALLBACK_HOST, port, path, method: 'GET', headers: { host } }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  test('answers only the fixed callback authority', async () => {
    assert.equal(CALLBACK_AUTHORITY, 'localhost:1455', 'the authority the fixed redirect names');
    const listener = await createLoopbackListener({ port: 0, state: 'state-1' });
    try {
      const foreign = await request(listener.port, `${CALLBACK_PATH}?code=code-1&state=state-1`, 'evil.example');
      assert.equal(foreign.status, 404, 'a foreign Host is not this callback');
      assert.equal(foreign.body.includes('code-1'), false, 'and the query is never echoed');

      const otherOrigin = await request(listener.port, `${CALLBACK_PATH}?code=code-1&state=state-1`, '127.0.0.1:1455');
      assert.equal(otherOrigin.status, 404, 'the loopback address is not the redirect origin either');

      const accepted = await request(listener.port, `${CALLBACK_PATH}?code=code-1&state=state-1`);
      assert.equal(accepted.status, 200, 'the attempt survived both refusals');
      const outcome = await listener.result;
      assert.equal(outcome.code === 'code-1', true, 'the accepted code');
      assert.equal(outcome.state === 'state-1', true, 'and the state it proved');
    } finally {
      listener.close();
    }
  });

  test('answers only the exact callback path on the loopback host', async () => {
    const listener = await createLoopbackListener({ port: 0, state: 'state-1' });
    try {
      assert.equal(listener.host, CALLBACK_HOST);
      const ignored = await request(listener.port, '/somewhere-else?code=code-1&state=state-1');
      assert.equal(ignored.status, 404);

      const accepted = await request(listener.port, `${CALLBACK_PATH}?code=code-1&state=state-1`);
      assert.equal(accepted.status, 200);
      assert.ok(!accepted.body.includes('code-1'), 'the answer never echoes the callback query');

      const outcome = await listener.result;
      assert.equal(outcome.code === 'code-1', true, 'the accepted code');
      assert.equal(outcome.state === 'state-1', true, 'and the state it proved');
    } finally {
      listener.close();
    }
  });

  test('refuses a stale state with 4xx and stays available for the correct call', async () => {
    const listener = await createLoopbackListener({ port: 0, state: 'state-1' });
    try {
      const stale = await request(listener.port, `${CALLBACK_PATH}?code=stale-code&state=state-2`);
      assert.equal(stale.status, 400);

      const accepted = await request(listener.port, `${CALLBACK_PATH}?code=code-1&state=state-1`);
      assert.equal(accepted.status, 200);
      const outcome = await listener.result;
      assert.equal(outcome.code === 'code-1', true, 'the accepted code');
      assert.equal(outcome.state === 'state-1', true, 'and the state it proved');
    } finally {
      listener.close();
    }
  });

  test('ignores optional response fields but rejects nonliteral paths and nonmatching Unicode state', async () => {
    const listener = await createLoopbackListener({ port: 0, state: 'state-1' });
    try {
      const normalized = await request(listener.port, `/auth/./callback?code=bad&state=state-1`);
      assert.equal(normalized.status, 404);
      const foreign = await request(listener.port, `${CALLBACK_PATH}?code=bad&state=%C3%A9tate-1`);
      assert.equal(foreign.status, 400);
      const valid = await request(listener.port, `${CALLBACK_PATH}?code=good&scope=openid+profile&state=state-1`);
      assert.equal(valid.status, 200);
      const outcome = await listener.result;
      assert.equal(outcome.code === 'good', true, 'the accepted code');
      assert.equal(outcome.state === 'state-1', true, 'and the state it proved');
    } finally {
      listener.close();
    }
  });

  test('refuses a duplicated callback parameter and stays available', async () => {
    const listener = await createLoopbackListener({ port: 0, state: 'state-1' });
    try {
      const duplicated = await request(listener.port, `${CALLBACK_PATH}?code=code-1&code=code-2&state=state-1`);
      assert.equal(duplicated.status, 400);

      const accepted = await request(listener.port, `${CALLBACK_PATH}?code=code-1&state=state-1`);
      assert.equal(accepted.status, 200);
      const outcome = await listener.result;
      assert.equal(outcome.code === 'code-1', true, 'the accepted code');
      assert.equal(outcome.state === 'state-1', true, 'and the state it proved');
    } finally {
      listener.close();
    }
  });

  test('refuses a callback that carries a provider error', async () => {
    const listener = await createLoopbackListener({ port: 0, state: 'state-1' });
    try {
      const refused = await request(listener.port, `${CALLBACK_PATH}?error=access_denied&state=state-1`);
      assert.equal(refused.status, 400);

      await assert.rejects(listener.result, (error) => {
        assert.equal(error.message === LOGIN_FAILED_MESSAGE, true, 'the fixed sentence');
        assert.equal(error.message.includes('access_denied'), false, 'no provider text');
        return true;
      });
    } finally {
      listener.close();
    }
  });

  test('refuses a missing, empty or non-string login state with its own fixed, stackless sentence', () => {
    for (const state of [undefined, '', 42, {}, null, false]) {
      let caught = null;
      try {
        createLoopbackListener({ port: 0, state });
      } catch (error) {
        caught = error;
      }
      assert.equal(caught !== null, true, `${typeof state}: a refusal is thrown, and no listener is created`);
      assert.equal(caught instanceof ImageAuthError, true, `${typeof state}: this module\'s own refusal type`);
      assert.equal(caught.code === 'login_failed', true, `${typeof state}: the module\'s fixed code`);
      assert.equal(caught.message === LOGIN_FAILED_MESSAGE, true, `${typeof state}: the module\'s fixed sentence`);
      assert.equal(caught.stack === undefined, true, `${typeof state}: a refusal carries no stack`);
      assert.equal(caught instanceof TypeError, false, `${typeof state}: never a TypeError`);
      assert.equal(/state|EADDR|listen|argument/i.test(caught.message), false, `${typeof state}: no argument or OS text`);
    }
  });

  test('a port that is already bound rejects with the same fixed, stackless refusal', async () => {
    // Hold a real port in this process, then ask the listener for it: the OS refuses the bind.
    const blocker = await new Promise<any>((resolve) => {
      const server = http.createServer(() => {});
      server.listen(0, CALLBACK_HOST, () => resolve(server));
    });
    try {
      await assert.rejects(createLoopbackListener({ port: blocker.address().port, state: 'state-1' }), (error) => {
        assert.equal(error instanceof ImageAuthError, true, 'this module\'s own refusal type');
        assert.equal(error.code === 'login_failed', true, 'the module\'s fixed code, never the OS one');
        assert.equal(error.message === LOGIN_FAILED_MESSAGE, true, 'the module\'s fixed sentence');
        assert.equal(error.stack === undefined, true, 'a refusal carries no stack');
        // Nothing the OS said reaches the caller: not its message, not its errno.
        assert.equal(error.message.includes('EADDRINUSE'), false, 'no OS errno in the sentence');
        assert.equal(error.message.includes('listen'), false, 'no OS text in the sentence');
        assert.equal(JSON.stringify({ code: error.code }).includes('EADDR'), false, 'no OS code on the refusal');
        return true;
      });
    } finally {
      blocker.close();
    }
  });

  test('refuses an out-of-range loopback port without a native error', async () => {
    await assert.rejects(
      async () => createLoopbackListener({ port: 65536, state: 'test-state' }),
      (error) => {
        assertSanitized(error, { expectedMessage: LOGIN_FAILED_MESSAGE, code: 'login_failed' });
        assert.equal('stack' in error || 'errno' in error || 'address' in error, false);
        return true;
      },
    );
  });

  test('closes cleanly twice, and a close that throws never reaches the login', async () => {
    // The cleanup boundary: a server the OS already dropped must not hand back a native error, and
    // the login's own finally must survive a close that throws instead of replacing its result.
    const listener = await createLoopbackListener({ port: 0, state: 'state-1' });
    listener.close();
    listener.close();

    setAuthFetch(recordingFetch(() => tokenAnswer()).fetchImpl);
    let settle;
    setCallbackListener(() => ({
      result: new Promise((resolve) => {
        settle = resolve;
      }),
      close() {
        throw Object.assign(new Error('a native close failure'), { errno: -1, address: '127.0.0.1' });
      },
    }));
    const interaction = manualInteraction({ pending: true });
    const login = oauth().login(interaction, {});
    const event = await announcedEvent(interaction);
    settle({ code: 'code-1', state: new URL(event.url).searchParams.get('state') });

    const credential = await login;
    assert.equal(credential.accountId === 'acct-1', true, 'the login still answers with its credential');
    assert.equal(credential.type === 'oauth', true);
  });
});
