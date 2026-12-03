'use strict';
// image-generation T3 (S1, S3, S4): the ONE model-facing image tool.
//
// What it is: `image_generate`, a single tool whose schema and description are
// fixed when it registers. It always says which model it has — `chatgpt-subscription`,
// the ChatGPT subscription login Pi already holds — and it never asks, lists or probes for more:
// no model listing tool, no status command, no per-turn refresh, no background
// probe, no local model, no CLI and no proxy. A later local slice has to prove
// embedded inference; it cannot arrive through `baseUrl` or another server.
//
// Where the work lives: the credential resolver is `./auth.js` — the `codex-images` login Pi
// lists in its own `/login` menu, or the ChatGPT/Codex account login Pi already stores when that
// one is absent — resolved when the tool runs — and the bounded transport is `./subscription.js`.
// This module owns the boundary a caller sees — request
// validation, ONE full deadline including the login, the destination, the reserved storage,
// the bounded PNG header check, the saved original and the inline image. Both adapters are
// required LAZILY, on invocation, so a build without them still loads every other surface of
// the package, and so a test injects its own seams without touching a credential file or the
// network.
//
// Where the original goes (T7): by DEFAULT Pi's own generated-images directory under the agent
// dir, scoped by session — `<agent dir>/generated-images/<session id>/`, where the agent dir is
// `PI_CODING_AGENT_DIR` when the environment sets it and `~/.pi/agent` otherwise — so the file
// survives and is findable. One optional `saveDir` per call puts it where the person wants it,
// for example inside the project, and wins over the default. A generated name is never reused
// and an existing file is never overwritten.
//
// What it refuses to do: spend quota on a request it can reject first (validation,
// a missing login, a directory that cannot be created, a full disk), retry anything,
// overwrite a saved image, claim a MIME the bytes do not carry, or remove a directory
// — neither the session folder nor one the caller named — or a file it did not create.
// Every sentence it answers with is its OWN: an adapter's message, a backend body, a
// URL and a token never reach a result. Adapter failures are mapped through a closed
// list of codes; anything else is one fixed sentence.
//
// The tool takes no part in the worktree, ODD, GitHub, card or switch surfaces: the
// extension registers it inside its shell API gate (no registration without a
// compatible published object) but outside every module switch, and it registers on every
// host — the login it prefers is a provider the extension itself registers, and the
// ChatGPT/Codex account login Pi already stores serves a host that would not take it.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const TOOL_NAME = "image_generate";
const TOOL_LABEL = "Image Generate";
const MODEL_ID = "chatgpt-subscription";
const MAX_PROMPT_CHARACTERS = 32000;
const DEFAULT_DEADLINE_MS = 180000;
// What the TOOL will hold: one accepted image may be at most 8 MiB, inline in the
// result and on disk, and that is what it reserves before dispatch. T2's transport
// default is 32 MiB, so the tool FORWARDS its own lower bound (`limits`) and the
// transport stops there: nothing downloads bytes this tool would then refuse.
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_RESPONSE_BYTES = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4 * 1024 * 1024;
const RESERVE_BYTES = MAX_IMAGE_BYTES;
const TRANSPORT_LIMITS = Object.freeze({ maxImageBytes: MAX_IMAGE_BYTES, maxResponseBytes: MAX_RESPONSE_BYTES });
const MAX_IMAGE_SIDE = 16384;
// Pi's own generated-images directory, under the agent dir, one folder per session.
const GENERATED_DIR_NAME = "generated-images";
// The one folder used when Pi reports no usable session id: a single scope, never a
// directory named by a value this tool could not trust.
const SHARED_SCOPE = "no-session";
// The two remedies every login sentence ends with: the login Pi lists for images first, the
// ChatGPT/Codex account login Pi already holds second. Nothing else is ever named as billing.
const LOGIN_HINT = "Run /login codex-images and retry, or use the ChatGPT/Codex account login Pi already holds (/login openai-codex); no other billing is used.";
const RELOGIN_HINT = "Run /login codex-images again and retry, or renew the account login (/login openai-codex); no other billing is used.";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// The resolver's codes. Only these are understood; every other auth failure is one
// fixed sentence, so no adapter text is ever printed.
const LOGIN_CODES = new Set(["login_required"]);
const RELOGIN_CODES = new Set(["relogin_required", "login_failed"]);
const ACCOUNT_CODES = new Set(["account_missing"]);
// T2's codes: which answers are a REJECTION (the credential or the backend refused
// the request) and which are simply no confirmable image. A code not named here is
// indeterminate, so a new one never quietly becomes a rejection.
const AUTH_REJECTED_CODES = new Set(["auth_rejected", "rejected", "unauthorized"]);
const BACKEND_REFUSED_CODES = new Set(["backend_rejected", "generation_failed"]);

const DESCRIPTION = [
  "Generate one raster image from a prompt with the ChatGPT subscription you already have, save the original under Pi's generated-images directory and return the image inline with its path.",
  `Its one model is \`${MODEL_ID}\` — the ChatGPT subscription — through the \`codex-images\` login Pi lists in its own /login menu (\`/login codex-images\`) or, when that login is not there, the ChatGPT/Codex account login Pi already stores (\`/login openai-codex\`); fixed here at registration and never refreshed per turn, with no fallback to the chat login, to API billing or to a local model, and nothing is retried.`,
  `The prompt is sent verbatim and may hold up to ${MAX_PROMPT_CHARACTERS} characters. The saved path is absolute: Pi's generated-images directory for this session by default, or the directory \`saveDir\` names for this call.`,
].join(" ");

const PROMPT_DESCRIPTION = `The image request, verbatim: exactly what the user asked for, up to ${MAX_PROMPT_CHARACTERS} characters. A blank prompt is refused.`;
const MODEL_DESCRIPTION = `Omit it. \`${MODEL_ID}\` is the only model this tool has; there is no other value and nothing is listed per turn.`;
const SAVE_DIR_DESCRIPTION = "Optional directory to save the original in instead of Pi's generated-images directory: an absolute path, or one resolved against the call's cwd. It wins over the default and is never ignored; a directory that cannot be created is refused before the request is sent.";

const PARAMETERS = {
  type: "object",
  properties: {
    prompt: { type: "string", maxLength: MAX_PROMPT_CHARACTERS, description: PROMPT_DESCRIPTION },
    model: { type: "string", enum: [MODEL_ID], optional: true, description: MODEL_DESCRIPTION },
    saveDir: { type: "string", optional: true, description: SAVE_DIR_DESCRIPTION },
  },
  required: ["prompt"],
  additionalProperties: false,
};

// The five sentences a request is refused with before anything happens. They are
// fixed, and none of them echoes the value it refused.
const PROMPT_REQUIRED = "image_generate needs a prompt: pass the user's request in `prompt`.";
const MODEL_NOT_A_STRING = "image_generate takes `model` as a string: omit it, or name chatgpt-subscription.";
const MODEL_UNKNOWN = `image_generate has one model, ${MODEL_ID}; omit it, or name that one.`;
const SAVE_DIR_INVALID = "image_generate takes `saveDir` as a non-empty string: omit it to save under Pi's generated-images directory, or name the directory to save in.";
const UNSUPPORTED_PARAMETERS = "image_generate takes only `prompt`, `model` and `saveDir`; it has no size, quality, count or aspect-ratio control.";
const ACCEPTED_PARAMETERS = new Set(["prompt", "model", "saveDir"]);

// A refusal with a reason the caller can act on. The kind is what separates the
// three failures the design requires: a missing or rejected login, a backend that
// refused, and a generation nobody can confirm.
class ImageFailure extends Error {
  constructor(kind, detail) {
    super(typeof detail === "string" ? detail : "");
    this.name = "ImageFailure";
    this.kind = kind;
  }
}

// The real file system, as one small seam: a test replaces one of these methods
// (an ENOSPC reservation, a directory it cannot create) without touching the others.
const IO = {
  // The destination may already hold earlier originals of this session, so the tree is
  // created and never replaced, and a per-call directory is the caller's own.
  ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  },
  reserve(file, bytes) {
    fs.writeFileSync(file, Buffer.alloc(bytes), { mode: 0o600, flag: "wx" });
  },
  write(file, bytes) {
    fs.writeFileSync(file, bytes, { mode: 0o600 });
  },
  size(file) {
    return fs.statSync(file).size;
  },
  removeFile(file) {
    fs.rmSync(file, { force: true });
  },
};

// The name is generated here and is the whole basename: no counter, no reused
// directory, nothing that could overwrite an original already saved.
function imageFileName() {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "");
  return `image-${stamp}-${crypto.randomBytes(4).toString("hex")}.png`;
}

// Pi's own agent directory — the parent of its settings document and of its generated
// images: `PI_CODING_AGENT_DIR` when the environment sets it, else `~/.pi/agent`. The home
// is the one the environment names, else the OS home, so one injected environment (a test's,
// or a caller's) can point the whole destination at its own tree.
function agentDirectory(env) {
  const usable = env !== null && typeof env === "object";
  const named = usable && typeof env.PI_CODING_AGENT_DIR === "string" ? env.PI_CODING_AGENT_DIR.trim() : "";
  if (named.length > 0) return named;
  const home = usable && typeof env.HOME === "string" && env.HOME.trim().length > 0 ? env.HOME.trim() : os.homedir();
  return path.join(home, ".pi", "agent");
}

// The session id becomes ONE directory segment, so a scope can never hold a separator or
// climb out of the generated-images directory. An id that leaves nothing usable is no
// scope at all.
function sessionScope(ctx) {
  let id = "";
  try {
    id = ctx !== null && typeof ctx === "object" && ctx.sessionManager && typeof ctx.sessionManager.getSessionId === "function"
      ? ctx.sessionManager.getSessionId()
      : "";
  } catch {
    id = "";
  }
  if (typeof id !== "string") return "";
  const cleaned = id.trim().replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned : "";
}

// Where this call saves, fixed before anything is written and never widened after: the
// directory the call named wins (absolute, or resolved against the call's cwd); else
// `<agent dir>/generated-images/<session id>`, and the one shared folder when Pi reports no
// usable session id. `kind` is what the answer's last line is chosen by, so the sentence
// always describes the directory the file really landed in.
function destinationFor({ ctx, env, saveDir }) {
  if (saveDir.length > 0) {
    const cwd = ctx !== null && typeof ctx === "object" && typeof ctx.cwd === "string" && ctx.cwd.length > 0 ? ctx.cwd : process.cwd();
    return { dir: path.resolve(cwd, saveDir), kind: "call" };
  }
  const scope = sessionScope(ctx);
  const root = path.join(agentDirectory(env), GENERATED_DIR_NAME);
  if (scope.length === 0) return { dir: path.join(root, SHARED_SCOPE), kind: "shared" };
  return { dir: path.join(root, scope), kind: "session" };
}

// The last line of a successful answer, one fixed sentence per destination, so it always
// says where the original really is — and, for the shared fallback, that it is one.
const SAVED_BASE = "The original is saved at that path and is never overwritten.";
const SAVED_DESTINATION = {
  session: "It lives in Pi's generated-images directory, in this session's own folder; pass `saveDir` to save it somewhere else.",
  shared: "Pi reported no session id, so it lives in Pi's generated-images directory under one shared folder; pass `saveDir` to save it somewhere else.",
  call: "It lives in the directory this call named in `saveDir`.",
};

function successText(file, bytes, kind) {
  const destination = Object.prototype.hasOwnProperty.call(SAVED_DESTINATION, kind) ? SAVED_DESTINATION[kind] : SAVED_DESTINATION.session;
  return [
    `image_generate · ${MODEL_ID} · image/png · ${bytes} bytes`,
    `saved: ${file}`,
    `${SAVED_BASE} ${destination}`,
  ].join("\n");
}

function failure(message) {
  return { content: [{ type: "text", text: message }], details: {}, isError: true };
}

// Only codes are read off an adapter error — never its message, name or body.
function failureCode(error) {
  if (error === null || typeof error !== "object") return "";
  if (typeof error.code === "string") return error.code;
  if (typeof error.kind === "string") return error.kind;
  return "";
}

function failureStatus(error) {
  return error !== null && typeof error === "object" ? error.status : undefined;
}

// The only arbitrary text this module ever prints is a file-system ERRNO code, and
// only when it looks exactly like one.
function storageCode(error) {
  const code = error !== null && typeof error === "object" ? error.code : undefined;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{2,24}$/.test(code) ? code : "no space available";
}

// The storage refusal. The error object is a SIGNAL only: its code is the one
// sanitized fragment that reaches the caller, and its message never does. `phase`
// says whether the request had already been sent, so the sentence never claims
// "nothing was sent" after the backend was called.
function storageFailure(error, phase) {
  return new ImageFailure(phase === "after-send" ? "storage-after-send" : "storage", storageCode(error));
}

// Every `io` call site goes through this: a thrown error becomes the fixed storage
// refusal instead of escaping `execute` as a raw TypeError or an OS message.
function storageStep(phase, step) {
  try {
    return step();
  } catch (error) {
    throw storageFailure(error, phase);
  }
}

// The denial clause a sentence uses when nothing survived. It is stripped only when a
// file really did survive, so no answer ever denies a file it kept.
const SAVED_DENIAL = / nothing (?:is|was) saved(?: and nothing is retried)?\./i;

// `detail` is guarded for EVERY kind: it may be missing or not a string, and the
// answer is still one of this module's own sentences. `kept` names the file that
// survived when the write landed and the cleanup could not remove it.
function messageFor(kind, detail, keptFile) {
  const kept = typeof keptFile === "string" ? keptFile : "";
  const sentence = baseSentence(kind, detail, kept.length > 0);
  if (kept.length === 0) return sentence;
  return `${sentence.replace(SAVED_DENIAL, ".")} The file was kept at ${kept}: check it before using it. Nothing is retried.`;
}

function baseSentence(kind, detail, kept) {
  const reason = typeof detail === "string" && detail.length > 0 ? detail : "";
  const code = reason.length > 0 ? reason : "no disk";
  switch (kind) {
    case "timeout":
      return Number.isFinite(detail)
        ? `image_generate timed out after ${detail} ms, the login included; nothing was saved and nothing is retried.`
        : "image_generate timed out before the image finished; nothing was saved and nothing is retried.";
    case "storage":
      return `image generation could not reserve space for the image (${reason.length > 0 ? reason : "no space available"}). Nothing was sent, so no quota was used.`;
    // A write that never landed and a write that landed but could not be verified are
    // different facts: the first may deny a file, the second must never do so.
    case "storage-after-send":
      return kept
        ? `image generation could not verify the image it saved (${code}).`
        : `image generation could not keep the image it received (${code}). Nothing is saved and nothing is retried.`;
    case "no-login":
      return `image generation needs the ChatGPT subscription login. ${LOGIN_HINT}`;
    case "relogin":
      return `image generation needs its image login renewed. ${RELOGIN_HINT}`;
    // The token exists but does not identify a subscription account, which the resolver
    // reports and the transport cannot send: renewing the login is the fix. This is neither
    // a missing login (nothing was signed out) nor a reason to borrow another account.
    case "no-account":
      return `image generation cannot use the stored token: it carries no subscription account. ${RELOGIN_HINT} Nothing was sent.`;
    case "auth-failed":
      return `image generation could not resolve the ChatGPT subscription login. ${LOGIN_HINT}`;
    case "rejected":
      return `image generation was rejected. ${RELOGIN_HINT}`;
    case "refused":
      return "image generation was refused by the backend. Nothing was saved and nothing is retried.";
    case "unavailable":
      return "image generation is unavailable in this build: the image login adapter is missing. Nothing was sent.";
    case "aborted":
      return "image_generate was cancelled before it finished; nothing was saved and nothing is retried.";
    default:
      return reason.length > 0
        ? `image generation could not confirm an image: ${reason}. Nothing was saved and nothing is retried.`
        : "image generation could not confirm an image. Nothing was saved and nothing is retried.";
  }
}

// What SURVIVED decides the wording. The io seam may be the very thing that failed, so
// this reads the real filesystem — and only when the tool's own write returned, which
// is what separates an accepted image from an untouched reservation placeholder.
function survivingImage(file) {
  if (typeof file !== "string" || file.length === 0) return "";
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_IMAGE_BYTES) return "";
    return file;
  } catch {
    return "";
  }
}

// One request, read at execution: the schema is the contract, and this is the
// validation that runs BEFORE a directory is opened or a request is sent. `model`
// is optional/absent or the one string; an explicit null or any other type is a
// refusal, and the refused value is never echoed. `saveDir` is optional/absent or a
// non-empty string, and an empty one is refused rather than treated as "the default".
// A key outside those three is refused too — this tool has no size, quality, count or
// aspect-ratio control, and silently dropping one would save an image nobody asked for.
function readRequest(params) {
  const input = params !== null && typeof params === "object" ? params : {};
  if (typeof input.prompt !== "string" || input.prompt.trim().length === 0) {
    return { ok: false, message: PROMPT_REQUIRED };
  }
  const characters = [...input.prompt].length;
  if (characters > MAX_PROMPT_CHARACTERS) {
    return { ok: false, message: `image_generate takes at most ${MAX_PROMPT_CHARACTERS} characters in \`prompt\`; this one has ${characters}.` };
  }
  if (input.model !== undefined) {
    if (typeof input.model !== "string") return { ok: false, message: MODEL_NOT_A_STRING };
    if (input.model !== MODEL_ID) return { ok: false, message: MODEL_UNKNOWN };
  }
  let saveDir = "";
  if (input.saveDir !== undefined) {
    if (typeof input.saveDir !== "string" || input.saveDir.trim().length === 0) return { ok: false, message: SAVE_DIR_INVALID };
    saveDir = input.saveDir;
  }
  const extra = Object.keys(input).filter((key) => !ACCEPTED_PARAMETERS.has(key));
  if (extra.length > 0) return { ok: false, message: UNSUPPORTED_PARAMETERS };
  return { ok: true, prompt: input.prompt, model: MODEL_ID, saveDir };
}

function loadAdapter(name, exported) {
  let adapter = null;
  try {
    adapter = require(`./${name}`);
  } catch {
    adapter = null;
  }
  if (adapter === null || typeof adapter !== "object" || typeof adapter[exported] !== "function") {
    throw new ImageFailure("unavailable", "");
  }
  return adapter;
}

// The credential is resolved on INVOCATION and only then, through Pi's own provider
// registry (`./auth.js`): the `codex-images` login this package registers, or the ChatGPT/Codex
// account login Pi already stores when that one is absent. No chat login, no API key, no
// plan-sharing token and no third provider is ever used: a missing login is a refusal, not a
// reason to change billing.
function defaultResolveAuth(ctx, signal) {
  return loadAdapter("auth.js", "resolveImageAuth").resolveImageAuth(ctx, signal);
}

// One fixed endpoint and one bounded transport (T2's adapter), with this tool's own
// bound forwarded so the transport refuses first. `fetchImpl` is forwarded only when
// a caller injected one, so this module never reaches the network itself.
function defaultRequestImage(settings, request) {
  const adapter = loadAdapter("subscription.js", "requestSubscriptionImage");
  const payload = { ...request };
  if (typeof settings.fetchImpl === "function") payload.fetchImpl = settings.fetchImpl;
  return adapter.requestSubscriptionImage(payload);
}

async function resolveCredentials(settings, ctx, signal) {
  const resolve = typeof settings.resolveAuth === "function" ? settings.resolveAuth : defaultResolveAuth;
  let value = null;
  try {
    value = await resolve(ctx, signal);
  } catch (error) {
    if (error instanceof ImageFailure) throw error;
    const code = failureCode(error);
    if (code === "cancelled" || (error !== null && typeof error === "object" && error.name === "AbortError")) {
      throw new ImageFailure("aborted", "");
    }
    if (LOGIN_CODES.has(code)) throw new ImageFailure("no-login", "");
    if (ACCOUNT_CODES.has(code)) throw new ImageFailure("no-account", "");
    if (RELOGIN_CODES.has(code)) throw new ImageFailure("relogin", "");
    // Unknown adapter failure: one fixed sentence, never the adapter's own text.
    throw new ImageFailure("auth-failed", "");
  }
  const accessToken = value !== null && typeof value === "object" && typeof value.accessToken === "string" ? value.accessToken : "";
  if (accessToken.length === 0) throw new ImageFailure("no-login", "");
  const accountId = typeof value.accountId === "string" ? value.accountId.trim() : "";
  if (accountId.length === 0) {
    // T1 owns the primary rejection of a token that identifies no subscription
    // account; this is the fail-closed boundary for that same contract, kept because
    // T2 refuses a blank account id and because a caller may inject `resolveAuth`.
    // It refuses BEFORE the directory and before any quota, and never borrows an
    // account.
    throw new ImageFailure("no-account", "");
  }
  return { accessToken, accountId };
}

// What the bytes prove about themselves, and nothing more: the PNG signature, an
// IHDR as the first chunk, and dimensions a reader can accept. This is a bounded
// header check, never a decode, and the sentences below are this module's own.
function pngIssue(bytes) {
  if (bytes.length < 33) return "the body is shorter than a PNG header";
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return "the PNG signature is missing";
  if (bytes.readUInt32BE(8) !== 13) return "the first chunk is not the 13-byte IHDR header";
  if (bytes.toString("latin1", 12, 16) !== "IHDR") return "the first chunk is not IHDR";
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width === 0 || height === 0) return "the header declares no pixels";
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) {
    return `the header declares ${width}x${height}, over the ${MAX_IMAGE_SIDE}-pixel side limit`;
  }
  return null;
}

function readImageBytes(response) {
  if (response === null || typeof response !== "object" || response.bytes === undefined || response.bytes === null) {
    throw new ImageFailure("indeterminate", "the backend returned no image bytes");
  }
  if (!(response.bytes instanceof Uint8Array)) {
    throw new ImageFailure("indeterminate", "the backend returned something other than image bytes");
  }
  const bytes = Buffer.isBuffer(response.bytes)
    ? response.bytes
    : Buffer.from(response.bytes.buffer, response.bytes.byteOffset, response.bytes.byteLength);
  if (bytes.length === 0) throw new ImageFailure("indeterminate", "the backend returned an empty body");
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new ImageFailure("indeterminate", `the image is ${bytes.length} bytes, over the ${MAX_IMAGE_BYTES}-byte cap`);
  }
  const issue = pngIssue(bytes);
  if (issue !== null) throw new ImageFailure("indeterminate", `the bytes are not a PNG this tool accepts: ${issue}`);
  return bytes;
}

function classify(error, deadline) {
  if (error instanceof ImageFailure) return error;
  if (deadline.signal.aborted) return new ImageFailure(deadline.timedOut() ? "timeout" : "aborted", "");
  const code = failureCode(error);
  const status = failureStatus(error);
  if (code === "cancelled") return new ImageFailure("aborted", "");
  if (AUTH_REJECTED_CODES.has(code) || status === 401 || status === 403) return new ImageFailure("rejected", "");
  if (BACKEND_REFUSED_CODES.has(code)) return new ImageFailure("refused", "");
  if (code === "missing_auth") return new ImageFailure("no-login", "");
  // No adapter text here: whatever the transport said is its own business.
  return new ImageFailure("indeterminate", "");
}

// ONE deadline for the whole operation, the login included. The inner signal is
// what the adapters receive, so a timeout and a caller's abort are the same
// stopping mechanism; the timer never holds the process open.
function openDeadline(deadlineMs, outerSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const onOuterAbort = () => controller.abort();
  const usable = outerSignal !== null && outerSignal !== undefined && typeof outerSignal.addEventListener === "function";
  if (usable) {
    if (outerSignal.aborted) controller.abort();
    else outerSignal.addEventListener("abort", onOuterAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, deadlineMs);
  if (timer !== null && typeof timer === "object" && typeof timer.unref === "function") timer.unref();
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    close: () => {
      clearTimeout(timer);
      if (usable) outerSignal.removeEventListener("abort", onOuterAbort);
    },
  };
}

function deadlineStopped(deadline) {
  let reject = null;
  const promise = new Promise((_, fail) => {
    reject = fail;
  });
  const onAbort = () => reject(new ImageFailure(deadline.timedOut() ? "timeout" : "aborted", ""));
  deadline.signal.addEventListener("abort", onAbort, { once: true });
  return { promise, close: () => deadline.signal.removeEventListener("abort", onAbort) };
}

function ensureLive(deadline) {
  if (!deadline.signal.aborted) return;
  throw new ImageFailure(deadline.timedOut() ? "timeout" : "aborted", "");
}

// One operation, in the order that never spends quota needlessly: credentials, then the
// destination, then the reserved storage, then the request.
async function perform(input) {
  const { settings, io, env, deadline, ctx, picked, state } = input;
  const credentials = await resolveCredentials(settings, ctx, deadline.signal);

  ensureLive(deadline);
  // The destination is composed only now, once every refusal that costs nothing has already
  // happened, because a refused request must leave the file system alone: no generated-images
  // tree and no named directory for a prompt, a model or a login this tool already rejected.
  const destination = destinationFor({ ctx, env, saveDir: picked.saveDir });
  // mkdir is as much a storage step as the reservation: a directory that cannot be created (a
  // permission refusal, a file in the way, no space) is the sanitized `storage` refusal BEFORE
  // the request — never a raw error escaping `execute`, and never a silent fallback to another
  // directory than the one this call resolved.
  storageStep("before-send", () => io.ensureDir(destination.dir));
  const file = path.join(destination.dir, imageFileName());
  // The reservation is exclusive (`wx`): a generated name already taken is refused, never
  // overwritten. `state.file` is set only AFTER it lands, so the cleanup below can never remove
  // a file this call did not create.
  storageStep("before-send", () => io.reserve(file, RESERVE_BYTES));
  state.file = file;

  ensureLive(deadline);
  const send = typeof settings.requestImage === "function"
    ? settings.requestImage
    : (request) => defaultRequestImage(settings, request);
  let response = null;
  try {
    response = await send({
      prompt: picked.prompt,
      accessToken: credentials.accessToken,
      accountId: credentials.accountId,
      signal: deadline.signal,
      onStage: () => {},
      // The tool's own bound, forwarded so the transport stops at it rather than
      // downloading bytes this tool would refuse. T2's default is 32 MiB.
      limits: { ...TRANSPORT_LIMITS },
    });
    // A timeout or an abort that landed while the body was on its way is never
    // written: nothing is saved unless the caller is still waiting for it.
    ensureLive(deadline);
    const bytes = readImageBytes(response);
    // The image is already generated here, so a write that fails is its own truthful
    // storage refusal: one request was made, and the sentence does not claim otherwise.
    storageStep("after-send", () => io.write(file, bytes));
    // From here the accepted image is on disk: the answer must never deny it.
    state.written = true;
    const size = storageStep("after-send", () => io.size(file));
    if (size !== bytes.length) {
      throw new ImageFailure("indeterminate", `the saved file holds ${size} bytes, not the ${bytes.length} the backend returned`);
    }
    state.kept = true;
    return {
      content: [
        { type: "text", text: successText(file, bytes.length, destination.kind) },
        { type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
      ],
      details: { path: file, mimeType: "image/png", model: MODEL_ID, bytes: bytes.length },
    };
  } catch (error) {
    throw classify(error, deadline);
  }
}

async function executeImageGeneration(input) {
  const picked = readRequest(input.params);
  if (!picked.ok) return failure(picked.message);
  if (input.signal !== null && input.signal !== undefined && input.signal.aborted) {
    return failure(messageFor("aborted"));
  }

  const deadline = openDeadline(input.deadlineMs, input.signal);
  const state = { file: null, written: false, kept: false };
  const stopped = deadlineStopped(deadline);
  const operation = perform({ ...input, picked, deadline, state });
  operation.catch(() => {});
  let saved = null;
  let failed = null;
  try {
    saved = await Promise.race([operation, stopped.promise]);
  } catch (error) {
    failed = error instanceof ImageFailure ? error : new ImageFailure("indeterminate", "");
  } finally {
    stopped.close();
    deadline.close();
    // Only the placeholder THIS call reserved, and only while it holds nothing worth keeping:
    // a saved original is retained, and neither the session folder nor a directory the caller
    // named is ever removed — they hold images this call did not write.
    if (state.written !== true && state.file !== null) {
      try {
        input.io.removeFile(state.file);
      } catch {
        // A file the OS refuses to remove is its own to clean — and what it kept is named in
        // the answer below instead of being denied.
      }
    }
  }
  if (failed === null) return saved;
  // The cleanup already ran, so this is what is REALLY on disk: a failed verification
  // or a failed cleanup that left the accepted image behind is named, never denied.
  const survivor = state.written === true ? survivingImage(state.file) : "";
  return failure(messageFor(failed.kind, failed.kind === "timeout" ? input.deadlineMs : failed.message, survivor));
}

function createImageGenerateTool(options) {
  const settings = options !== null && typeof options === "object" ? options : {};
  const io = settings.io !== null && typeof settings.io === "object" ? { ...IO, ...settings.io } : IO;
  const env = settings.env !== null && typeof settings.env === "object" ? settings.env : process.env;
  const deadlineMs = Number.isFinite(settings.deadlineMs) && settings.deadlineMs > 0 ? settings.deadlineMs : DEFAULT_DEADLINE_MS;
  return {
    name: TOOL_NAME,
    label: TOOL_LABEL,
    description: DESCRIPTION,
    parameters: PARAMETERS,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      return executeImageGeneration({ settings, io, env, deadlineMs, params, signal, ctx });
    },
  };
}

// One call, one tool: no switch, no hook and no second registration.
function registerImageGenerateTool(pi, options) {
  if (pi === null || typeof pi !== "object" || typeof pi.registerTool !== "function") return false;
  try {
    pi.registerTool(createImageGenerateTool(options));
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  createImageGenerateTool,
  registerImageGenerateTool,
};
