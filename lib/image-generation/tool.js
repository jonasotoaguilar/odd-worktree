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
// Where the work lives: the credential resolver is `./auth.js` — the Codex OAuth login Pi
// already holds, resolved when the tool runs — and the bounded transport is `./subscription.js`. This module owns the boundary a caller sees — request
// validation, ONE full deadline including the login, the private temporary
// directory, the reserved storage, the bounded PNG header check, the saved original
// and the inline image. Both adapters are required LAZILY, on invocation, so a build
// without them still loads every other surface of the package, and so a test injects
// its own seams without touching a credential file or the network.
//
// What it refuses to do: spend quota on a request it can reject first (validation,
// a missing login, a full disk), retry anything, overwrite a saved image, claim a
// MIME the bytes do not carry, or leave an empty or incomplete directory behind.
// Every sentence it answers with is its OWN: an adapter's message, a backend body, a
// URL and a token never reach a result. Adapter failures are mapped through a closed
// list of codes; anything else is one fixed sentence.
//
// The tool takes no part in the worktree, ODD, GitHub, card or switch surfaces: the
// extension registers it inside its shell API gate (no registration without a
// compatible published object) but outside every module switch, and only on a host
// that can register the provider its login needs (invariant 3).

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
const TEMP_DIR_PREFIX = "odd-image-";
const LOGIN_HINT = "Run /login openai-codex and retry; no other billing is used.";
const RELOGIN_HINT = "Run /login openai-codex again and retry; no other billing is used.";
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
  "Generate one raster image from a prompt with the ChatGPT subscription you already have, save the original to a private temporary directory and return the image inline with its path.",
  `Its one model is \`${MODEL_ID}\` — the ChatGPT subscription login Pi already holds (\`/login openai-codex\`) — fixed here at registration and never refreshed per turn; there is no fallback to the chat login, to API billing or to a local model, and nothing is retried.`,
  `The prompt is sent verbatim and may hold up to ${MAX_PROMPT_CHARACTERS} characters. The saved path is a temporary OS file, not project storage.`,
].join(" ");

const PROMPT_DESCRIPTION = `The image request, verbatim: exactly what the user asked for, up to ${MAX_PROMPT_CHARACTERS} characters. A blank prompt is refused.`;
const MODEL_DESCRIPTION = `Omit it. \`${MODEL_ID}\` is the only model this tool has; there is no other value and nothing is listed per turn.`;

const PARAMETERS = {
  type: "object",
  properties: {
    prompt: { type: "string", maxLength: MAX_PROMPT_CHARACTERS, description: PROMPT_DESCRIPTION },
    model: { type: "string", enum: [MODEL_ID], optional: true, description: MODEL_DESCRIPTION },
  },
  required: ["prompt"],
  additionalProperties: false,
};

// The five sentences a request is refused with before anything happens. They are
// fixed, and none of them echoes the value it refused.
const PROMPT_REQUIRED = "image_generate needs a prompt: pass the user's request in `prompt`.";
const MODEL_NOT_A_STRING = "image_generate takes `model` as a string: omit it, or name chatgpt-subscription.";
const MODEL_UNKNOWN = `image_generate has one model, ${MODEL_ID}; omit it, or name that one.`;
const UNSUPPORTED_PARAMETERS = "image_generate takes only `prompt` and `model`; it has no size, quality, count or aspect-ratio control.";
const ACCEPTED_PARAMETERS = new Set(["prompt", "model"]);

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
// (an ENOSPC reservation, an unreadable directory) without touching the others.
const IO = {
  createDir(root) {
    const dir = fs.mkdtempSync(path.join(root, TEMP_DIR_PREFIX));
    fs.chmodSync(dir, 0o700);
    return dir;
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
  removeDir(dir) {
    fs.rmSync(dir, { recursive: true, force: true });
  },
};

// The name is generated here and is the whole basename: no counter, no reused
// directory, nothing that could overwrite an original already saved.
function imageFileName() {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "");
  return `image-${stamp}-${crypto.randomBytes(4).toString("hex")}.png`;
}

function successText(file, bytes) {
  return [
    `image_generate · ${MODEL_ID} · image/png · ${bytes} bytes`,
    `saved: ${file}`,
    "The original is saved at that path and is never overwritten. It lives in a private temporary directory, not project storage: copy it somewhere durable to keep it.",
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
      return `image generation needs the Codex login renewed. ${RELOGIN_HINT}`;
    // The token exists but does not identify a subscription account, which the resolver
    // reports and the transport cannot send: renewing the login is the fix. This is neither
    // a missing login (nothing was signed out) nor a reason to borrow another account.
    case "no-account":
      return `image generation cannot use the stored Codex token: it carries no subscription account. ${RELOGIN_HINT} Nothing was sent.`;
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
// refusal, and the refused value is never echoed. A key outside `prompt` and
// `model` is refused too — this tool has no size, quality, count or aspect-ratio
// control, and silently dropping one would save an image nobody asked for.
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
  const extra = Object.keys(input).filter((key) => !ACCEPTED_PARAMETERS.has(key));
  if (extra.length > 0) return { ok: false, message: UNSUPPORTED_PARAMETERS };
  return { ok: true, prompt: input.prompt, model: MODEL_ID };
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
// registry (`./auth.js`). It is the Codex OAuth login Pi already holds; no chat login,
// no API key, no plan-sharing token and no other provider is ever used as a fallback:
// a missing login is a refusal, not a reason to change billing.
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

// One operation, in the order that never spends quota needlessly: credentials,
// then the private directory, then the reserved storage, then the request.
async function perform(input) {
  const { settings, io, tempRoot, deadline, ctx, picked, state } = input;
  const credentials = await resolveCredentials(settings, ctx, deadline.signal);

  ensureLive(deadline);
  // mkdtemp/chmod are as much a storage step as the reservation: a missing temp root,
  // a full disk or a permission refusal is the sanitized `storage` refusal, never a raw
  // error escaping `execute`.
  const dir = storageStep("before-send", () => io.createDir(tempRoot));
  state.dir = dir;
  const file = path.join(dir, imageFileName());
  state.file = file;
  // A failed reservation leaves the directory it just created behind: the outer
  // cleanup removes it, because `state.kept` is still false here.
  storageStep("before-send", () => io.reserve(file, RESERVE_BYTES));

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
        { type: "text", text: successText(file, bytes.length) },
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
  const state = { dir: null, file: null, written: false, kept: false };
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
    // Only the directory this call opened, and only while it holds nothing worth
    // keeping: a successful original is retained, everything else is removed.
    if (!state.kept && state.dir !== null) {
      try {
        input.io.removeDir(state.dir);
      } catch {
        // A directory the OS refuses to remove is its own to clean — and what it kept
        // is named in the answer below instead of being denied.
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
  const tempRoot = typeof settings.tempRoot === "string" && settings.tempRoot.length > 0 ? settings.tempRoot : os.tmpdir();
  const deadlineMs = Number.isFinite(settings.deadlineMs) && settings.deadlineMs > 0 ? settings.deadlineMs : DEFAULT_DEADLINE_MS;
  return {
    name: TOOL_NAME,
    label: TOOL_LABEL,
    description: DESCRIPTION,
    parameters: PARAMETERS,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      return executeImageGeneration({ settings, io, tempRoot, deadlineMs, params, signal, ctx });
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
