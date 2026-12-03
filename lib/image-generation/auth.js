'use strict';
// T1 (S2, S3 — image-generation): the Pi-owned `odd-images` auth provider and the credential
// resolution the image tool uses.
//
// What this module owns, and refuses to share:
// - ONE provider id, `odd-images`, with native Pi OAuth auth and nothing else. It is an auth-only
//   provider: it declares no chat model and its two streaming entry points throw, so a chat
//   request can never be served with these credentials. `/login odd-images` is the only way in.
// - ONE OAuth protocol, written here from the protocol itself: the fixed authorize and token
//   endpoints, the public client, the fixed loopback redirect, PKCE S256, a random state, and the
//   three extra authorize flags the subscription flow needs. Nothing is configurable and nothing
//   is copied from a chat login.
// - The credential is `{type:'oauth', access, refresh, expires, accountId}`. `accountId` is a
//   routing HINT read from the `https://api.openai.com/auth` claim of the JWT; when the token does
//   not carry one the hint is absent and the server authenticates. It is never borrowed from
//   another provider, another account, or the chat login (risk item 2: the credential boundary).
// - Every failure is a sanitized error: one of the fixed codes below with one fixed sentence. No
//   token, body, URL, provider text or raw error is attached or formatted in, so a failure can be
//   shown and logged without carrying a secret.
// - The token answer is read under a byte bound and fetched with redirects refused, so a redirect
//   or an unexpected body cannot move the credential to another host or force unbounded buffering.
//
// Cancellation is the caller's whole-operation deadline: `signal` is checked at each step and
// passed to the network call. The Pi facade resolves the host's own credential (including its
// locked refresh) without a per-call signal, so an abort here stops THIS call waiting; it never
// pretends to cancel work the host owns.
//
// Two test seams (`setAuthFetch`, `setCallbackListener`) let a suite drive the protocol offline.
// Production code never calls them.

const crypto = require('node:crypto');
const http = require('node:http');

/** The one provider id this package owns. Nothing else is ever resolved for images. */
const PROVIDER_ID = 'odd-images';
const PROVIDER_NAME = 'Odd Images (ChatGPT subscription)';
const OAUTH_NAME = 'ChatGPT subscription';
const LOGIN_LABEL = 'Sign in with a ChatGPT subscription';

// The fixed protocol. There is no configuration for any of these values.
const AUTHORIZE_URL = 'https://auth.openai.com/oauth/authorize';
const TOKEN_URL = 'https://auth.openai.com/oauth/token';
const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const REDIRECT_URI = 'http://localhost:1455/auth/callback';
const REDIRECT_ORIGIN = 'http://localhost:1455';
const CALLBACK_PATH = '/auth/callback';
const CALLBACK_HOST = '127.0.0.1';
const CALLBACK_PORT = 1455;
const SCOPES = 'openid profile email offline_access';

// The three flags the authorize endpoint needs for this flow: the organization claim in the id
// token, the simplified codex flow, and the originator Pi presents itself as.
const AUTHORIZE_PARAMS = Object.freeze({
  id_token_add_organizations: 'true',
  codex_cli_simplified_flow: 'true',
  originator: 'pi',
});

// The claim that carries the account routing hint, and the field inside it.
const ACCOUNT_CLAIM = 'https://api.openai.com/auth';
const ACCOUNT_ID_FIELD = 'chatgpt_account_id';

// The token answer is small; anything larger is not this endpoint's answer.
const MAX_BODY_BYTES = 64 * 1024;
// A pasted callback URL is bounded too, so a paste cannot be used to buffer anything.
const MAX_MANUAL_INPUT_BYTES = 8 * 1024;
// A refreshed credential is treated as expired this long before it really is, so a request in
// flight cannot start with a token that expires while it runs.
const EXPIRY_SKEW_MS = 60 * 1000;

// ONE fixed sentence per failure. Nothing from the request or the answer is formatted in.
const MESSAGES = Object.freeze({
  login_required: 'Image login required. Run /login odd-images.',
  relogin_required: 'Image login needs to be renewed. Run /login odd-images again.',
  account_missing: 'This ChatGPT login does not identify a subscription account. Run /login odd-images again.',
  login_failed: 'Image login failed. Run /login odd-images.',
  cancelled: 'The image request was cancelled.',
  unsupported: 'odd-images is an auth-only provider and has no chat models.',
});

class ImageAuthError extends Error {
  constructor(code) {
    super(MESSAGES[code] ?? MESSAGES.login_failed);
    this.name = 'ImageAuthError';
    this.code = code;
  }
}

// A cancellation carries the name the host treats as an abort, not as a provider failure.
function cancelledError() {
  const error = new ImageAuthError('cancelled');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal) {
  if (signal && signal.aborted === true) throw cancelledError();
}

// Test seams. `null` restores the real implementation.
let authFetch = null;
let callbackListenerFactory = null;

function setAuthFetch(fetchImpl) {
  authFetch = typeof fetchImpl === 'function' ? fetchImpl : null;
}

function setCallbackListener(factory) {
  callbackListenerFactory = typeof factory === 'function' ? factory : null;
}

function currentFetch() {
  return authFetch || globalThis.fetch;
}

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

// PKCE (RFC 7636): a fresh 32-byte verifier per login and its S256 challenge.
function generatePkce() {
  const verifier = base64url(crypto.randomBytes(32));
  const challenge = base64url(crypto.createHash('sha256').update(verifier, 'ascii').digest());
  return { verifier, challenge };
}

// A fresh, unguessable state per login.
function generateState() {
  return base64url(crypto.randomBytes(32));
}

// The one authorize URL this package builds.
function buildAuthorizeUrl({ challenge, state }) {
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: SCOPES,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    ...AUTHORIZE_PARAMS,
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

// The payload of a JWT-shaped token, or undefined. A token that is not a JWT, or whose payload is
// not an object, simply carries no hint.
function jwtClaims(token) {
  if (typeof token !== 'string') return undefined;
  const parts = token.split('.');
  if (parts.length < 2 || parts[1] === '') return undefined;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' && !Array.isArray(claims) ? claims : undefined;
  } catch {
    return undefined;
  }
}

// The account routing hint, from the OpenAI auth claim only.
function accountIdFromJwt(token) {
  const claims = jwtClaims(token);
  const claim = claims && claims[ACCOUNT_CLAIM];
  if (!claim || typeof claim !== 'object' || Array.isArray(claim)) return undefined;
  const accountId = claim[ACCOUNT_ID_FIELD];
  if (typeof accountId !== 'string') return undefined;
  const trimmed = accountId.trim();
  return trimmed === '' ? undefined : trimmed;
}

// A pasted callback becomes `{code, state}` only when it is EXACTLY the fixed redirect: the fixed
// prefix, no fragment, no userinfo, no dot-normalized path, and one code and one state.
// Ignore unrecognized OAuth response fields (RFC 6749 §4.1.2); never echo errors.
function parseCallback(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  const failed = () => new ImageAuthError('login_failed');
  if (value === '' || Buffer.byteLength(value, 'utf8') > MAX_MANUAL_INPUT_BYTES) throw failed();
  // A raw `#` is a fragment even when it is empty, and `#` is never part of the fixed redirect.
  if (value.includes('#')) throw failed();
  // The fixed prefix alone rules out another origin, a port, userinfo and a dot-normalized path.
  if (!value.startsWith(`${REDIRECT_URI}?`)) throw failed();

  let url;
  try {
    url = new URL(value);
  } catch {
    throw failed();
  }
  if (url.origin !== REDIRECT_ORIGIN || url.pathname !== CALLBACK_PATH) throw failed();
  if (url.username !== '' || url.password !== '') throw failed();

  const code = singleSearchParam(url, 'code');
  const state = singleSearchParam(url, 'state');
  if (code === undefined || state === undefined || url.searchParams.has('error')) throw failed();
  return { code, state };
}

// Exactly one nonblank value for `name`, or undefined.
function singleSearchParam(url, name) {
  const values = url.searchParams.getAll(name);
  if (values.length !== 1) return undefined;
  const value = values[0];
  return value === '' ? undefined : value;
}

function stateMatches(expected, actual) {
  if (typeof actual !== 'string' || actual.length !== expected.length) return false;
  const actualBytes = Buffer.from(actual, 'utf8');
  const expectedBytes = Buffer.from(expected, 'utf8');
  return actualBytes.length === expectedBytes.length && crypto.timingSafeEqual(actualBytes, expectedBytes);
}

// Release an answer this client will not read. Cancellation is requested and never awaited: a
// stalled body must not hold the login past the caller's deadline.
function discardBody(response) {
  try {
    cancelBodyOrReader(response && response.body);
  } catch {
    /* a refused answer is not worth reporting */
  }
}

function cancelBodyOrReader(source) {
  try {
    if (!source || typeof source.cancel !== 'function') return;
    const cancelling = source.cancel();
    if (cancelling && typeof cancelling.catch === 'function') cancelling.catch(() => {});
  } catch {
    /* a refused answer is not worth reporting */
  }
}

// The token answer as text, under the byte bound. The reader is the bound: the body is never
// buffered whole before it is measured, an oversized one is dropped immediately, and the caller's
// deadline settles a body that has stalled. Nothing read here is ever reported.
async function readBoundedText(response, signal) {
  const failed = () => new ImageAuthError('login_failed');
  const body = response && response.body;

  if (!body || typeof body.getReader !== 'function') {
    if (response && typeof response.text === 'function') {
      const text = await response.text();
      if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) throw failed();
      return text;
    }
    throw failed();
  }

  const reader = body.getReader();
  const abort = abortRace(signal);
  let discarded = false;
  const discard = () => {
    if (discarded) return;
    discarded = true;
    cancelBodyOrReader(typeof reader.cancel === 'function' ? reader : body);
  };

  try {
    const chunks = [];
    let received = 0;
    for (;;) {
      const reading = reader.read();
      // A read that settles after the deadline lands on this handler, not on the process.
      if (reading && typeof reading.catch === 'function') reading.catch(() => {});
      const { value, done } = await Promise.race([reading, abort.promise]);
      if (done) break;
      if (!value) continue;
      received += value.byteLength;
      if (received > MAX_BODY_BYTES) {
        discard();
        throw failed();
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch (error) {
    discard();
    if (error instanceof ImageAuthError) throw ifAbortedOr(signal, error);
    throw ifAbortedOr(signal, failed());
  } finally {
    abort.cleanup();
    try { reader.releaseLock?.(); } catch { /* nothing to report */ }
  }
}

// The one POST this module makes to the token endpoint. Redirects are refused rather than
// followed, a non-2xx answer is dropped unread, and every failure — transport, status, body,
// JSON — collapses to the fixed sentence.
async function postToken(body, signal) {
  throwIfAborted(signal);

  let response;
  try {
    response = await currentFetch()(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      redirect: 'error',
      signal,
    });
  } catch {
    throw ifAbortedOr(signal, new ImageAuthError('login_failed'));
  }

  if (!response || response.ok !== true) {
    discardBody(response);
    throw new ImageAuthError('login_failed');
  }

  let payload;
  try {
    payload = JSON.parse(await readBoundedText(response, signal));
  } catch (error) {
    if (error instanceof ImageAuthError) throw error;
    throw ifAbortedOr(signal, new ImageAuthError('login_failed'));
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ImageAuthError('login_failed');
  }
  return payload;
}

function ifAbortedOr(signal, error) {
  return signal && signal.aborted === true ? cancelledError() : error;
}

// The token answer as a stored credential. `access_token`, a refresh token and a positive
// `expires_in` are required. The account hint comes from the ACCESS token only — never the id
// token, never another source — and a credential that names no account fails closed instead of
// producing one that cannot be routed. On refresh, the hint the same credential already carried is
// retained, because a rotation never changes accounts.
function credentialFromTokenAnswer(payload, previous) {
  const access = typeof payload.access_token === 'string' ? payload.access_token.trim() : '';
  const rotatedRefresh = typeof payload.refresh_token === 'string' ? payload.refresh_token.trim() : '';
  const refresh = rotatedRefresh !== '' ? rotatedRefresh : typeof previous?.refresh === 'string' ? previous.refresh : '';
  const expiresIn = Number(payload.expires_in);
  if (access === '' || refresh === '' || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new ImageAuthError('login_failed');
  }

  const accountId = accountIdFromJwt(access) || knownAccountId(previous);
  if (!accountId) throw new ImageAuthError('account_missing');

  return {
    type: 'oauth',
    access,
    refresh,
    expires: Date.now() + Math.max(0, expiresIn * 1000 - EXPIRY_SKEW_MS),
    accountId,
  };
}

// The account hint a stored credential already carries, when it is valid, and nothing else.
function knownAccountId(credential) {
  const accountId = credential && credential.accountId;
  if (typeof accountId !== 'string') return undefined;
  const trimmed = accountId.trim();
  return trimmed === '' ? undefined : trimmed;
}

// The loopback listener for the fixed redirect. It validates the login state BEFORE it marks the
// attempt consumed or answers 200, so a stale or foreign call is refused with a 4xx and the
// correct one can still arrive; only a callback that proves the state and is then denied by the
// provider terminates the attempt. It answers only the exact callback path, never echoes the
// query back, and closes any connection still open when the login ends. A port that cannot be
// bound rejects: the caller falls back to manual entry rather than failing the login.
function createLoopbackListener(options = {}) {
  const port = Number.isInteger(options.port) && options.port >= 0 ? options.port : CALLBACK_PORT;
  const host = typeof options.host === 'string' && options.host !== '' ? options.host : CALLBACK_HOST;
  const expectedState = options.state;
  if (typeof expectedState !== 'string' || expectedState === '') {
    throw new TypeError('createLoopbackListener requires the login state.');
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let settle = () => {};
    const result = new Promise((resolveResult, rejectResult) => {
      settle = (outcome) => {
        if (settled) return;
        settled = true;
        if (outcome.error) rejectResult(outcome.error);
        else resolveResult(outcome.value);
      };
    });
    result.catch(() => {});

    const server = http.createServer((request, response) => {
      const answer = (status, text) => {
        response.writeHead(status, {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
        });
        response.end(text);
      };

      const target = request.url;
      if (request.method !== 'GET' || typeof target !== 'string' || target.includes('#')
        || (target !== CALLBACK_PATH && !target.startsWith(`${CALLBACK_PATH}?`))) {
        answer(404, 'Not found.');
        return;
      }
      const requestUrl = new URL(target, REDIRECT_ORIGIN);

      const state = singleSearchParam(requestUrl, 'state');
      const codes = requestUrl.searchParams.getAll('code');
      const errors = requestUrl.searchParams.getAll('error');

      // The state is checked before anything is consumed: a stale call leaves the attempt
      // available for the real one.
      if (state === undefined || !stateMatches(expectedState, state)) {
        answer(400, 'Image login was not recognised.');
        return;
      }
      // A duplicated parameter cannot be a genuine callback either: refuse it without consuming
      // the attempt.
      if (codes.length > 1 || errors.length > 1) {
        answer(400, 'Image login was not recognised.');
        return;
      }

      // A callback that proves the state and is then denied ends the attempt: waiting cannot fix
      // a refusal the provider already made.
      if (errors.length === 1 || codes.length !== 1 || codes[0] === '') {
        answer(400, 'Image login was not completed.');
        settle({ error: new ImageAuthError('login_failed') });
        return;
      }

      answer(200, 'Image login received. You can return to the terminal.');
      settle({ value: { code: codes[0], state } });
    });

    server.once('error', (error) => {
      settle({ error: new ImageAuthError('login_failed') });
      reject(error);
    });
    server.listen(port, host, () => {
      resolve({
        host,
        port: server.address().port,
        result,
        close() {
          server.close();
          // Keep-alive sockets would otherwise hold the login's port until the host exits.
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        },
      });
    });
  });
}

// The listener, or null when the fixed port is taken. A failed bind is not a failed login: the
// manual-code prompt is offered either way. The login state goes to the listener so it can refuse
// a stale callback itself.
async function startListener(state) {
  try {
    const listener = await (callbackListenerFactory || createLoopbackListener)({ state });
    if (
      !listener ||
      !listener.result ||
      typeof listener.result.then !== 'function' ||
      typeof listener.close !== 'function'
    ) {
      return null;
    }
    listener.result.catch(() => {});
    return listener;
  } catch {
    return null;
  }
}

// A race participant that rejects as soon as the caller's deadline expires, so a host whose prompt
// ignores the abort still stops waiting.
function abortRace(signal) {
  let cleanup = () => {};
  const promise = new Promise((_resolve, reject) => {
    if (!signal) return;
    const onAbort = () => reject(cancelledError());
    if (signal.aborted === true) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    cleanup = () => signal.removeEventListener('abort', onAbort);
  });
  promise.catch(() => {});
  return { promise, cleanup };
}

// The interactive login: announce the authorize URL, take the code from the loopback listener or a
// pasted callback, validate the state and exchange the code.
async function loginImageAuth(interaction) {
  const signal = interaction && interaction.signal;
  throwIfAborted(signal);

  const { verifier, challenge } = generatePkce();
  const state = generateState();
  const listener = await startListener(state);
  const promptAbort = new AbortController();
  const abort = abortRace(signal);

  try {
    interaction.notify({
      type: 'auth_url',
      url: buildAuthorizeUrl({ challenge, state }),
      instructions: `Sign in with your ChatGPT account. If this machine cannot receive the redirect, paste the full ${REDIRECT_URI} URL the browser ends on.`,
    });

    const manual = Promise.resolve(
      interaction.prompt({
        type: 'manual_code',
        message: `Paste the full callback URL (${REDIRECT_URI}?code=…&state=…):`,
        placeholder: `${REDIRECT_URI}?code=…&state=…`,
        signal: promptAbort.signal,
      }),
    ).then(parseCallback);
    manual.catch(() => {});

    const race = listener ? [manual, listener.result, abort.promise] : [manual, abort.promise];
    const callback = await Promise.race(race);

    if (signal && signal.aborted === true) throw cancelledError();
    if (!stateMatches(state, callback.state)) throw new ImageAuthError('login_failed');

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: callback.code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: verifier,
    });
    return credentialFromTokenAnswer(await postToken(body, signal));
  } catch (error) {
    if (signal && signal.aborted === true) throw cancelledError();
    if (error instanceof ImageAuthError) throw error;
    throw new ImageAuthError('login_failed');
  } finally {
    abort.cleanup();
    promptAbort.abort();
    if (listener) listener.close();
  }
}

// The host's locked refresh: `signal` is the host's, and the request carries it.
async function refreshImageAuth(credential, signal) {
  throwIfAborted(signal);
  const refresh = credential && typeof credential.refresh === 'string' ? credential.refresh.trim() : '';
  if (refresh === '') throw new ImageAuthError('relogin_required');

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: CLIENT_ID,
    refresh_token: refresh,
  });
  return credentialFromTokenAnswer(await postToken(body, signal), credential);
}

// Request auth for a stored credential: the access token and nothing else.
async function toAuth(credential) {
  return { apiKey: credential.access };
}

// The auth-only provider Pi registers. It owns the login and no chat behavior at all.
function createImageAuthProvider() {
  const unsupported = () => {
    throw new ImageAuthError('unsupported');
  };
  return {
    id: PROVIDER_ID,
    name: PROVIDER_NAME,
    auth: {
      oauth: {
        name: OAUTH_NAME,
        isSubscription: true,
        loginLabel: LOGIN_LABEL,
        login: loginImageAuth,
        refresh: refreshImageAuth,
        toAuth,
      },
    },
    getModels: () => [],
    stream: unsupported,
    streamSimple: unsupported,
  };
}

function registerImageAuth(pi) {
  if (!pi || typeof pi.registerProvider !== 'function') {
    throw new TypeError('registerImageAuth requires the Pi extension API.');
  }
  pi.registerProvider(createImageAuthProvider());
}

function providerConfigured(registry) {
  try {
    if (typeof registry.getProviderAuthStatus !== 'function') return false;
    const status = registry.getProviderAuthStatus(PROVIDER_ID);
    return Boolean(status) && status.configured === true;
  } catch {
    return false;
  }
}

// The host's registry resolves the credential — and runs its own locked refresh — with no
// per-call signal, so this call races that work against the caller's deadline and absorbs whatever
// the host-owned promise does afterwards. Stopping here never claims the host's refresh stopped.
async function resolveFromRegistry(registry, signal) {
  const abort = abortRace(signal);
  let resolution;
  try {
    resolution = Promise.resolve(registry.getProviderAuth(PROVIDER_ID));
  } catch {
    abort.cleanup();
    return undefined;
  }
  // A resolution that rejects after the caller left is not this call's to report.
  resolution.catch(() => {});
  try {
    return await Promise.race([resolution, abort.promise]);
  } catch {
    return undefined;
  } finally {
    abort.cleanup();
  }
}

// The one resolution the image tool uses. Only a resolved OAuth access token is accepted: no
// other source, no other provider. The account hint is required, comes from that token's own JWT
// claim, and the credential is refused before any dispatch when it cannot name an account.
async function resolveImageAuth(ctx, signal) {
  throwIfAborted(signal);

  const registry = ctx && ctx.modelRegistry;
  if (!registry || typeof registry.getProviderAuth !== 'function') {
    throw new ImageAuthError('login_required');
  }

  const resolved = await resolveFromRegistry(registry, signal);
  throwIfAborted(signal);

  const source = resolved && typeof resolved === 'object' ? resolved.source : undefined;
  const apiKey = resolved && resolved.auth && typeof resolved.auth.apiKey === 'string' ? resolved.auth.apiKey.trim() : '';
  if (source === 'OAuth' && apiKey !== '') {
    const accountId = accountIdFromJwt(apiKey);
    if (!accountId) throw new ImageAuthError('account_missing');
    return { accessToken: apiKey, accountId };
  }

  // A login that exists but did not resolve is a re-login, not a missing login.
  if (providerConfigured(registry)) throw new ImageAuthError('relogin_required');
  throw new ImageAuthError('login_required');
}

module.exports = {
  ACCOUNT_CLAIM,
  ACCOUNT_MISSING_MESSAGE: MESSAGES.account_missing,
  AUTHORIZE_PARAMS,
  AUTHORIZE_URL,
  CALLBACK_HOST,
  CALLBACK_PATH,
  CALLBACK_PORT,
  CANCELLED_MESSAGE: MESSAGES.cancelled,
  CLIENT_ID,
  EXPIRY_SKEW_MS,
  ImageAuthError,
  LOGIN_FAILED_MESSAGE: MESSAGES.login_failed,
  LOGIN_LABEL,
  LOGIN_REQUIRED_MESSAGE: MESSAGES.login_required,
  MAX_BODY_BYTES,
  MAX_MANUAL_INPUT_BYTES,
  OAUTH_NAME,
  PROVIDER_ID,
  PROVIDER_NAME,
  REDIRECT_URI,
  RELOGIN_REQUIRED_MESSAGE: MESSAGES.relogin_required,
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
};
