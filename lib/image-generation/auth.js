'use strict';
// T5 (S2–S6 — image-generation): the ONE image credential this package uses.
//
// Pi already holds the ChatGPT subscription login: `openai-codex` is an OAuth provider in the
// host's own registry, so this package registers no provider and runs no login of its own. S6
// deleted the provider this package used to register, together with its authorize/token exchange,
// PKCE, state, loopback listener, refresh, toAuth and registration entry point; what remains is the
// resolver the tool calls on invocation, for one credential source and no other.
//
// The fail-closed rules, unchanged:
// - ONE provider id, `openai-codex`, and only an `OAuth` credential from it. A stored API key, an
//   environment key, `openai` plan-sharing or any other source is never accepted and never used as
//   a fallback: there is no second provider to fall back to.
// - The account routing hint is read from that access token's own `https://api.openai.com/auth`
//   claim. When it is absent the credential fails closed BEFORE dispatch: this client may not name
//   an account it cannot read, and it never borrows another one.
// - No account switch: nothing here retries, re-resolves after a failure, or picks a credential
//   after a request was rejected.
// - Every failure is one fixed code with one fixed sentence. No token, body, URL, provider text or
//   raw error is attached, and no refusal claims a login this tool cannot use.
// - `signal` is the caller's deadline. The host resolves its own locked refresh without a per-call
//   signal, so an abort stops THIS call waiting and never claims the host's refresh stopped.

/** The one provider this resolver reads, and nothing else. */
const PROVIDER_ID = 'openai-codex';

// The claim that carries the account routing hint, and the field inside it.
const ACCOUNT_CLAIM = 'https://api.openai.com/auth';
const ACCOUNT_ID_FIELD = 'chatgpt_account_id';

// ONE fixed sentence per failure. Nothing from the credential or the host is formatted in.
const MESSAGES = Object.freeze({
  login_required: 'Image login required. Sign in with the Codex login Pi offers (/login openai-codex).',
  relogin_required: 'The Codex login Pi holds could not be resolved. Run /login openai-codex again.',
  account_missing: 'This Codex login does not identify a ChatGPT subscription account. Run /login openai-codex again.',
  cancelled: 'The image request was cancelled.',
});

class ImageAuthError extends Error {
  constructor(code) {
    super(MESSAGES[code] ?? MESSAGES.login_required);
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

// A race participant that rejects as soon as the caller's deadline expires.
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

// The host's registry resolves the credential — and runs its own locked refresh — with no per-call
// signal, so this call races that work against the caller's deadline and absorbs whatever the
// host-owned promise does afterwards. Stopping here never claims the host's refresh stopped.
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

function providerConfigured(registry) {
  try {
    if (typeof registry.getProviderAuthStatus !== 'function') return false;
    const status = registry.getProviderAuthStatus(PROVIDER_ID);
    return Boolean(status) && status.configured === true;
  } catch {
    return false;
  }
}

// The one resolution the image tool uses. Only the Codex OAuth access token is accepted, and it
// must carry its own account hint; anything else fails closed with no dispatch and no fallback.
async function resolveImageAuth(ctx, signal) {
  throwIfAborted(signal);

  const registry = ctx && ctx.modelRegistry;
  if (!registry || typeof registry.getProviderAuth !== 'function') {
    throw new ImageAuthError('login_required');
  }

  const resolved = await resolveFromRegistry(registry, signal);
  throwIfAborted(signal);

  const source = resolved && typeof resolved === 'object' ? resolved.source : undefined;
  const apiKey =
    resolved && resolved.auth && typeof resolved.auth.apiKey === 'string' ? resolved.auth.apiKey.trim() : '';

  if (source === 'OAuth' && apiKey !== '') {
    const accountId = accountIdFromJwt(apiKey);
    if (!accountId) throw new ImageAuthError('account_missing');
    return { accessToken: apiKey, accountId };
  }

  // Pi reports a login it cannot resolve: that needs renewing, not a new login. Anything else —
  // no credential at all, or a credential this tool will never use — is the missing OAuth login.
  if (resolved === undefined && providerConfigured(registry)) throw new ImageAuthError('relogin_required');
  throw new ImageAuthError('login_required');
}

module.exports = {
  ACCOUNT_CLAIM,
  ACCOUNT_ID_FIELD,
  ACCOUNT_MISSING_MESSAGE: MESSAGES.account_missing,
  CANCELLED_MESSAGE: MESSAGES.cancelled,
  ImageAuthError,
  LOGIN_REQUIRED_MESSAGE: MESSAGES.login_required,
  PROVIDER_ID,
  RELOGIN_REQUIRED_MESSAGE: MESSAGES.relogin_required,
  accountIdFromJwt,
  resolveImageAuth,
};
