'use strict';
// T17 (S14 — image-generation): the image login is an entry in Pi's OWN `/login` menu, and the
// credential resolution the image tool uses.
//
// What this module owns, and refuses to share:
// - ONE provider id, `codex-images`, displayed as `Codex Images (ChatGPT subscription)`, with
//   native Pi OAuth auth and nothing else. It is an auth-only provider: it declares no chat model
//   and its two streaming entry points throw, so a chat request can never be served with these
//   credentials. `/login codex-images` is the only way in, and it is Pi's own menu entry — this
//   package adds no command.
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
// The one resolution the tool uses is CLOSED, in this order and no other:
// 1. `codex-images` — the login this package registers and Pi lists — when it holds an OAuth
//    access token that names its account.
// 2. `openai-codex` — the ChatGPT/Codex account login Pi already stores — and ONLY when the first
//    login is absent: a registry that reports no credential for it and no stored login at all.
//    A login that is present but unusable (another source such as an API key, a blank token, a
//    token with no account claim) is a REFUSAL, never a reason to read the second one: nothing
//    here switches accounts after a failure, retries, or re-resolves after a rejection.
// 3. No API key, no environment key, no `openai` plan-sharing token, no chat login and no third
//    provider is ever accepted at either step.
//
// Registration never fights another extension: a host that refuses the id (`registerProvider`
// throws, because someone else owns it) leaves this package's tool registered, and the resolver
// asks the REGISTRY for that id, so either registrant serves it.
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

/** The one provider id this package owns: the entry Pi lists in its own `/login` menu. */
const PROVIDER_ID = 'codex-images';
const PROVIDER_NAME = 'Codex Images (ChatGPT subscription)';
/** The ChatGPT/Codex account login Pi already stores, read only when the one above is absent. */
const FALLBACK_PROVIDER_ID = 'openai-codex';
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
// The ONE authority the fixed redirect names, taken from that origin so there is no second copy:
// the browser reaches the callback at `localhost:1455`, and a request addressed to any other host
// is not this callback.
const CALLBACK_AUTHORITY = REDIRECT_ORIGIN.slice('http://'.length);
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

// ONE fixed sentence per failure. Nothing from the request or the answer is formatted in, and the
// only provider ids a sentence carries are the two `/login` remedies, preferred one first.
const MESSAGES = Object.freeze({
  login_required: `Image login required. Run /login ${PROVIDER_ID}, or use the ChatGPT/Codex account login Pi already holds (/login ${FALLBACK_PROVIDER_ID}).`,
  relogin_required: `The image login could not be resolved. Run /login ${PROVIDER_ID} again, or renew the account login (/login ${FALLBACK_PROVIDER_ID}).`,
  account_missing: `This login does not identify a ChatGPT subscription account. Run /login ${PROVIDER_ID}, or renew the account login (/login ${FALLBACK_PROVIDER_ID}).`,
  // A renewal that comes back for another account is not a renewal. The state is this login's own
  // refresh, so the only remedy it names is this login's own entry — renewing it is the whole fix,
  // and no second account is ever offered as an alternative.
  account_mismatch: `The renewed login belongs to a different ChatGPT account. Run /login ${PROVIDER_ID} again.`,
  login_failed: `Image login failed. Run /login ${PROVIDER_ID}, or use the ChatGPT/Codex account login Pi already holds (/login ${FALLBACK_PROVIDER_ID}).`,
  cancelled: 'The image request was cancelled.',
  // No provider id here, and no hyphen that could read as one: this sentence gives no remedy, so
  // it names nothing the registry could be asked for.
  unsupported: 'This image login serves no chat models.',
});

class ImageAuthError extends Error {
  declare code: string;
  declare login?: string;

  constructor(code, login?) {
    super(MESSAGES[code] ?? MESSAGES.login_failed);
    this.name = 'ImageAuthError';
    this.code = code;
    // The state's routing kind, when the refusal knows it: an opaque enum, never a credential.
    if (LOGIN_KIND_VALUES.has(login)) this.login = login;
    // A refusal is a sentence, never a stack trace: nothing this module returns may carry the
    // module's own frames, a path or a host's internals to a log or a result.
    delete this.stack;
  }
}

// A cancellation carries the name the host treats as an abort, not as a provider failure.
function cancelledError() {
  const error = new ImageAuthError('cancelled');
  error.name = 'AbortError';
  return error;
}

// THE ONE GATE a failure from this module may cross. Nothing below hands a native error back: a
// RangeError from a socket, a TypeError from a property of nothing, an OS errno — each becomes one
// of the fixed sentences above, with no stack, no `errno`, no `address` and no host text. The
// caller's own signal still decides a cancel, because that is not a provider failure.
function toRefusal(error, signal, code = 'login_failed') {
  if (signal && signal.aborted === true) return cancelledError();
  if (error instanceof ImageAuthError) return error;
  return new ImageAuthError(code);
}

// A best-effort step that must never throw into its caller (release, cleanup).
function quietly(step) {
  try {
    step();
  } catch {
    /* a refusal already answered is not worth replacing */
  }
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

// The numeric expiry of a token answer, read at a boundary: a value whose conversion throws must
// become this module's own refusal, never a native TypeError that carries a stack to the caller.
function readExpiresIn(value) {
  let expiresIn;
  try {
    expiresIn = Number(value);
  } catch {
    throw new ImageAuthError('login_failed');
  }
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) throw new ImageAuthError('login_failed');
  return expiresIn;
}

// A stored credential's refresh token, read at a boundary: a getter that throws is "no refresh
// token", which is a renewal — never a native error.
function readRefreshToken(credential) {
  try {
    const refresh = credential !== null && typeof credential === 'object' ? credential.refresh : undefined;
    return typeof refresh === 'string' ? refresh.trim() : '';
  } catch {
    return '';
  }
}

// The token answer as a stored credential. `access_token`, a refresh token and a positive
// `expires_in` are required. The account hint comes from the ACCESS token only — never the id
// token, never another source — and a credential that names no account fails closed instead of
// producing one that cannot be routed. On refresh, the hint the same credential already carried is
// retained, because a rotation never changes accounts.
function credentialFromTokenAnswer(payload, previous?) {
  const access = typeof payload.access_token === 'string' ? payload.access_token.trim() : '';
  const rotatedRefresh = typeof payload.refresh_token === 'string' ? payload.refresh_token.trim() : '';
  const refresh = rotatedRefresh !== '' ? rotatedRefresh : readRefreshToken(previous);
  const expiresIn = readExpiresIn(payload.expires_in);
  if (access === '' || refresh === '') throw new ImageAuthError('login_failed');

  // A renewal must belong to the SAME account: when this credential is already bound to one, a
  // rotated token that claims another is a different login wearing this one's refresh token, and it
  // is refused before it can be stored. The claim is still taken from the access token alone; the
  // bound account is only what the rotation is compared against.
  const bound = knownAccountId(previous);
  const claimed = accountIdFromJwt(access);
  if (bound !== undefined && claimed !== undefined && claimed !== bound) {
    throw new ImageAuthError('account_mismatch');
  }
  const accountId = claimed || bound;
  if (!accountId) throw new ImageAuthError('account_missing');

  return {
    type: 'oauth',
    access,
    refresh,
    expires: Date.now() + Math.max(0, expiresIn * 1000 - EXPIRY_SKEW_MS),
    accountId,
  };
}

// The account hint a stored credential already carries, when it is valid, and nothing else. A
// getter that throws carries nothing.
function knownAccountId(credential) {
  try {
    const accountId = credential !== null && typeof credential === 'object' ? credential.accountId : undefined;
    if (typeof accountId !== 'string') return undefined;
    const trimmed = accountId.trim();
    return trimmed === '' ? undefined : trimmed;
  } catch {
    return undefined;
  }
}

// The loopback listener for the fixed redirect. It validates the login state BEFORE it marks the
// attempt consumed or answers 200, so a stale or foreign call is refused with a 4xx and the
// correct one can still arrive; only a callback that proves the state and is then denied by the
// provider terminates the attempt. It answers only the exact callback path, never echoes the
// query back, and closes any connection still open when the login ends. A port that cannot be
// bound rejects: the caller falls back to manual entry rather than failing the login.
// The listener's own inputs: the fixed redirect's port and host, and the login state the callback
// has to prove. Each is validated below, so an absent or unusable one falls back or refuses here.
interface LoopbackListenerOptions {
  port?: any;
  host?: any;
  state?: any;
}

function createLoopbackListener(options: LoopbackListenerOptions = {}) {
  const requestedPort = options !== null && typeof options === 'object' ? options.port : undefined;
  let port = CALLBACK_PORT;
  if (requestedPort !== undefined) {
    // The port is a boundary this module owns: an integer outside the OS range, or a non-integer,
    // is refused HERE with this module's own sentence instead of being handed to the OS to raise a
    // native RangeError. `startListener` turns that refusal into the manual-entry fallback.
    if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
      throw new ImageAuthError('login_failed');
    }
    port = requestedPort;
  }
  const host = typeof options.host === 'string' && options.host !== '' ? options.host : CALLBACK_HOST;
  const expectedState = options.state;
  // The login state is this listener's own precondition, and it is refused the way every other
  // failure in this module is: one of this module's fixed, stackless sentences — never a TypeError,
  // and never a message that repeats the argument it refused.
  if (typeof expectedState !== 'string' || expectedState === '') {
    throw new ImageAuthError('login_failed');
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let settle: (outcome: any) => void = () => {};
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
      // The fixed redirect's own authority, and nothing else. A request addressed to another host
      // is not this callback, and it is refused BEFORE the state is looked at — so a foreign call
      // can never consume the attempt the genuine callback needs.
      if (request.headers.host !== CALLBACK_AUTHORITY) {
        answer(404, 'Not found.');
        return;
      }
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

    server.once('error', () => {
      // The OS refusal — a port already bound, a forbidden one — is DROPPED here: the attempt ends
      // with this module's own sentence, with no stack, no errno and no host text attached.
      settle({ error: new ImageAuthError('login_failed') });
      reject(new ImageAuthError('login_failed'));
    });
    // The bind itself is a boundary: a port the OS will not even consider (out of its range, a type
    // it refuses) throws before any event, and that native throw must not cross this line either.
    try {
      server.listen(port, host, () => {
        let boundPort = port;
        quietly(() => {
          const address = server.address();
          if (address && typeof address === 'object' && Number.isInteger(address.port)) boundPort = address.port;
        });
        resolve({
          host,
          port: boundPort,
          result,
          // Cleanup is best-effort and never a failure of its own: a server the OS already dropped,
          // or a socket list the host refuses to release, must not hand a native error to anyone.
          close() {
            quietly(() => server.close());
            // Keep-alive sockets would otherwise hold the login's port until the host exits.
            quietly(() => {
              if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
            });
          },
        });
      });
    } catch {
      settle({ error: new ImageAuthError('login_failed') });
      reject(new ImageAuthError('login_failed'));
    }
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
  let signal;
  try {
    signal = interaction !== null && typeof interaction === 'object' ? interaction.signal : undefined;
  } catch {
    signal = undefined;
  }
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
    throw toRefusal(error, signal);
  } finally {
    abort.cleanup();
    promptAbort.abort();
    // A listener whose close refuses — an OS handle already gone, an injected double — must never
    // replace the credential this login already obtained.
    if (listener) quietly(() => listener.close());
  }
}

// The host's locked refresh: `signal` is the host's, and the request carries it.
async function refreshImageAuth(credential, signal) {
  throwIfAborted(signal);
  const refresh = readRefreshToken(credential);
  if (refresh === '') throw new ImageAuthError('relogin_required');

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: CLIENT_ID,
    refresh_token: refresh,
  });
  try {
    return credentialFromTokenAnswer(await postToken(body, signal), credential);
  } catch (error) {
    throw toRefusal(error, signal);
  }
}

// Request auth for a stored credential: the access token and nothing else. A projection boundary —
// an absent, blank or unreadable stored credential is a renewal, never a native TypeError from
// reading a property of nothing.
async function toAuth(credential) {
  let access;
  try {
    access = credential !== null && typeof credential === 'object' ? credential.access : undefined;
  } catch {
    access = undefined;
  }
  if (typeof access !== 'string' || access.trim() === '') throw new ImageAuthError('relogin_required');
  return { apiKey: access };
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

// The `/login` entry, registered from the extension factory inside the shell API gate. It NEVER
// throws: a host that cannot register a provider, or that already holds this id because another
// extension registered it, answers `false` and keeps this package's tool registered. The tool then
// uses whichever credential the registry holds under that id, or the account login Pi stores.
function registerImageAuth(pi) {
  if (!pi || typeof pi.registerProvider !== 'function') return false;
  try {
    pi.registerProvider(createImageAuthProvider());
    return true;
  } catch {
    return false;
  }
}

// A lookup that did NOT answer. It is not absence: absence is a lookup that answered "nothing".
// The two must never be the same value, because only absence may move on to the stored account
// login — a failure that fell through would read a second credential after a broken read.
const LOOKUP_FAILED = Symbol('image-auth-lookup-failed');

// What Pi reports about one login, as three states and no fourth. `unreadable` covers a host with
// no status reader, a reader that throws, and an answer that is not a boolean: none of them is
// proof that nothing is stored, so none of them is absence.
const ABSENT = 'absent';
const CONFIGURED = 'configured';
const UNREADABLE = 'unreadable';

// WHICH login an outcome belongs to, as an opaque enum and nothing else. A refusal has to name the
// remedy the state it reports can actually reach — the image login when that login is present but
// unusable, the stored account login when the image login is genuinely absent and THAT one fails,
// and both only when neither is stored — so the kind travels beside the code. No token, no account
// id and no registry field ever travels with it: the values are these three words.
const LOGIN_KINDS = Object.freeze({ PREFERRED: 'preferred', FALLBACK: 'fallback', BOTH: 'both' });
const LOGIN_KIND_VALUES = new Set(Object.values(LOGIN_KINDS));

function readLoginState(registry, providerId) {
  try {
    if (typeof registry.getProviderAuthStatus !== 'function') return UNREADABLE;
    const status = registry.getProviderAuthStatus(providerId);
    if (status === null || typeof status !== 'object') return UNREADABLE;
    if (status.configured === true) return CONFIGURED;
    if (status.configured === false) return ABSENT;
    return UNREADABLE;
  } catch {
    return UNREADABLE;
  }
}

// The host's registry resolves the credential — and runs its own locked refresh — with no per-call
// signal, so this call races that work against the caller's deadline and absorbs whatever the
// host-owned promise does afterwards. Stopping here never claims the host's refresh stopped.
// A throw and a rejection BOTH answer LOOKUP_FAILED; only the lookup itself can answer "nothing".
async function resolveFromRegistry(registry, providerId, signal) {
  const abort = abortRace(signal);
  let resolution;
  try {
    resolution = Promise.resolve(registry.getProviderAuth(providerId));
  } catch {
    abort.cleanup();
    return LOOKUP_FAILED;
  }
  // A resolution that rejects after the caller left is not this call's to report.
  resolution.catch(() => {});
  try {
    return await Promise.race([resolution, abort.promise]);
  } catch {
    return LOOKUP_FAILED;
  } finally {
    abort.cleanup();
  }
}

// What ONE provider's answer is worth, and nothing more:
// - the credential this tool uses (`{accessToken, accountId}`), when the provider holds an OAuth
//   access token that names its own account;
// - `null`, when the provider is ABSENT: a lookup that succeeded with no credential AND a status
//   read that succeeded with `configured: false`;
// - a thrown refusal otherwise. A failed lookup, an unreadable status, a credential of another
//   source, a blank token and a token with no account claim are all refusals, and none of them may
//   be answered by reading another provider (no account switch, ever).
async function readLogin(registry, providerId, login, signal) {
  throwIfAborted(signal);
  const resolved = await resolveFromRegistry(registry, providerId, signal);
  throwIfAborted(signal);
  // A broken read is a renewal, not an absence, whatever the status would have said. It is a
  // renewal of THIS login: the fallback is only ever read after a successful empty answer.
  if (resolved === LOOKUP_FAILED) throw new ImageAuthError('relogin_required', login);

  // The host's answer is untrusted input: reading it is a boundary, and a getter that throws is a
  // failed lookup — one sanitized renewal, never a native error and never a second provider read.
  const fields = readAnswerFields(resolved);
  if (fields === null) throw new ImageAuthError('relogin_required', login);
  const { source, apiKey } = fields;

  if (source === 'OAuth' && apiKey !== '') {
    const accountId = accountIdFromJwt(apiKey);
    if (!accountId) throw new ImageAuthError('account_missing', login);
    return { accessToken: apiKey, accountId, login };
  }
  if (resolved !== undefined) throw new ImageAuthError('login_required', login);

  // Only a successful status read that reports NO login is absence. Everything else is a refusal:
  // this client may not assume nothing is stored, and it never reads another login to find out.
  const state = readLoginState(registry, providerId);
  throwIfAborted(signal);
  if (state !== ABSENT) throw new ImageAuthError('relogin_required', login);
  return null;
}

// The two fields this module reads off a registry answer, at a boundary. `null` means the answer
// could not be read at all — which is a failure, not an answer this client may interpret.
function readAnswerFields(resolved) {
  try {
    if (resolved === null || typeof resolved !== 'object') return { source: undefined, apiKey: '' };
    const source = resolved.source;
    const auth = resolved.auth;
    const apiKey = auth !== null && typeof auth === 'object' && typeof auth.apiKey === 'string' ? auth.apiKey.trim() : '';
    return { source, apiKey };
  } catch {
    return null;
  }
}

// The one resolution the image tool uses: the `codex-images` login first, the ChatGPT/Codex account
// login Pi already stores only when the first is absent, and nothing else at either step. The whole
// body sits behind the one gate, so nothing — a throwing registry getter included — escapes native.
async function resolveImageAuth(ctx, signal) {
  throwIfAborted(signal);
  try {
    return await resolveImageAuthUnchecked(ctx, signal);
  } catch (error) {
    throw toRefusal(error, signal, 'relogin_required');
  }
}

async function resolveImageAuthUnchecked(ctx, signal) {
  throwIfAborted(signal);

  const registry = ctx && ctx.modelRegistry;
  if (!registry || typeof registry.getProviderAuth !== 'function') {
    // No registry at all is not a state this module can attribute: neither login was read.
    throw new ImageAuthError('login_required', LOGIN_KINDS.BOTH);
  }

  const preferred = await readLogin(registry, PROVIDER_ID, LOGIN_KINDS.PREFERRED, signal);
  if (preferred) return preferred;

  // The preferred login was ABSENT — read successfully, nothing stored. The caller's deadline is
  // checked once more before the second read, so a cancel that landed after the status answer
  // settles as cancelled instead of starting the fallback.
  throwIfAborted(signal);
  const fallback = await readLogin(registry, FALLBACK_PROVIDER_ID, LOGIN_KINDS.FALLBACK, signal);
  if (fallback) return fallback;

  // Both reads were successful and both report no login: the only state in which either remedy is
  // as good as the other, so the refusal says both.
  throw new ImageAuthError('login_required', LOGIN_KINDS.BOTH);
}

module.exports = {
  ACCOUNT_CLAIM,
  ACCOUNT_ID_FIELD,
  ACCOUNT_MISMATCH_MESSAGE: MESSAGES.account_mismatch,
  ACCOUNT_MISSING_MESSAGE: MESSAGES.account_missing,
  AUTHORIZE_PARAMS,
  AUTHORIZE_URL,
  CALLBACK_AUTHORITY,
  CALLBACK_HOST,
  CALLBACK_PATH,
  CALLBACK_PORT,  CANCELLED_MESSAGE: MESSAGES.cancelled,
  CLIENT_ID,
  EXPIRY_SKEW_MS,
  FALLBACK_PROVIDER_ID,
  ImageAuthError,
  LOGIN_FAILED_MESSAGE: MESSAGES.login_failed,
  LOGIN_LABEL,
  LOGIN_KINDS,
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
