'use strict';
// image-generation T3 (S1, S3, S4): the ONE model-facing image tool.
//
// What it is: `image_generate`, a single tool whose schema and description are fixed when it
// registers. Since T26 (S16) it has NO provider and NO model parameter: it always dispatches through
// the provider `/image-generation` selected and the model stored for it, which is what makes the choice
// the person made in Pi the one every call uses. Pi has no model registry when the tool registers
// (only `ctx.modelRegistry` at the call), so the selection is resolved PER CALL from Pi's own LOCAL
// readiness reads (`./selection.ts`): the stored provider while it is still ready or installed, else
// the first ready external provider in roster order, else the first installed local model when the
// runtime binding resolves, else nothing — and "nothing" is a refusal naming where to configure one.
// The resolved provider is persisted so it stays until it stops being ready, and a provider that
// becomes ready later never takes over. Still no per-turn refresh, no model listing tool, no status
// command and no background probe.
//
// Where the work lives: the credential resolver is `./auth.ts` — the `codex-images` login Pi
// lists in its own `/login` menu, or the ChatGPT/Codex account login Pi already stores when that
// one is absent — resolved when the tool runs — and the bounded transport is `./subscription.ts`.
// An external provider goes through `./providers/index.ts`, which reads readiness locally and
// resolves Pi's own key; a local model goes through `./local/runtime.ts`, the ONE local slice this
// build can really run, whose `local:<id>` selections enter the resolution only when that binding
// resolves AND the model is installed. `providers`, `settings` and `selection` are required LAZILY
// on invocation, so a build without them still loads every other surface of the package. This
// module owns the boundary a caller sees — request validation, ONE full deadline including the
// login, the destination, the reserved storage, the bounded PNG header check, the saved original
// and the inline image. Both adapters are required LAZILY, on invocation, so a build without them
// still loads every other surface of the package, and so a test injects its own seams without
// touching a credential file or the network.
//
// Where the original goes (T7): by DEFAULT Pi's own generated-images directory under the agent
// dir, scoped by session — `<agent dir>/generated-images/<session id>/`, where the agent dir is
// `PI_CODING_AGENT_DIR` when the environment sets it and `~/.pi/agent` otherwise — so the file
// survives and is findable. One optional `saveDir` per call puts it where the person wants it,
// for example inside the project, and wins over the default. A generated name is never reused
// and an existing file is never overwritten. A call that saves into the repository's own
// `art/staging`, or into any directory inside it, also ensures the repository's `.gitignore` ignores
// that directory (S5), because it holds drafts that stay local; no other directory is touched, and a
// negation naming one draft inside it is the person's own exception and is never overridden.
//
// What it refuses to do: spend quota on a request it can reject first (validation,
// no provider configured, a provider that stopped being ready, a directory that cannot be created, a
// full disk), retry anything, overwrite a saved image, claim a MIME the bytes do not carry, or
// remove a directory — neither the session folder nor one the caller named — or a file it did not
// create. Every sentence it answers with is its OWN: an adapter's message, a backend body, a
// URL and a token never reach a result. Adapter failures are mapped through a closed
// list of codes; anything else is one fixed sentence. A failure never switches provider inside one
// call: the provider is resolved once, before anything is sent.
//
// The local route (T14) writes files the same way the subscription route does — the same
// destination, the same exclusive reservation, the same bounded PNG check and the same no-overwrite
// rule — because it reuses those pieces instead of owning a copy of them. It answers with the seed
// the runtime used, so the same prompt, size, steps and seed reproduce the image, and it is the ONE
// route that takes `seed`, `size` and `steps`: those three are optional parameters here, passed to
// the runtime exactly as given (0 and 1 included), while the subscription and provider routes refuse
// them with one fixed sentence, because there the image is produced by a backend whose sampler, size
// and seed are not ours to set.
//
// T32 (S30) adds the two per-call options the game-assets contract needs, and nothing else: `background`
// (transparent|opaque|auto) and `outputFormat` (png|jpeg|webp) override the settings block's keys of
// the same names, so a call beats the stored value and the stored value beats the default (`auto` and
// `png`). What a route can really do with them is ONE table in `./providers/index.ts`
// (`capabilitiesFor`): the ChatGPT subscription and the `openai` images wire carry a native alpha
// channel and choose the format, while `google`, `openrouter` and a local model have neither, so
// `transparent` is refused there BEFORE anything is sent and so is any `outputFormat` those routes
// cannot produce. `opaque` and `auto` are accepted everywhere: on a route whose wire has no such
// option the option is simply not sent. Nothing is converted and no encoder was added: the bytes must
// be the format the call asked for, and a route that cannot choose one is refused rather than
// relabelled. The saved file's extension and MIME are that format, and `./alpha.ts` reads the SAVED
// bytes' header for `details.alpha` (`present`, `absent` or `unverified`) — a header proves a channel
// exists, never that a pixel is transparent, which is what the answer says and what
// `scripts/asset_report.py` is for.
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
const { spawnSync } = require("node:child_process");

const TOOL_NAME = "image_generate";
const TOOL_LABEL = "Image Generate";
// S13/T26: the subscription provider's own name in the settings block and in the resolution. It is
// NOT a roster entry: it carries routing ids read from Pi's catalog, never an image model of its own.
const SUBSCRIPTION_PROVIDER = "codex";
// T14 (S12)/T26: a local model is spelled exactly as the picker stores it, `local:<id>`, and is
// dispatched through the in-process runtime binding.
const LOCAL_PROVIDER = "local";
const MAX_PROMPT_CHARACTERS = 32000;
const DEFAULT_DEADLINE_MS = 180000;
// What a local generation gets, and why it is not the subscription deadline: the one measured figure
// this package has is about 9.3 s per iteration at 512x512, so the catalog's own default of 30 steps
// is around 280 s — longer than the 180 s the network routes are bound by, and slower hardware takes
// longer still. One deadline still covers the whole call, and a timeout still saves nothing.
const LOCAL_DEADLINE_MS = 900000;
// What the TOOL will hold: one accepted image may be at most 8 MiB, inline in the
// result and on disk, and that is what it reserves before dispatch. T2's transport
// default is 32 MiB, so the tool FORWARDS its own lower bound (`limits`) and the
// transport stops there: nothing downloads bytes this tool would then refuse.
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_RESPONSE_BYTES = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4 * 1024 * 1024;
const RESERVE_BYTES = MAX_IMAGE_BYTES;
const TRANSPORT_LIMITS = Object.freeze({ maxImageBytes: MAX_IMAGE_BYTES, maxResponseBytes: MAX_RESPONSE_BYTES });
const MAX_IMAGE_SIDE = 16384;
// T32 (S30): the two per-call options, their defaults, and the ONE spelling each format is written
// with. `background` and `outputFormat` are the settings keys of the same names, so a call that omits
// one uses the stored value and only then the default.
const DEFAULT_OUTPUT_FORMAT = "png";
const DEFAULT_BACKGROUND = "auto";
const OUTPUT_FORMATS = new Set(["png", "jpeg", "webp"]);
const BACKGROUNDS = new Set(["transparent", "opaque", "auto"]);
const MIME_FOR_FORMAT = Object.freeze({ png: "image/png", jpeg: "image/jpeg", webp: "image/webp" });
const EXTENSION_FOR_FORMAT = Object.freeze({ png: "png", jpeg: "jpg", webp: "webp" });
const FORMAT_LABEL = Object.freeze({ png: "PNG", jpeg: "JPEG", webp: "WebP" });
// The three answers `alpha.ts` may give, and the only values `details.alpha` ever holds.
const ALPHA_STATES = new Set(["present", "absent", "unverified"]);
// Pi's own generated-images directory, under the agent dir, one folder per session.
const GENERATED_DIR_NAME = "generated-images";
// The one folder used when Pi reports no usable session id: a single scope, never a
// directory named by a value this tool could not trust.
const SHARED_SCOPE = "no-session";
// The login remedies, each offered ONLY in the state that can reach it:
// - no login at all: either entry works, so both are named, preferred first;
// - the image login is present but unusable (blank or claimless token, failed lookup) or its
//   credential was rejected: renewing THAT login is the whole fix, and the stored account login is
//   never named as an alternative this state cannot use;
// - the image login is genuinely absent and the stored account login fails: same rule, that login.
// A provider id appears only inside a `/login` remedy, never bare. WHICH login failed is the opaque
// `login` kind the resolver carries on its answer and its refusals (`preferred` | `fallback` |
// `both`); this tool never guesses it, and no token or account id travels with it.
const PREFERRED_LOGIN = "preferred";
const FALLBACK_LOGIN = "fallback";
const LOGIN_BOTH = "both";
const LOGIN_HINT = "Run /login codex-images and retry, or use the ChatGPT/Codex account login Pi already holds (/login openai-codex); no other billing is used.";
const PREFERRED_RELOGIN_HINT = "Run /login codex-images again and retry; no other billing is used.";
const FALLBACK_RELOGIN_HINT = "Run /login openai-codex again and retry; no other billing is used.";

// The renewal hint that belongs to the login the failure names, and the preferred one when a failure
// cannot name one (an injected resolver, or an adapter that stayed silent): the preferred login is
// the one this tool reads first, so that is the one a nameless state points at.
function renewalHint(login) {
  return login === FALLBACK_LOGIN ? FALLBACK_RELOGIN_HINT : PREFERRED_RELOGIN_HINT;
}
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// The resolver's codes. Only these are understood; every other auth failure is one
// fixed sentence, so no adapter text is ever printed.
const LOGIN_CODES = new Set(["login_required"]);
const RELOGIN_CODES = new Set(["relogin_required", "login_failed", "account_mismatch"]);
const ACCOUNT_CODES = new Set(["account_missing"]);
// T2's codes: which answers are a REJECTION (the credential or the backend refused
// the request) and which are simply no confirmable image. A code not named here is
// indeterminate, so a new one never quietly becomes a rejection.
const AUTH_REJECTED_CODES = new Set(["auth_rejected", "rejected", "unauthorized"]);
const BACKEND_REFUSED_CODES = new Set(["backend_rejected", "generation_failed"]);

const DESCRIPTION = [
  "Generate one raster image from a prompt, save the original under Pi's generated-images directory and return the image inline with its path.",
  `The provider is the one selected in /image-generation, and the model is the one stored for it there: a call cannot choose a provider or a model, and there is no \`model\` parameter. The selection is \`${SUBSCRIPTION_PROVIDER}\` (the ChatGPT subscription: the image login Pi lists in its own /login menu, \`/login codex-images\`, or — when that login is not there — the ChatGPT/Codex account login Pi already stores, \`/login openai-codex\`), one of the external image providers Pi knows (\`openai\`, \`google\`, \`openrouter\`), or an installed local model this build can generate in process. When nothing is configured, or the selected provider lost its login or key, the call is refused with one sentence naming the remedy, and nothing is sent.`,
  `The prompt is sent verbatim and may hold up to ${MAX_PROMPT_CHARACTERS} characters. The saved path is absolute: Pi's generated-images directory for this session by default, or the directory \`saveDir\` names for this call.`,
].join(" ");

const PROMPT_DESCRIPTION = `The image request, verbatim: exactly what the user asked for, up to ${MAX_PROMPT_CHARACTERS} characters. A blank prompt is refused.`;

// T14 correction (S12): the three per-call generation options. They are declared so an image the
// tool reports can be reproduced from a tool call, and they are the LOCAL route's alone: the
// subscription and provider routes are produced by a backend that takes none of them, so passing one
// there is a refusal rather than a silently dropped value.
const SEED_DESCRIPTION = "Optional: the seed, an integer from 0 to 4294967295, and a local model only. A local model passes it through exactly as given and echoes it, so the same prompt, size and seed reproduce the image; an omitted seed is derived once and reported. A route whose backend produces the image takes no seed: the call still runs, and the answer says the value was ignored.";
const SIZE_DESCRIPTION = "Optional: the image size spelled `<width>x<height>`, one of the sizes the selected local model states (for example 512x512), and a local model only. A route whose backend chooses the size takes no size: the call still runs, and the answer says the value was ignored.";
// The schema is fixed at registration, so this field is declared for every provider. The route decides
// per call, and a route that cannot read an image refuses instead of ignoring it: a generation that
// silently lacks the image the caller asked to edit would still spend quota.
const REFERENCES_DESCRIPTION = "Optional: up to five paths of local png, jpeg or webp images the new image is made from (to edit, restyle or extend them), each at most 20 MiB and 50 MiB together; relative paths resolve against the call's cwd. Only some providers read reference images — the ChatGPT subscription, the `openai` images wire, and an openrouter model that accepts image input — and any other provider refuses the call before anything is sent, so nothing is spent. Pass paths only when the user gave you an image.";
const SAVE_DIR_DESCRIPTION = "Optional directory to save the original in instead of Pi's generated-images directory: an absolute path, or one resolved against the call's cwd. It wins over the default and is never ignored; a directory that cannot be created is refused before the request is sent.";
// T32 (S30): the two options, each named with what it overrides and — because this is the only place a
// caller reads before the call — which routes can really honour them.
const BACKGROUND_DESCRIPTION = "Optional background, overriding the `background` stored in Pi's image settings: `transparent`, `opaque` or `auto` (the default when neither the call nor the settings names one). `transparent` is dispatched only on a route with native alpha — the ChatGPT subscription or the `openai` images wire — and only with png or webp; on google, openrouter or a local model, and with jpeg, it is refused before anything is sent, and the sentence names the remedy (generate on a flat key colour and run `scripts/key_to_alpha.py`). `opaque` and `auto` are accepted everywhere; a route whose wire has no such option is simply not sent one.";
const OUTPUT_FORMAT_DESCRIPTION = "Optional output format, overriding the `outputFormat` stored in Pi's image settings: `png` (the default when neither the call nor the settings names one), `jpeg` or `webp`. Only the ChatGPT subscription and the `openai` images wire choose the format; google, openrouter and a local model return png, and asking them for anything else is refused before anything is sent. The saved file's extension and MIME are the format the bytes really are.";

// S16: the schema names no provider and no model, so this is the whole parameter set.
function parametersFor() {
  return {
    type: "object",
    properties: {
      prompt: { type: "string", maxLength: MAX_PROMPT_CHARACTERS, description: PROMPT_DESCRIPTION },
      saveDir: { type: "string", optional: true, description: SAVE_DIR_DESCRIPTION },
      referencedImagePaths: { type: "array", items: { type: "string" }, maxItems: MAX_REFERENCE_IMAGES, optional: true, description: REFERENCES_DESCRIPTION },
      background: { type: "string", optional: true, enum: ["transparent", "opaque", "auto"], description: BACKGROUND_DESCRIPTION },
      outputFormat: { type: "string", optional: true, enum: ["png", "jpeg", "webp"], description: OUTPUT_FORMAT_DESCRIPTION },
      seed: { type: "integer", optional: true, description: SEED_DESCRIPTION },
      size: { type: "string", optional: true, description: SIZE_DESCRIPTION },
    },
    required: ["prompt"],
    additionalProperties: false,
  };
}

// The sentences a request is refused with before anything happens. They are fixed, and
// none of them echoes the value it refused.
const PROMPT_REQUIRED = "image_generate needs a prompt: pass the user's request in `prompt`.";
const SAVE_DIR_INVALID = "image_generate takes `saveDir` as a non-empty string: omit it to save under Pi's generated-images directory, or name the directory to save in.";
// S16: the provider is the one `/image-generation` selected, so a call that names one is refused with a
// sentence saying exactly that, and nothing is sent.
const MODEL_PARAMETER = "image_generate has no `model` option: the image provider is the one selected in /image-generation, and its stored model is what a call sends. Nothing was sent.";
const UNSUPPORTED_PARAMETERS = "image_generate takes only `prompt`, `saveDir`, `background`, `outputFormat` and `referencedImagePaths`, and `seed` and `size` for a local model; it has no quality, count, aspect-ratio or provider control.";
const ACCEPTED_PARAMETERS = new Set(["prompt", "saveDir", "background", "outputFormat", "referencedImagePaths", "seed", "size"]);
// Reference images: the bounds the Codex image backend documents, enforced here BEFORE any request, so
// a refused reference costs nothing. None of the sentences echoes a path.
const MAX_REFERENCE_IMAGES = 5;
const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
const MAX_REFERENCE_TOTAL_BYTES = 50 * 1024 * 1024;
const REFERENCES_INVALID = "image_generate takes `referencedImagePaths` as one to five non-empty path strings. Nothing was sent.";
const REFERENCES_UNSUPPORTED = "image_generate cannot use reference images on this provider: only the ChatGPT subscription, the `openai` images wire and an openrouter model that accepts image input can; choose one with /image-generation. Nothing was sent.";
const REFERENCE_UNREADABLE = "image_generate could not read a referenced image: each path must be a regular png, jpeg or webp file. Nothing was sent.";
const REFERENCE_TOO_LARGE = "image_generate takes reference images of at most 20 MiB each and 50 MiB together. Nothing was sent.";
// T32 (S30): the two per-call options are validated like `saveDir` — one fixed sentence, the refused
// value never echoed — before a directory, a deadline or a wire exists.
const BACKGROUND_INVALID = "image_generate takes `background` as transparent, opaque or auto. Nothing was sent.";
const OUTPUT_FORMAT_INVALID = "image_generate takes `outputFormat` as png, jpeg or webp. Nothing was sent.";
// The three refusals the route capabilities own, each naming the remedy that state can reach and
// saying nothing was sent, because the check runs before the deadline and before the destination.
const TRANSPARENT_UNSUPPORTED = "image_generate cannot make a transparent background on this provider: generate on a flat key colour (default #FF00FF) with `background` omitted and run scripts/key_to_alpha.py from the image-generation skill. Nothing was sent.";
const TRANSPARENT_JPEG = "image_generate cannot put a transparent background in a jpeg: use png or webp. Nothing was sent.";
// The honest answer about the SAVED bytes' header: the warning is a fact about the file, and the
// present note never claims a pixel is transparent, because a header cannot.
const ALPHA_ABSENT_WARNING = "The file has no alpha channel although a transparent background was requested; run scripts/asset_report.py before using it.";
const ALPHA_PRESENT_NOTE = "The header of this file carries an alpha channel; only scripts/asset_report.py can prove that a pixel is actually transparent.";

// The format refusal is ONE sentence with the format the call asked for in it, so the remedy is the
// format itself; the format is one of three known words, never a caller value.
function formatUnsupported(format) {
  return `image_generate cannot produce ${format} on this provider: it returns png. Nothing was sent.`;
}
// S12 through the tool: `seed` and `size` are a local model's alone, and a route whose backend
// produces the image takes neither. Passing one there no longer stops the call — the image is not
// reproducible from those values anyway — so the answer names what it ignored, and a person who
// believes a seed was applied is never left believing it.
function ignoredNotice(ignored, routeLabel) {
  const words = ignored.join(" and ");
  const many = ignored.length > 1;
  return `ignored: ${words} — ${routeLabel} produces the image and takes ${many ? "neither" : "no"} ${many ? "of them" : "such value"}; ${words} ${many ? "apply" : "applies"} only to a local model.`;
}
const UNKNOWN_PROVIDER = "image_generate cannot send that model: this build has no image provider for it. Nothing was sent.";
// S20 (a): nothing can generate, which is its own sentence and not a missing login.
const NO_PROVIDER = "image_generate has no image provider configured: connect one with /login or add an API key in Pi, or install a local model with /image-generation. Nothing was sent.";
const MODEL_UNKNOWN = "The image provider does not know the model stored for it: choose another model with /image-generation. Nothing was saved and nothing is retried.";
// T14 (S12): the two local refusals. The first says the runtime itself is absent, so no local model
// can generate in this build; the second says the model is not installed. Both say an image was NOT
// produced, and neither echoes the value it refused.
const LOCAL_RUNTIME_MISSING = "image_generate cannot generate locally: the local image runtime is not installed, so no generated image was produced.";

// A refusal with a reason the caller can act on. The kind is what separates the
// three failures the design requires: a missing or rejected login, a backend that
// refused, and a generation nobody can confirm.
class ImageFailure extends Error {
  declare kind: string;
  declare login?: string;

  constructor(kind, detail?, login?) {
    super(typeof detail === "string" ? detail : "");
    this.name = "ImageFailure";
    this.kind = kind;
    // Which login the state belongs to, when it belongs to one: the same opaque enum the resolver
    // carries, so the sentence can name the remedy that state can actually reach.
    if (login === LOGIN_BOTH || login === FALLBACK_LOGIN || login === PREFERRED_LOGIN) this.login = login;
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
  // A reference's size, and only a regular file has one: a directory, a device or a missing path throws.
  referenceSize(file) {
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error("not a regular file");
    return stat.size;
  },
  readReference(file) {
    return fs.readFileSync(file);
  },
  removeFile(file) {
    fs.rmSync(file, { force: true });
  },
};

// The name is generated here and is the whole basename: no counter, no reused
// directory, nothing that could overwrite an original already saved. Since T32 its extension is the
// format the call asked for — `png`, `jpg` or `webp` — because the saved file's extension and MIME are
// the format its bytes really are.
function imageFileName(format = DEFAULT_OUTPUT_FORMAT) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "");
  return `image-${stamp}-${crypto.randomBytes(4).toString("hex")}.${EXTENSION_FOR_FORMAT[format] ?? EXTENSION_FOR_FORMAT.png}`;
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

// S5 (image-ux-fixes): the one directory this tool shares with the skill, `art/staging` at the
// repository root, and the entry that keeps it out of version control.
const STAGING_DIRECTORY = "art/staging";
const STAGING_ENTRY = "art/staging/";

// The four spellings that name every draft in that directory: the name itself, the directory
// separator, and the two globs that cover what it holds. A rule naming one kind of file
// (`art/staging/*.png`) says nothing about the others, so it is not one of them.
const STAGING_RULES = Object.freeze([STAGING_DIRECTORY, `${STAGING_DIRECTORY}/`, `${STAGING_DIRECTORY}/*`, `${STAGING_DIRECTORY}/**`]);

// The directory as the path segments a `.gitignore` rule is built from.
const STAGING_PATH_SEGMENTS = Object.freeze(STAGING_DIRECTORY.split("/"));

// git answers for a PATH, so protection is asked with draft names: a root-level one and a nested one,
// across two formats. One name proves nothing — a rule about one extension ignores that extension and
// leaves `art/staging/source.psd` versioned, and one about a level leaves what a tool writes in a
// subdirectory versioned — so the directory is protected only when ALL FOUR probes are ignored.
const STAGING_PROBES = Object.freeze([
  `${STAGING_DIRECTORY}/probe.png`,
  `${STAGING_DIRECTORY}/probe.psd`,
  `${STAGING_DIRECTORY}/sub/probe.png`,
  `${STAGING_DIRECTORY}/sub/probe.psd`,
]);

// The one line the text fallback prints, because the answer it reached is this file's reading and not
// a repository's.
const STAGING_FALLBACK_NOTE = `${STAGING_ENTRY} was checked without git: git could not answer, so the entry was read from .gitignore.`;

// The nearest ancestor holding `.git`, which is the repository a directory inside it belongs to —
// and the root a worktree reports too, because a worktree carries its own `.git` marker file. One
// stat per level, never a process.
function repositoryRootOf(directory) {
  let current = directory;
  for (;;) {
    try {
      if (fs.existsSync(path.join(current, ".git"))) return current;
    } catch {
      return "";
    }
    const parent = path.dirname(current);
    if (parent === current) return "";
    current = parent;
  }
}

// The line without the trailing spaces git drops: a space escaped with `\` stays part of the rule,
// and no other whitespace is dropped, so a rule ending in a tab names a path that is not this one.
function trimTrailingSpaces(text) {
  let lastSpace = -1;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === " ") {
      if (lastSpace < 0) lastSpace = index;
    } else if (text[index] === "\\") {
      index += 1;
      if (index >= text.length) return text;
      lastSpace = -1;
    } else {
      lastSpace = -1;
    }
  }
  return lastSpace < 0 ? text : text.slice(0, lastSpace);
}

const REGEXP_SPECIAL = /[.*+?^${}()|[\]\\]/g;

// One `.gitignore` glob as the regular expression of the paths it names, anchored at both ends: `*`
// and `?` stop at a separator, a whole `**` segment crosses them and matches no directory at all when
// a separator follows it, a bracket expression is the set it spells, and `\` makes the next character
// literal. It is what lets both readings below ask "does this rule name that path" instead of
// comparing spellings.
function globExpression(pattern) {
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "\\" && index + 1 < pattern.length) {
      index += 1;
      source += pattern[index].replace(REGEXP_SPECIAL, "\\$&");
    } else if (character === "*" && pattern[index + 1] === "*") {
      while (pattern[index + 1] === "*") index += 1;
      if (pattern[index + 1] === "/") {
        index += 1;
        source += "(?:[^/]+/)*";
      } else {
        source += ".*";
      }
    } else if (character === "*") {
      source += "[^/]*";
    } else if (character === "?") {
      source += "[^/]";
    } else if (character === "[") {
      const end = pattern.indexOf("]", index + 2);
      if (end < 0) {
        source += "\\[";
      } else {
        const set = pattern.slice(index + 1, end);
        const negated = set.startsWith("!") || set.startsWith("^");
        index = end;
        source += `[${negated ? "^" : ""}${(negated ? set.slice(1) : set).replace(/[\\\]]/g, "\\$&")}]`;
      }
    } else {
      source += character.replace(REGEXP_SPECIAL, "\\$&");
    }
  }
  return new RegExp(`${source}$`);
}

// Whether a rule names the drafts directory ITSELF — it and everything under it — and nothing
// narrower: one of the four exact spellings, or a glob that matches that very path (`art/stag*/`,
// `art/*`), which is the same rule once git expands it. A rule naming one file or one extension names
// something inside the directory and says nothing about the directory.
function namesStagingDirectory(rule) {
  if (STAGING_RULES.includes(rule)) return true;
  const pattern = rule.endsWith("/") ? rule.slice(0, -1) : rule;
  return pattern.length > 0 && globExpression(pattern).test(STAGING_DIRECTORY);
}

// What ONE line of a `.gitignore` says about the drafts directory: true when it protects it, false
// when it cancels a protection, `null` when the line is a rule about something else. The line is read
// as git reads it: the CR of a CRLF terminator and the trailing spaces it drops are not part of the
// rule, while a leading space is — a rule indented by one names ` art/staging` and matches nothing,
// and a no-break byte is not whitespace to git at all. A leading `/` anchors a rule at the repository
// root, which is where `art/staging` is, so it is dropped once; nothing is skipped after a `!`,
// because a negation is the `!` and the rule after it, so `! art/staging/` cancels nothing.
function stagingRuleOf(line) {
  const text = trimTrailingSpaces(line.endsWith("\r") ? line.slice(0, -1) : line);
  const negated = text.startsWith("!");
  const rule = (negated ? text.slice(1) : text).replace(/^\//, "");
  if (!namesStagingDirectory(rule)) return null;
  return !negated;
}

// Whether the last rule naming the drafts directory protects it, read as bytes so no encoding and no
// invalid byte can abort the caller. A `.gitignore` is read top to bottom and the last matching rule
// wins, so `art/staging/` followed by `!art/staging/` (or `!/art/staging/`, the same rule anchored)
// cancels the entry and protects nothing. A file that is not there holds no rule.
function carriesStagingEntry(bytes) {
  let ignored = false;
  for (const line of (bytes === null ? "" : bytes.toString("latin1")).split("\n")) {
    const verdict = stagingRuleOf(line);
    if (verdict !== null) ignored = verdict;
  }
  return ignored;
}

// Whether one negation names a path STRICTLY INSIDE the drafts directory, which is a person's own
// exception: `!art/staging/hero.png` keeps that draft versionable, and the directory entry this tool
// would append re-ignores the very file it was written for. A negation of the directory itself is not
// such an exception — it cancels the entry, which is simply "not protected". The question is whether
// the pattern can match ANY such path, so a segment that is not the directory's own names one segment
// and `**` names any number, including the two the directory already accounts for.
function namesInsideStaging(rule) {
  const pattern = rule.endsWith("/") ? rule.slice(0, -1) : rule;
  const segments = pattern.split("/");
  const limit = segments.length + STAGING_PATH_SEGMENTS.length + 1;
  const seen = new Set();
  const match = (index, named) => {
    // `named` counts the directory's own segments consumed; a path strictly inside it has at least one
    // segment after them, so the pattern may stop only once that segment is accounted for.
    if (index === segments.length) return named > STAGING_PATH_SEGMENTS.length;
    const key = `${index}:${named}`;
    if (seen.has(key)) return false;
    seen.add(key);
    const segment = segments[index];
    if (segment === "**") {
      for (let take = 0; named + take <= limit; take += 1) {
        if (match(index + 1, named + take)) return true;
      }
      return false;
    }
    if (named >= STAGING_PATH_SEGMENTS.length) return match(index + 1, named + 1);
    return globExpression(segment).test(STAGING_PATH_SEGMENTS[named]) && match(index + 1, named + 1);
  };
  return match(0, 0);
}

// Whether the file holds a negation naming a draft inside the directory, read as bytes so no encoding
// and no invalid byte can abort the caller. Nothing is written and nothing is said when it does.
function exceptsStagingDraft(bytes) {
  for (const line of bytes.toString("latin1").split("\n")) {
    const text = trimTrailingSpaces(line.endsWith("\r") ? line.slice(0, -1) : line);
    if (!text.startsWith("!")) continue;
    if (namesInsideStaging(text.slice(1).replace(/^\//, ""))) return true;
  }
  return false;
}

// git's own answer for the drafts directory: `true` when it ignores every probe, `false` when one is
// not ignored, `null` when it cannot answer at all (no git, no repository there, a refusal). One
// `git check-ignore --quiet` per probe, run in the repository root, with no output of its own.
function gitIgnoresStaging(root) {
  for (const probe of STAGING_PROBES) {
    let answer = null;
    try {
      answer = spawnSync("git", ["check-ignore", "--quiet", probe], { cwd: root, stdio: "ignore" });
    } catch {
      return null;
    }
    if (answer === null || answer.error || typeof answer.status !== "number") return null;
    if (answer.status === 0) continue;
    if (answer.status === 1) return false;
    return null;
  }
  return true;
}

// S5: a call that saves into the repository's OWN `art/staging`, or into a directory inside it, makes
// sure the repository ignores the directory, because it holds drafts and nothing else. The exception
// guard comes first and is always: a negation naming a draft inside it means nothing is written and
// nothing is said. Otherwise git decides with the four probes, and when git cannot answer the file is
// read the way git reads it and the fallback's one line says so. A directory outside any repository,
// or a `.gitignore` that cannot be read or written, is silence — this never fails the save and never
// adds a sentence to the answer. Nothing already in the file is touched; the entry is appended after
// a newline, as bytes.
function ensureStagingIgnored(directory) {
  let decidedWithoutGit = false;
  try {
    const root = repositoryRootOf(directory);
    if (root === "") return;
    const staging = path.join(root, ...STAGING_PATH_SEGMENTS);
    if (directory !== staging && !directory.startsWith(`${staging}${path.sep}`)) return;
    const ignore = path.join(root, ".gitignore");
    let data = null;
    try {
      data = fs.readFileSync(ignore);
    } catch {
      // Unreadable is not unprotected: with nothing to compare, this says nothing.
      if (fs.existsSync(ignore)) return;
    }
    if (data !== null && exceptsStagingDraft(data)) return;
    const byGit = gitIgnoresStaging(root);
    if (byGit === null) decidedWithoutGit = true;
    const protectedDirectory = byGit === null ? carriesStagingEntry(data) : byGit;
    if (protectedDirectory) return;
    const entry = Buffer.from(`${STAGING_ENTRY}\n`, "latin1");
    const newline = data !== null && data.length > 0 && data[data.length - 1] !== 0x0a ? Buffer.from("\n") : Buffer.alloc(0);
    fs.appendFileSync(ignore, Buffer.concat([newline, entry]));
  } catch {
    /* a `.gitignore` that cannot be written is silence, never a failed save */
  } finally {
    // The fallback's one line survives a write that failed, because it decided without git either way.
    if (decidedWithoutGit) process.stderr.write(`${STAGING_FALLBACK_NOTE}\n`);
  }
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

function successText({ file, bytes, kind, model, seed, format, background, alpha, ignored }) {
  const destination = Object.prototype.hasOwnProperty.call(SAVED_DESTINATION, kind) ? SAVED_DESTINATION[kind] : SAVED_DESTINATION.session;
  const mimeType = MIME_FOR_FORMAT[format] ?? MIME_FOR_FORMAT.png;
  const lines = [
    `image_generate · ${model} · ${mimeType} · ${bytes} bytes`,
    `saved: ${file}`,
  ];
  // T14 (S12): a local image reports the seed it used, so the person can ask for the same one again.
  if (Number.isInteger(seed)) lines.push(`seed: ${seed} — the same prompt, size and seed reproduce this image.`);
  if (Array.isArray(ignored) && ignored.length > 0) lines.push(ignoredNotice(ignored, model));
  lines.push(`${SAVED_BASE} ${destination}`);
  // T32 (S30): a requested transparency is answered by the SAVED header, never by the prompt. An
  // `absent` file is still returned — it cost a request — with the warning and its path; a `present`
  // header is the only claim made, and the pixels stay `scripts/asset_report.py`'s to prove.
  if (background === "transparent" && alpha === "absent") lines.push(`${ALPHA_ABSENT_WARNING} The file is at ${file}.`);
  if (background === "transparent" && alpha === "present") lines.push(ALPHA_PRESENT_NOTE);
  return lines.join("\n");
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
// survived when the write landed and the cleanup could not remove it. `login` is the
// opaque routing kind a login failure carries, so the remedy names the login that failed.
function messageFor(kind, detail?, keptFile?, login?) {
  const kept = typeof keptFile === "string" ? keptFile : "";
  const sentence = baseSentence(kind, detail, kept.length > 0, login);
  if (kept.length === 0) return sentence;
  return `${sentence.replace(SAVED_DENIAL, ".")} The file was kept at ${kept}: check it before using it. Nothing is retried.`;
}

function baseSentence(kind, detail, kept, login) {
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
      // The login the resolver named, or the preferred one when it named none: the state this tool
      // reports is always the login it just failed to use.
      return login === FALLBACK_LOGIN
        ? `image generation needs the account login renewed. ${FALLBACK_RELOGIN_HINT}`
        : `image generation needs its image login renewed. ${PREFERRED_RELOGIN_HINT}`;
    // The token exists but does not identify a subscription account, which the resolver
    // reports and the transport cannot send: renewing the login is the fix. This is neither
    // a missing login (nothing was signed out) nor a reason to borrow another account.
    case "no-account":
      return `image generation cannot use the stored token: it carries no subscription account. ${renewalHint(login)} Nothing was sent.`;
    case "auth-failed":
      return `image generation could not resolve the ChatGPT subscription login. ${LOGIN_HINT}`;
    case "rejected":
      return `image generation was rejected. ${renewalHint(login)}`;
    case "refused":
      return "image generation was refused by the backend. Nothing was saved and nothing is retried.";
    case "unavailable":
      return "image generation is unavailable in this build: the image login adapter is missing. Nothing was sent.";
    case "aborted":
      return "image_generate was cancelled before it finished; nothing was saved and nothing is retried.";
    // S20 (a): nothing is configured, so nothing was resolved, opened or sent.
    case "no-provider":
      return NO_PROVIDER;
    // S20 (d): an exhausted quota or a rate limit, told apart from a rejection by the status the
    // provider answered with. Nothing is retried, so the person decides when to ask again.
    case "rate-limited":
      return "image generation hit an exhausted quota or a rate limit at the image provider. Nothing was saved and nothing is retried.";
    // S20 (e): the provider does not know the model stored for it, which the picker can change.
    case "model-unknown":
      return MODEL_UNKNOWN;
    // T14 (S12): the local route's own deadline, so a timeout never claims a login it never read.
    case "local-timeout":
      return Number.isFinite(detail)
        ? `image_generate timed out after ${detail} ms generating locally; nothing was saved and nothing is retried.`
        : "image_generate timed out before the local image finished; nothing was saved and nothing is retried.";
    // The local runtime's own fixed sentences — the request, the installed weights, the one failed
    // attempt — are this package's words and echo nothing the caller sent, so they are the answer.
    case "local-refused":
      return reason.length > 0 ? reason : LOCAL_RUNTIME_MISSING;
    // T15 (S11): the roster's own sentence — status and remedy — is the answer for a provider it
    // refused; it already says nothing was sent and echoes no caller value.
    case "not-ready":
    case "provider-refused":
      return reason.length > 0 ? reason : "image_generate cannot send that model: this build has no image provider for it. Nothing was sent.";
    case "provider-auth":
      return `image generation could not resolve the ${reason} credential in Pi; add that provider's key and retry. Nothing was sent.`;
    case "provider-rejected":
      return `image generation was rejected by the ${reason} image provider; check that provider's credential in Pi. Nothing was saved and nothing is retried.`;
    case "provider-unavailable":
      return "image generation is unavailable in this build: the image provider roster is missing. Nothing was sent.";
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

// What the SELECTED provider ROUTES to, decided once, before anything is opened or sent: `codex` is
// the ChatGPT subscription transport asking for the routing model stored for it (or the transport's
// own default), an external id is that provider with the model stored for it (or its own default),
// and `local:<id>` is the in-process runtime with that installed model. `label` is the
// provider-qualified spelling the answer reports, so one image names exactly what produced it.
function routeFor(provider, block, registry) {
  const store = optionalModule("settings.ts");
  const localId = provider.startsWith(`${LOCAL_PROVIDER}:`) ? provider.slice(LOCAL_PROVIDER.length + 1) : "";
  if (localId.length > 0) {
    return { kind: "local", provider: LOCAL_PROVIDER, localId, providerModel: "", label: `${LOCAL_PROVIDER}:${localId}`, selection: provider };
  }
  const stored = store !== null && typeof store.modelForProvider === "function" ? store.modelForProvider(block, provider) : "";
  const model = stored.length > 0 ? stored : defaultModelFor(provider, registry);
  return {
    kind: provider === SUBSCRIPTION_PROVIDER ? "subscription" : "provider",
    provider,
    providerModel: model,
    label: `${provider}:${model}`,
    selection: provider,
  };
}

// The model a provider uses when nothing is stored for it: the subscription transport's own routing
// default, or that provider's own default — for `openrouter`, the first image model Pi lists.
function defaultModelFor(provider, registry) {
  if (provider === SUBSCRIPTION_PROVIDER) {
    const transport = optionalModule("subscription.ts");
    return transport !== null && typeof transport.RESPONSE_MODEL === "string" ? transport.RESPONSE_MODEL : "";
  }
  const roster = optionalModule("providers/index.ts");
  if (roster === null || typeof roster.defaultModelOf !== "function") return "";
  try {
    return roster.defaultModelOf(provider, registry);
  } catch {
    return "";
  }
}

// One request, read at execution: the schema is the contract, and this is the
// validation that runs BEFORE a directory is opened or a request is sent. There is no provider and
// no model parameter (S16): a call that carries `model` is refused with its own sentence, and the
// refused value is never echoed. `saveDir` is optional/absent or a non-empty string, and an empty one
// is refused rather than treated as "the default". `seed`, `size` and `steps` are optional and belong
// to the local route alone, read by identity against `undefined` so a supplied 0 or 1 is a value; the
// local runtime owns their ranges. A key outside the five is refused too — this tool has no quality,
// count, aspect-ratio or provider control, and silently dropping one would save an image nobody
// asked for.
// A refusal from one of the checks below: the one sentence the answer carries. The narrow literal
// `ok` is what lets the caller continue on the success shape alone.
interface ToolRefusal {
  ok: false;
  message: string;
}

// One validated call, before a provider, a deadline or a directory is touched.
interface RequestedImage {
  ok: true;
  prompt: any;
  saveDir: string;
  background: any;
  outputFormat: any;
  references: any[];
  named: string[];
  seed?: any;
  size?: any;
}

function readRequest(params): RequestedImage | ToolRefusal {
  const input = params !== null && typeof params === "object" ? params : {};
  if (typeof input.prompt !== "string" || input.prompt.trim().length === 0) {
    return { ok: false, message: PROMPT_REQUIRED };
  }
  const characters = [...input.prompt].length;
  if (characters > MAX_PROMPT_CHARACTERS) {
    return { ok: false, message: `image_generate takes at most ${MAX_PROMPT_CHARACTERS} characters in \`prompt\`; this one has ${characters}.` };
  }
  if (input.model !== undefined) return { ok: false, message: MODEL_PARAMETER };
  let saveDir = "";
  if (input.saveDir !== undefined) {
    if (typeof input.saveDir !== "string" || input.saveDir.trim().length === 0) return { ok: false, message: SAVE_DIR_INVALID };
    saveDir = input.saveDir;
  }
  let references = [];
  if (input.referencedImagePaths !== undefined) {
    const list = input.referencedImagePaths;
    const valid = Array.isArray(list) && list.length >= 1 && list.length <= MAX_REFERENCE_IMAGES
      && list.every((entry) => typeof entry === "string" && entry.trim().length > 0);
    if (!valid) return { ok: false, message: REFERENCES_INVALID };
    references = list.slice();
  }
  // T32 (S30): the two options are read by identity against `undefined`, so an omitted one is
  // "use the stored value, then the default" and a named one wins.
  let background;
  if (input.background !== undefined) {
    if (typeof input.background !== "string" || !BACKGROUNDS.has(input.background)) return { ok: false, message: BACKGROUND_INVALID };
    background = input.background;
  }
  let outputFormat;
  if (input.outputFormat !== undefined) {
    if (typeof input.outputFormat !== "string" || !OUTPUT_FORMATS.has(input.outputFormat)) return { ok: false, message: OUTPUT_FORMAT_INVALID };
    outputFormat = input.outputFormat;
  }
  // T14 correction (S12): `seed` and `size` are read by identity against `undefined`, so a supplied 0
  // or 1 is a value and never "absent". Whether the resolved route can apply them is decided once the
  // selection is known (see `executeImageGeneration`); on the local route the runtime validates them
  // against the model's own sizes, and no second copy of those rules lives here. The step count is the
  // catalog's per-model decision, so it is not a parameter at all.
  const local = { seed: input.seed, size: input.size };
  const named = Object.keys(local).filter((key) => local[key] !== undefined);
  const extra = Object.keys(input).filter((key) => !ACCEPTED_PARAMETERS.has(key));
  if (extra.length > 0) return { ok: false, message: UNSUPPORTED_PARAMETERS };
  return { ok: true, prompt: input.prompt, saveDir, background, outputFormat, references, named, ...local };
}

// The same module reach, without the refusal: registration must survive a build that lacks the
// roster or the settings module, and an invocation there answers the no-provider refusal.
function optionalModule(name) {
  try {
    const module = require(`./${name}`);
    if (module !== null && typeof module === "object") return module;
  } catch {
    /* a build without it keeps the subscription value */
  }
  return null;
}

// A seam the request path needs: an absent or half-built adapter is the fixed `unavailable`
// refusal, never a raw TypeError escaping `execute`.
function loadAdapter(name, exported) {
  const adapter = optionalModule(name);
  if (adapter === null || typeof adapter[exported] !== "function") {
    throw new ImageFailure("unavailable", "");
  }
  return adapter;
}

// T26 (S15) / T31 (S31a): which provider this call dispatches through, decided ONCE from Pi's own
// LOCAL readiness reads — never a credential resolution, never a network. The PROJECT document's
// provider is kept while it is still ready or installed, then the GLOBAL document's under the same
// condition, then the first ready external provider in roster order, then the first installed local
// model, then nothing. Persisting a replacement is the caller's next step, so a call refused for
// another reason writes nothing.
// The route this call runs on: which provider, which stored model, and the document the selection
// came from, so a replacement is written back where the dead value was.
interface SelectedRoute {
  ok: true;
  changed: boolean;
  writeTo: string;
  scope: string;
  block: any;
  kind: string;
  provider: string;
  localId?: string;
  providerModel: string;
  label: string;
  selection: string;
}

function selectProvider({ settings, ctx, env, localBinding }): SelectedRoute | ToolRefusal {
  const store = optionalModule("settings.ts");
  const selection = optionalModule("selection.ts");
  if (store === null || selection === null || typeof store.selectedProvider !== "function") {
    return { ok: false, message: NO_PROVIDER };
  }
  let block = {};
  try {
    const stored = store.readImageSettings({ pi: settings.pi, ctx, env });
    if (stored !== null && typeof stored === "object") block = stored;
  } catch {
    block = {};
  }
  // S31a: the two scopes are resolved from the documents that hold them, not from the merged block,
  // because the merge already decided which one wins and cannot say which document to repair.
  let sources = { project: "", global: typeof store.selectedProvider === "function" ? store.selectedProvider(block) : "" };
  if (typeof store.providerSources === "function") {
    try {
      const read = store.providerSources({ ctx, env });
      if (read !== null && typeof read === "object") {
        sources = {
          project: typeof read.project === "string" ? read.project : "",
          global: typeof read.global === "string" ? read.global : "",
        };
      }
    } catch {
      /* a document that cannot be read leaves the merged value as the global one */
    }
  }
  // A host that resolved the block itself (`pi.getSettings()`) and whose documents hold nothing: the
  // merged value it answered is still the stored selection, and the global document is where a
  // replacement for it belongs.
  if (sources.project === "" && sources.global === "" && typeof store.selectedProvider === "function") {
    sources = { project: "", global: store.selectedProvider(block) };
  }
  const registry = ctx !== null && typeof ctx === "object" ? ctx.modelRegistry : undefined;
  const resolved = selection.resolveSelection({
    storedProject: sources.project,
    storedGlobal: sources.global,
    externals: selection.externalReadiness(registry),
    locals: localCandidates({ binding: localBinding, env, modelsRoot: settings.modelsRoot }),
  });
  if (resolved.provider === "") return { ok: false, message: NO_PROVIDER };
  return {
    ok: true,
    changed: resolved.changed === true,
    writeTo: typeof resolved.writeTo === "string" ? resolved.writeTo : "",
    scope: typeof resolved.scope === "string" ? resolved.scope : "none",
    block,
    ...routeFor(resolved.provider, block, registry),
  };
}

// T32 (S30): the effective `background`/`outputFormat`, the stored value used when the call omits the
// parameter and the default only when neither names one. The block a settings read returns is already
// filtered to valid values, so a stored value outside the enum is ignored rather than dispatched.
function effectiveOption({ given, stored, allowed, fallback }) {
  if (given !== undefined) return given;
  if (typeof stored === "string" && allowed.has(stored)) return stored;
  return fallback;
}

// T32 (S30): what THIS route can do with the two options, decided once and before a deadline, a
// directory or a request — so a refusal here spends no quota and writes nothing. The table is the
// roster's own (`capabilitiesFor`), and the sentences are this module's:
// - `transparent` needs a route with native alpha AND png or webp; with jpeg the format is the blocker,
//   on a route without alpha the route is, and each refusal names only the remedy that state reaches;
// - an `outputFormat` a route cannot produce is refused rather than silently relabelled, because the
//   file's extension and MIME are the format its bytes really are and this build converts nothing;
// - `wireFormat`/`wireBackground` are what the wire is actually told, which is nothing on a route whose
//   wire has no such option (google, openrouter, local) and nothing for a `background` nobody named.
// What THIS route can do with the two options, and what the wire is actually told.
interface OutputPlan {
  ok: true;
  background: any;
  format: any;
  choosesFormat: boolean;
  imageReferences: boolean;
  wireFormat: any;
  wireBackground: any;
}

function outputPlan({ route, background, outputFormat, named }): OutputPlan | ToolRefusal {
  const roster = optionalModule("providers/index.ts");
  const capabilities = roster !== null && typeof roster.capabilitiesFor === "function" ? roster.capabilitiesFor(route.provider) : null;
  if (capabilities === null) return { ok: false, message: UNKNOWN_PROVIDER };
  if (background === "transparent") {
    if (outputFormat === "jpeg") return { ok: false, message: TRANSPARENT_JPEG };
    if (capabilities.nativeAlpha !== true) return { ok: false, message: TRANSPARENT_UNSUPPORTED };
  }
  if (!capabilities.formats.includes(outputFormat)) return { ok: false, message: formatUnsupported(outputFormat) };
  return {
    ok: true,
    background,
    format: outputFormat,
    choosesFormat: capabilities.choosesFormat === true,
    imageReferences: capabilities.imageReferences === true,
    wireFormat: capabilities.choosesFormat === true ? outputFormat : "",
    wireBackground: capabilities.wireBackground === true && named === true ? background : "",
  };
}

// The MIME of a reference comes from its own bytes, never from its name: png, jpeg and webp are the
// three formats the backends read, and anything else is not an image this tool will send.
function referenceMime(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return "";
}

// A reference must be an image, not a signature with nothing behind it: the structural checks the output
// side already owns, without its side cap, because a large reference is legitimate input here.
function referenceIssue(bytes, format) {
  if (format !== "png") return formatIssue(bytes, format);
  if (bytes.length < 33) return "shorter than a PNG header";
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString("latin1", 12, 16) !== "IHDR") return "no IHDR header";
  if (bytes.readUInt32BE(16) === 0 || bytes.readUInt32BE(20) === 0) return "no pixels";
  return null;
}

// Reference images are read once, here, after the route is known to accept them and before the
// deadline, the destination or any request: sizes first (so a 50 MiB refusal reads nothing), then the
// bytes, whose REAL length is counted again against the same budget because a file can grow between
// the two reads. Relative paths resolve against the call's cwd, like `saveDir`.
// The reference images this call will send, already read and base64-encoded.
interface LoadedReferences {
  ok: true;
  images: any[];
}

function loadReferences({ io, ctx, paths }): LoadedReferences | ToolRefusal {
  const cwd = ctx !== null && typeof ctx === "object" && typeof ctx.cwd === "string" && ctx.cwd.length > 0 ? ctx.cwd : process.cwd();
  const files = paths.map((entry) => path.resolve(cwd, entry));
  let total = 0;
  for (const file of files) {
    let size;
    try {
      size = io.referenceSize(file);
    } catch {
      return { ok: false, message: REFERENCE_UNREADABLE };
    }
    if (!Number.isInteger(size) || size <= 0) return { ok: false, message: REFERENCE_UNREADABLE };
    total += size;
    if (size > MAX_REFERENCE_BYTES || total > MAX_REFERENCE_TOTAL_BYTES) return { ok: false, message: REFERENCE_TOO_LARGE };
  }
  const images = [];
  let read = 0;
  for (const file of files) {
    let bytes;
    try {
      bytes = io.readReference(file);
    } catch {
      return { ok: false, message: REFERENCE_UNREADABLE };
    }
    if (!Buffer.isBuffer(bytes)) return { ok: false, message: REFERENCE_UNREADABLE };
    read += bytes.length;
    if (bytes.length > MAX_REFERENCE_BYTES || read > MAX_REFERENCE_TOTAL_BYTES) return { ok: false, message: REFERENCE_TOO_LARGE };
    const mimeType = referenceMime(bytes);
    const format = mimeType === "image/png" ? "png" : mimeType === "image/jpeg" ? "jpeg" : mimeType === "image/webp" ? "webp" : "";
    if (format.length === 0) return { ok: false, message: REFERENCE_UNREADABLE };
    if (referenceIssue(bytes, format) !== null) return { ok: false, message: REFERENCE_UNREADABLE };
    images.push({ mimeType, base64: bytes.toString("base64") });
  }
  return { ok: true, images };
}

// S15/S31a: the resolved choice is persisted so it stays until it stops being ready — only when it
// changed, and into the document that held the value it replaced (project replaced -> project, global
// replaced -> global, nothing stored -> global), so a call never rewrites the document it agrees
// with. A failed or refused write never blocks generation: the next call resolves the same provider
// again.
function persistProvider({ settings, ctx, env }, route) {
  if (route.changed !== true) return;
  const store = optionalModule("settings.ts");
  if (store === null || typeof store.writeImageSetting !== "function") return;
  const document = route.writeTo === "project" ? "project" : "global";
  try {
    store.writeImageSetting({ document, key: "provider", value: route.selection, ctx, env });
  } catch {
    /* an untrusted or unwritable document leaves the next call to resolve the same provider again */
  }
}

// The models root the picker installs into: Pi's own agent directory plus one name, the SAME place
// `/image-generation` resolves (`./command.ts` reads it from the agent dir too), so the tool lists exactly
// what that command installed.
function localModelsRoot(env) {
  return path.join(agentDirectory(env), "image-models");
}

// The runtime binding, decided ONCE when the tool registers: an injected one is used as given —
// including `null`, which is how a suite proves the absent-runtime state without installing
// anything — and otherwise this build PROBES whether the native module resolves, beside the package
// or in the copy `/image-generation` installs under Pi's agent directory (T35). Nothing is a
// dependency and nothing is cached across registrations.
function localBindingFor(settings, env) {
  if (Object.prototype.hasOwnProperty.call(settings, "localBinding")) return settings.localBinding;
  const installer = optionalModule("local/runtime-install.ts");
  if (installer === null || typeof installer.resolveBinding !== "function") return null;
  try {
    return installer.resolveBinding({ env });
  } catch {
    return null;
  }
}

// The local candidates the resolution may pick: the runtime binding must really resolve AND the
// model must really be installed, listed through the store's own install listing. A build that
// cannot generate locally offers none, so no selection ever promises an image this build cannot
// produce. Nothing is loaded here beyond the store's own directory read.
function localCandidates({ binding, env, modelsRoot }) {
  const runtime = optionalModule("local/runtime.ts");
  if (runtime === null || typeof runtime.isBinding !== "function" || runtime.isBinding(binding) !== true) {
    return { binding: false, installed: [] };
  }
  const store = optionalModule("local/store.ts");
  const catalog = optionalModule("local/catalog.ts");
  if (store === null || catalog === null) return { binding: true, installed: [] };
  try {
    const root = typeof modelsRoot === "string" && modelsRoot.length > 0 ? modelsRoot : localModelsRoot(env);
    const installed = store.listInstalled(root, catalog.LOCAL_MODELS)
      .map((entry) => ({ id: entry.id, label: entry.label }));
    return { binding: true, installed };
  } catch {
    return { binding: true, installed: [] };
  }
}

// The credential is resolved on INVOCATION and only then, through Pi's own provider
// registry (`./auth.ts`): the `codex-images` login this package registers, or the ChatGPT/Codex
// account login Pi already stores when that one is absent. No chat login, no API key, no
// plan-sharing token and no third provider is ever used: a missing login is a refusal, not a
// reason to change billing.
function defaultResolveAuth(ctx, signal) {
  return loadAdapter("auth.ts", "resolveImageAuth").resolveImageAuth(ctx, signal);
}

// One fixed endpoint and one bounded transport (T2's adapter), with this tool's own
// bound forwarded so the transport refuses first. `fetchImpl` is forwarded only when
// a caller injected one, so this module never reaches the network itself.
function defaultRequestImage(settings, request) {
  const adapter = loadAdapter("subscription.ts", "requestSubscriptionImage");
  const payload = { ...request };
  if (typeof settings.fetchImpl === "function") payload.fetchImpl = settings.fetchImpl;
  return adapter.requestSubscriptionImage(payload);
}

// The opaque routing kind a resolver answer or refusal carries: `preferred`, `fallback` or `both`,
// or nothing when it says nothing. Anything else is not a kind, so it is never printed or compared.
function routingLogin(value) {
  if (value === null || typeof value !== "object") return undefined;
  const login = value.login;
  return login === PREFERRED_LOGIN || login === FALLBACK_LOGIN || login === LOGIN_BOTH ? login : undefined;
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
    if (LOGIN_CODES.has(code)) {
      // `login_required` with no routing kind is the historical "sign in" state: neither login was
      // read, so both remedies are honest. With a kind it means THAT login is present but unusable,
      // which is a renewal of that login and nothing else.
      const login = routingLogin(error);
      throw login === undefined || login === LOGIN_BOTH
        ? new ImageFailure("no-login", "")
        : new ImageFailure("relogin", "", login);
    }
    if (ACCOUNT_CODES.has(code)) throw new ImageFailure("no-account", "", routingLogin(error) ?? PREFERRED_LOGIN);
    if (RELOGIN_CODES.has(code)) throw new ImageFailure("relogin", "", routingLogin(error) ?? PREFERRED_LOGIN);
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
    throw new ImageFailure("no-account", "", routingLogin(value) ?? PREFERRED_LOGIN);
  }
  return { accessToken, accountId, login: routingLogin(value) ?? PREFERRED_LOGIN };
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

// A JPEG's own markers: the start-of-image marker the file must open with, and the end-of-image
// marker it must close with, so a truncated body is never handed on as an image.
function jpegIssue(bytes) {
  if (bytes.length < 4) return "the body is shorter than a JPEG header";
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return "the JPEG start marker is missing";
  if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) return "the JPEG end marker is missing";
  return null;
}

// A WebP's own framing: the RIFF container, the `WEBP` form type, one image-bearing first chunk and a
// declared size the body really holds.
function webpIssue(bytes) {
  if (bytes.length < 16) return "the body is shorter than a WebP header";
  if (bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP") return "the RIFF/WEBP header is missing";
  const type = bytes.toString("latin1", 12, 16);
  if (type !== "VP8 " && type !== "VP8L" && type !== "VP8X") return "the first chunk is not a WebP image chunk";
  if (bytes.readUInt32LE(4) + 8 > bytes.length) return "the RIFF header declares more bytes than the body holds";
  return null;
}

// T32 (S30): the bounded header check of ONE format, never a decode. `null` is a body this tool may
// save as that format; a string is the one sanitized detail the sentence carries.
function formatIssue(bytes, format) {
  if (format === "png") return pngIssue(bytes);
  if (format === "jpeg") return jpegIssue(bytes);
  if (format === "webp") return webpIssue(bytes);
  return "the image header is not one this tool accepts";
}

function notFormatMessage(format, issue) {
  const label = FORMAT_LABEL[format] ?? FORMAT_LABEL.png;
  return `the bytes are not a ${label} this tool accepts: ${issue}`;
}

// The format the route asked for must be the format the bytes ARE when that route chooses the format
// (`choosesFormat`): nothing is converted and nothing is relabelled. A route that cannot choose (a
// local model always writes PNG; google and openrouter answer what they answer) is the one place the
// bytes decide, so the file's extension and MIME are the format it really carries.
function readImageBytes(response, plan) {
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
  const wanted = plan !== null && typeof plan === "object" && OUTPUT_FORMATS.has(plan.format) ? plan.format : DEFAULT_OUTPUT_FORMAT;
  if (plan !== null && typeof plan === "object" && plan.choosesFormat === true) {
    const issue = formatIssue(bytes, wanted);
    if (issue !== null) throw new ImageFailure("indeterminate", notFormatMessage(wanted, issue));
    return { bytes, format: wanted };
  }
  const alpha = optionalModule("alpha.ts");
  const actual = alpha !== null && typeof alpha.formatOf === "function" ? alpha.formatOf(bytes) : "";
  const format = OUTPUT_FORMATS.has(actual) ? actual : wanted;
  const issue = OUTPUT_FORMATS.has(actual) ? formatIssue(bytes, actual) : formatIssue(bytes, wanted);
  if (issue !== null) throw new ImageFailure("indeterminate", notFormatMessage(format, issue));
  return { bytes, format };
}

function classify(error, deadline, login) {
  if (error instanceof ImageFailure) return error;
  if (deadline.signal.aborted) return new ImageFailure(deadline.timedOut() ? "timeout" : "aborted", "");
  const code = failureCode(error);
  const status = failureStatus(error);
  if (code === "cancelled") return new ImageFailure("aborted", "");
  // A rejection is the credential that was sent being refused, so it belongs to THAT login: the
  // sentence renews it and never offers the other one.
  if (AUTH_REJECTED_CODES.has(code) || status === 401 || status === 403) {
    return new ImageFailure("rejected", "", login ?? PREFERRED_LOGIN);
  }
  // S20 (d) and (e): the status the transport mapped, never its body.
  if (code === "rate_limited") return new ImageFailure("rate-limited", "");
  if (code === "model_unknown") return new ImageFailure("model-unknown", "");
  if (BACKEND_REFUSED_CODES.has(code)) return new ImageFailure("refused", "");
  if (code === "missing_auth") return new ImageFailure("no-login", "");
  // No adapter text here: whatever the transport said is its own business.
  return new ImageFailure("indeterminate", "");
}

// ONE deadline for the whole operation, the login included. The inner signal is
// what the adapters receive, so a timeout and a caller's abort are the same
// stopping mechanism. The timer is NOT unref'd: while a call is pending it is what
// keeps the event loop alive, so the deadline can still fire and settle that call
// instead of the loop draining under it and abandoning the promise. `close()` clears
// it on every exit path, so a finished call never holds the process open.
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

// One operation, in the order that never spends quota needlessly: for the subscription, the
// credential then the destination then the reserved storage then the request; for a selected
// provider model, its readiness (read locally from Pi's registry, which exists only now) and then
// the same destination, reservation and dispatch.
async function perform(input) {
  if (input.picked.route.kind === "provider") return performProvider(input);
  if (input.picked.route.kind === "local") return performLocal(input);
  const { settings, io, env, deadline, ctx, picked, state } = input;
  const credentials = await resolveCredentials(settings, ctx, deadline.signal);

  ensureLive(deadline);
  // The destination is composed only now, once every refusal that costs nothing has already
  // happened, because a refused request must leave the file system alone: no generated-images
  // tree and no named directory for a prompt, a model or a login this tool already rejected.
  const claimed = claimDestination({ io, env, ctx, saveDir: picked.saveDir, state, plan: picked.plan });

  ensureLive(deadline);
  const send = typeof settings.requestImage === "function"
    ? settings.requestImage
    : (request) => defaultRequestImage(settings, request);
  try {
    const response = await send({
      prompt: picked.prompt,
      accessToken: credentials.accessToken,
      accountId: credentials.accountId,
      // The routing model stored for the subscription provider, or the transport's own default when
      // the document names none: one spelling reaches the wire.
      ...(picked.route.providerModel.length === 0 ? {} : { model: picked.route.providerModel }),
      // T32 (S30): the Responses `image_generation` tool declaration takes both options, so they are
      // forwarded only when this route's wire really carries them, and `background` only when the call
      // or the settings block named one.
      ...(picked.plan.wireFormat.length === 0 ? {} : { outputFormat: picked.plan.wireFormat }),
      ...(picked.plan.wireBackground.length === 0 ? {} : { background: picked.plan.wireBackground }),
      ...(picked.images.length === 0 ? {} : { images: picked.images }),
      signal: deadline.signal,
      onStage: () => {},
      // The tool's own bound, forwarded so the transport stops at it rather than
      // downloading bytes this tool would refuse. T2's default is 32 MiB.
      limits: { ...TRANSPORT_LIMITS },
    });
    // A timeout or an abort that landed while the body was on its way is never
    // written: nothing is saved unless the caller is still waiting for it.
    ensureLive(deadline);
    const image = keepImage({ io, file: claimed.file, response, state, plan: picked.plan });
    return resultFor({ ...image, kind: claimed.kind, model: picked.route.label, plan: picked.plan, ignored: picked.ignored });
  } catch (error) {
    throw classify(error, deadline, credentials.login);
  }
}

// T15 (S11): the selected provider. Readiness is enforced HERE, per call, because Pi has no registry
// when the tool registers and because a provider can lose its key at any moment. A provider that
// cannot generate is refused with its status sentence — the remedy named, nothing echoed, nothing
// swapped for another provider — and the refusal happens before a directory is opened or a request is
// sent.
async function performProvider(input) {
  const { settings, io, env, deadline, ctx, picked, state } = input;
  const roster = optionalModule("providers/index.ts");
  if (roster === null || typeof roster.readiness !== "function" || typeof roster.generate !== "function") {
    throw new ImageFailure("provider-unavailable", "");
  }
  const registry = ctx !== null && typeof ctx === "object" ? ctx.modelRegistry : undefined;
  const readiness = roster.readiness(picked.route.provider, registry);
  if (readiness === null) throw new ImageFailure("not-ready", UNKNOWN_PROVIDER);
  if (readiness.ready !== true) throw new ImageFailure("not-ready", readiness.message);

  ensureLive(deadline);
  const claimed = claimDestination({ io, env, ctx, saveDir: picked.saveDir, state, plan: picked.plan });
  ensureLive(deadline);
  try {
    const answer = await roster.generate(picked.route.provider, {
      registry,
      // The model stored for this provider, or nothing so the roster uses the provider's own default.
      ...(picked.route.providerModel.length === 0 ? {} : { model: picked.route.providerModel }),
      params: providerParams(picked),
      signal: deadline.signal,
      ...(typeof settings.fetchImpl === "function" ? { fetchImpl: settings.fetchImpl } : {}),
    });
    ensureLive(deadline);
    const image = keepImage({ io, file: claimed.file, response: providerImage(answer), state, plan: picked.plan });
    return resultFor({ ...image, kind: claimed.kind, model: picked.route.label, plan: picked.plan, ignored: picked.ignored });
  } catch (error) {
    throw classifyProvider(error, deadline, picked.route.provider);
  }
}

// T14 (S12): the local route. The request is validated by the runtime BEFORE the destination is
// claimed and before the binding is touched, so a size or a step count that model cannot render
// leaves the file system alone. The destination, the reservation, the PNG check and the
// no-overwrite rule are the ones below this function, shared with both other routes.
async function performLocal(input) {
  const { settings, io, env, deadline, ctx, picked, state, localBinding } = input;
  const runtime = optionalModule("local/runtime.ts");
  if (runtime === null || typeof runtime.readLocalRequest !== "function" || typeof runtime.generateLocal !== "function") {
    throw new ImageFailure("local-refused", LOCAL_RUNTIME_MISSING);
  }
  if (localBinding === null || localBinding === undefined) throw new ImageFailure("local-refused", LOCAL_RUNTIME_MISSING);

  const read = runtime.readLocalRequest({ id: picked.route.localId, prompt: picked.prompt, size: picked.size, seed: picked.seed });
  if (read === null || typeof read !== "object" || read.ok !== true) {
    const message = read !== null && typeof read === "object" && typeof read.message === "string" ? read.message : LOCAL_RUNTIME_MISSING;
    throw new ImageFailure("local-refused", message);
  }

  ensureLive(deadline);
  const claimed = claimDestination({ io, env, ctx, saveDir: picked.saveDir, state, plan: picked.plan });
  ensureLive(deadline);
  try {
    const answer = await runtime.generateLocal({
      binding: localBinding,
      request: read.request,
      modelsRoot: typeof settings.modelsRoot === "string" && settings.modelsRoot.length > 0 ? settings.modelsRoot : localModelsRoot(env),
      signal: deadline.signal,
    });
    ensureLive(deadline);
    const image = keepImage({ io, file: claimed.file, response: { bytes: answer.bytes }, state, plan: picked.plan });
    return resultFor({ ...image, kind: claimed.kind, model: picked.route.label, seed: answer.seed, plan: picked.plan, ignored: picked.ignored });
  } catch (error) {
    throw classifyLocal(error, deadline, runtime);
  }
}

// The runtime's OWN fixed sentences may reach the answer, for the same reason the roster's may: they
// are this package's words and echo nothing a caller sent. A native error never gets here — the
// runtime maps it to `failed` before it is thrown — and any unknown failure stays indeterminate.
const LOCAL_SENTENCE_CODES = new Set([
  "binding_missing",
  "unknown_model",
  "not_installed",
  "prompt",
  "size",
  "steps",
  "seed",
  "request",
  "failed",
]);

function classifyLocal(error, deadline, runtime) {
  if (error instanceof ImageFailure) return error;
  if (deadline.signal.aborted) return new ImageFailure(deadline.timedOut() ? "local-timeout" : "aborted", "");
  const code = failureCode(error);
  if (code === "cancelled") return new ImageFailure("aborted", "");
  if (typeof runtime.LocalRuntimeError === "function" && error instanceof runtime.LocalRuntimeError && LOCAL_SENTENCE_CODES.has(code)) {
    return new ImageFailure("local-refused", error.message);
  }
  return new ImageFailure("indeterminate", "");
}

// T32 (S30): the roster's request parameters, with the two options ONLY where that provider's own
// wire declares them. `google` and `openrouter` advertise neither, so nothing is sent to them: their
// route is opaque and their format is png, which is why the plan refused anything else already.
function providerParams(picked) {
  const params: { prompt: any; outputFormat?: any; background?: any; images?: any } = { prompt: picked.prompt };
  if (picked.plan.wireFormat.length > 0) params.outputFormat = picked.plan.wireFormat;
  if (picked.plan.wireBackground.length > 0) params.background = picked.plan.wireBackground;
  if (picked.images.length > 0) params.images = picked.images;
  return params;
}

// The roster's answer is `{ images: [{ base64, mimeType }] }`. ONE image is what this tool
// publishes, and the bounded per-format header check below still decides whether the bytes are an image
// this tool may return, so a provider's own MIME claim is never trusted.
function providerImage(answer) {
  const images = answer !== null && typeof answer === "object" && Array.isArray(answer.images) ? answer.images : [];
  const first = images[0];
  if (first === null || typeof first !== "object" || typeof first.base64 !== "string" || first.base64.trim().length === 0) {
    throw new ImageFailure("indeterminate", "the image provider returned no image bytes");
  }
  return { bytes: Buffer.from(first.base64, "base64") };
}

// The roster's OWN sentences may reach the answer, because they are this package's fixed words and
// echo nothing the caller sent; an adapter's message, body or URL still may not. That is why the
// discriminator is the roster's error class, not its code alone.
const PROVIDER_SENTENCE_CODES = new Set(["provider_not_ready", "unknown_provider", "unknown_model", "unsupported_parameter", "invalid_parameter", "missing_prompt"]);

function classifyProvider(error, deadline, provider) {
  if (error instanceof ImageFailure) return error;
  if (deadline.signal.aborted) return new ImageFailure(deadline.timedOut() ? "timeout" : "aborted", "");
  const code = failureCode(error);
  if (code === "cancelled") return new ImageFailure("aborted", "");
  const roster = optionalModule("providers/index.ts");
  if (roster !== null && typeof roster.ProviderError === "function" && error instanceof roster.ProviderError) {
    if (PROVIDER_SENTENCE_CODES.has(code)) return new ImageFailure("provider-refused", error.message);
    if (code === "auth_failed") return new ImageFailure("provider-auth", provider);
    if (code === "unavailable") return new ImageFailure("provider-unavailable", "");
  }
  // S20 (d) and (e): the wire's own status-derived codes, before any status is read again.
  if (code === "rate_limited") return new ImageFailure("rate-limited", "");
  if (code === "model_unknown") return new ImageFailure("model-unknown", "");
  const status = failureStatus(error);
  if (AUTH_REJECTED_CODES.has(code) || status === 401 || status === 403) return new ImageFailure("provider-rejected", provider);
  if (BACKEND_REFUSED_CODES.has(code)) return new ImageFailure("refused", "");
  // No adapter text here: whatever the image wire said is its own business.
  return new ImageFailure("indeterminate", "");
}

// The destination and the exclusive reservation, claimed the same way by both routes, so the
// per-call directory, the session scope and the no-overwrite rule stay ONE piece of behaviour.
function claimDestination({ io, env, ctx, saveDir, state, plan }) {
  const destination = destinationFor({ ctx, env, saveDir });
  // T32 (S30): the reserved name carries the extension of the format this call will hold — the one it
  // asked for, or `png` when the route decides from the bytes — so the placeholder and the saved
  // original never disagree about the format.
  const format = plan !== null && typeof plan === "object" && OUTPUT_FORMATS.has(plan.format) ? plan.format : DEFAULT_OUTPUT_FORMAT;
  // mkdir is as much a storage step as the reservation: a directory that cannot be created (a
  // permission refusal, a file in the way, no space) is the sanitized `storage` refusal BEFORE
  // the request — never a raw error escaping `execute`, and never a silent fallback to another
  // directory than the one this call resolved.
  storageStep("before-send", () => io.ensureDir(destination.dir));
  // S5: the directory exists only now, and it is the drafts directory this tool may be asked to
  // save into, so the repository's own ignore entry is ensured here — before the image exists.
  ensureStagingIgnored(destination.dir);
  const file = path.join(destination.dir, imageFileName(format));
  // The reservation is exclusive (`wx`): a generated name already taken is refused, never
  // overwritten. `state.file` is set only AFTER it lands, so the cleanup can never remove a file
  // this call did not create.
  storageStep("before-send", () => io.reserve(file, RESERVE_BYTES));
  state.file = file;
  return { file, kind: destination.kind };
}

// The write is the same on both routes: the image is already generated here, so a write that
// fails is its own truthful storage refusal — one request was made, and the sentence does not
// claim otherwise. From the moment it lands, the answer must never deny it. The bytes decide the
// format where the route could not (`plan.choosesFormat` is false) and must match it where the call
// asked for one, so what is written is what the file claims to be.
function keepImage({ io, file, response, state, plan }) {
  const image = readImageBytes(response, plan);
  const planned = plan !== null && typeof plan === "object" && OUTPUT_FORMATS.has(plan.format) ? plan.format : DEFAULT_OUTPUT_FORMAT;
  let target = file;
  // A route that cannot choose its format answered one this call did not ask for: the placeholder is
  // removed and a fresh exclusive name with the REAL extension is taken, so the saved file's
  // extension, its MIME and its bytes agree instead of a png name holding webp bytes.
  if (image.format !== planned) {
    storageStep("after-send", () => io.removeFile(file));
    state.file = null;
    target = storageStep("after-send", () => {
      const next = path.join(path.dirname(file), imageFileName(image.format));
      io.reserve(next, RESERVE_BYTES);
      return next;
    });
    state.file = target;
  }
  storageStep("after-send", () => io.write(target, image.bytes));
  state.written = true;
  const size = storageStep("after-send", () => io.size(target));
  if (size !== image.bytes.length) {
    throw new ImageFailure("indeterminate", `the saved file holds ${size} bytes, not the ${image.bytes.length} the backend returned`);
  }
  state.kept = true;
  return { ...image, file: target };
}

// T32 (S30): the header read of the SAVED bytes, through `./alpha.ts`. It is required lazily like
// every other adapter, and anything it cannot answer is `unverified` — never a claim of transparency
// this tool did not measure.
function alphaReading(bytes) {
  const alpha = optionalModule("alpha.ts");
  if (alpha === null || typeof alpha.alphaOf !== "function") return "unverified";
  try {
    const value = alpha.alphaOf(bytes);
    return ALPHA_STATES.has(value) ? value : "unverified";
  } catch {
    return "unverified";
  }
}

// Everything one successful answer is built from: the file it saved, the route's own label and the
// planned options. `seed` and `ignored` are present only where a route can apply them.
interface ImageResultInput {
  file: any;
  bytes: any;
  format: any;
  kind: any;
  model: any;
  plan: any;
  ignored: any;
  seed?: any;
}

function resultFor({ file, bytes, format, kind, model, seed, plan, ignored }: ImageResultInput) {
  const mimeType = MIME_FOR_FORMAT[format] ?? MIME_FOR_FORMAT.png;
  const background = plan !== null && typeof plan === "object" ? plan.background : DEFAULT_BACKGROUND;
  const alpha = alphaReading(bytes);
  const details: {
    path: any;
    mimeType: any;
    model: any;
    bytes: any;
    background: any;
    outputFormat: any;
    alpha: any;
    seed?: any;
    ignored?: any;
  } = { path: file, mimeType, model, bytes: bytes.length, background, outputFormat: format, alpha };
  if (Number.isInteger(seed)) details.seed = seed;
  if (Array.isArray(ignored) && ignored.length > 0) details.ignored = ignored.slice();
  return {
    content: [
      { type: "text", text: successText({ file, bytes: bytes.length, kind, model, seed, format, background, alpha, ignored }) },
      { type: "image", data: bytes.toString("base64"), mimeType },
    ],
    details,
  };
}

async function executeImageGeneration(input) {
  const picked = readRequest(input.params);
  if (picked.ok !== true) return failure(picked.message);
  if (input.signal !== null && input.signal !== undefined && input.signal.aborted) {
    return failure(messageFor("aborted"));
  }

  // S15/S16: the provider is resolved ONCE, here, before any deadline, directory or request, from
  // Pi's own local readiness reads. Nothing was opened or sent yet, so the no-provider refusal costs
  // nothing and leaves the file system alone.
  const route = selectProvider(input);
  if (route.ok !== true) return failure(route.message);
  // S12/S16: `seed` and `size` belong to the local route alone, and the route is known only now. A
  // route that cannot apply them still generates: it says so in the answer instead of stopping work
  // that was already asked for.
  const ignored = route.kind === "local" ? [] : picked.named.slice();
  // T32 (S30): the two options are resolved the same way — the parameter, then the stored value, then
  // the default — and checked against what this route can really do BEFORE the deadline, the
  // directory and the request, so a refused transparency or format costs nothing and writes nothing.
  const stored = route.block !== null && typeof route.block === "object" ? route.block : {};
  const background = effectiveOption({ given: picked.background, stored: stored.background, allowed: BACKGROUNDS, fallback: DEFAULT_BACKGROUND });
  const outputFormat = effectiveOption({ given: picked.outputFormat, stored: stored.outputFormat, allowed: OUTPUT_FORMATS, fallback: DEFAULT_OUTPUT_FORMAT });
  const namedBackground = picked.background !== undefined || BACKGROUNDS.has(stored.background);
  const plan = outputPlan({ route, background, outputFormat, named: namedBackground });
  if (plan.ok !== true) return failure(plan.message);
  // A route that cannot read an image refuses the call rather than generating without it.
  let images = [];
  if (picked.references.length > 0) {
    if (plan.imageReferences !== true) return failure(REFERENCES_UNSUPPORTED);
    const loaded = loadReferences({ io: input.io, ctx: input.ctx, paths: picked.references });
    if (loaded.ok !== true) return failure(loaded.message);
    images = loaded.images;
  }
  // S15: only a request this tool is really going to run persists the resolved provider.
  persistProvider(input, route);

  // A local generation runs on the machine's own CPU, so it gets the local bound; the network routes
  // keep the one deadline that covers their login. Either way ONE deadline covers the whole call.
  const routeDeadlineMs = route.kind === "local" ? LOCAL_DEADLINE_MS : input.deadlineMs;
  const deadline = openDeadline(routeDeadlineMs, input.signal);
  const state = { file: null, written: false, kept: false };
  let stopped = null;
  let saved = null;
  let failed = null;
  // Everything after `openDeadline` sits inside this `try`, so no path that starts a call — an
  // early throw, a returned answer or a failure — can leave the deadline (and, with it, the timer
  // that now keeps the loop alive) open.
  try {
    stopped = deadlineStopped(deadline);
    const operation = perform({ ...input, picked: { ...picked, route, plan, ignored, images }, deadline, state });
    operation.catch(() => {});
    saved = await Promise.race([operation, stopped.promise]);
  } catch (error) {
    failed = error instanceof ImageFailure ? error : new ImageFailure("indeterminate", "");
  } finally {
    if (stopped !== null) stopped.close();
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
  const detail = failed.kind === "timeout" ? input.deadlineMs : failed.kind === "local-timeout" ? routeDeadlineMs : failed.message;
  return failure(messageFor(failed.kind, detail, survivor, failed.login));
}

function createImageGenerateTool(options) {
  const settings = options !== null && typeof options === "object" ? options : {};
  const io = settings.io !== null && typeof settings.io === "object" ? { ...IO, ...settings.io } : IO;
  const env = settings.env !== null && typeof settings.env === "object" ? settings.env : process.env;
  const deadlineMs = Number.isFinite(settings.deadlineMs) && settings.deadlineMs > 0 ? settings.deadlineMs : DEFAULT_DEADLINE_MS;
  // T26 (S16): the schema is fixed for the life of this registration and holds no provider and no
  // model, so there is nothing to compose here. T14's ONE registration-time question remains: does
  // the local runtime binding resolve? That is a `require` in a `try`, never a network or a model
  // read, and it is what lets the resolution offer an installed local model at all.
  const localBinding = localBindingFor(settings, env);
  return {
    name: TOOL_NAME,
    label: TOOL_LABEL,
    description: DESCRIPTION,
    parameters: parametersFor(),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      return executeImageGeneration({ settings, io, env, deadlineMs, params, signal, ctx, localBinding });
    },
  };
}

// One call, one tool: no switch, no hook and no second registration.
function registerImageGenerateTool(pi, options) {
  if (pi === null || typeof pi !== "object" || typeof pi.registerTool !== "function") return false;
  const base = options !== null && typeof options === "object" ? options : {};
  try {
    // Pi itself is handed on so the settings read can use its own merged view when it offers one.
    pi.registerTool(createImageGenerateTool({ ...base, pi }));
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  createImageGenerateTool,
  registerImageGenerateTool,
};
