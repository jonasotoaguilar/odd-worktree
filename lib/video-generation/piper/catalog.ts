'use strict';
// T13 (S12 — video-generation): the digest-pinned catalog of the local piper install.
//
// What this module is: DATA plus pure checks, and nothing else. It reads no file, reaches no
// network and asks no question. S12 says the local voice is installed by the command, so every
// thing that install is allowed to fetch is named here, by platform for the binary archive and by
// voice for the model and its config, and every row states the things a confirmation owes and a
// digest check needs:
//
// - `sizeBytes` is the EXACT byte length of that file. Where the publisher states it, it is the
//   `size` its own metadata reports; where the publisher states none (GitHub release assets), it is
//   the length this project measured on the download it inspected. Either way it is a byte count,
//   never a figure rounded here, because `./download.ts` bounds a transfer by it and `./store.ts`
//   requires the file on disk to match it exactly. A rounded number is refused as invalid.
// - `sha256` is that same file's SHA-256, lowercase hex, and `digestSource` says WHERE it came from:
//     * `'published'` — the publisher states it: `lfs.oid` on a Hugging Face LFS object (a real
//       SHA-256), `digest` on a GitHub release asset.
//     * `'measured'` — the publisher states none, so this project computed it ONCE from a download
//       of that exact URL and inspected the bytes. Such a row also carries the date it was measured
//       in `measuredOn` ("YYYY-MM-DD") and the exact `source` URL it was measured from, and the
//       confirmation `./install.ts` prints says the digest was measured here, NOT published by the
//       publisher. A digest we measured is never called published, here or anywhere else.
//   A row that states no digest is not written here at all, and `./install.ts` refuses such a row
//   instead of installing it (S12: every entry is digest-pinned).
// - `licence` is the licence the file ships under, the one thing a person needs before installing.
// - `source` is the `https:` URL that serves that exact file, and `redirectHosts` are the EXACT
//   hostnames that URL is allowed to redirect to — never a wildcard, never more than the two hops
//   `./download.ts` follows. GitHub release assets redirect to GitHub's own asset hosts, the Hugging
//   Face Hub to the LFS hosts its published `meta.json` names (the same list
//   `lib/image-generation/local/download.ts` already copies), so a hop is pinned by a hostname the
//   operator itself publishes.
//
// A binary row names the `asset` it downloads, its `format` (a gzip tar, or the zip only Windows
// gets), `requiredMembers` — the files that must EXIST after extraction for the install to count —
// the `binary` it installs as, and the exclusions it drops. `requiredMembers` is NOT the extraction
// list: `./install.ts` unpacks every permitted member under `piper/` that is not excluded, because
// the archive's own data tree is the publisher's and cannot be enumerated here. The member rules, as
// data and as checks:
//
// 1. A member NAME is judged by its STRUCTURE, never by a character allowlist: a non-empty string,
//    with no NUL or other control character, no backslash, no absolute path, and no `.` or `..`
//    segment after splitting on `/`. A `.` segment is REFUSED, not normalized away, so the name the
//    archive states is the name the install acts on. Everything else is accepted, because the data
//    tree legitimately holds `!`, `+`, `~`, spaces and accents (espeak-ng ships
//    `piper/espeak-ng-data/voices/!v/robosoft2`); and every member must start with `piper/`. A
//    member outside that prefix, an absolute path, a backslash path or an escaping one is refused by
//    `./install.ts` with ONE fixed sentence naming the archive.
// 2. Only three member types are accepted from a tar: a directory, a regular file, and a RELATIVE
//    symbolic link whose target, resolved against the link's own directory, is another member of the
//    SAME archive and still under `piper/`. An absolute link, a link to a non-member, a hard link, a
//    device, a fifo and any other type are refused with ONE fixed sentence. A zip cannot carry a
//    link this install can trust, so a zip entry with a link's file type is refused as well.
// 3. EXCLUSIONS, below, are dropped from the set without failing the install: `piper/pkgconfig/**`
//    and any `*.dSYM/**` tree. They are declared here so the exclusion is data, not a surprise, and
//    `./install.ts` never even asks the extraction for an excluded member.
// 4. The extracted executable is made runnable EXPLICITLY: on linux and macOS it is set to mode
//    0755, because an extraction that does not preserve modes must still produce a runnable binary,
//    and on Windows there is no mode to set — the name `piper.exe` is what runs. In both cases
//    `piper/espeak-ng-data/` lands beside it, because the binary looks for it in its own directory.
//
// WHAT THE REAL ARCHIVES HOLD (counted from the real files, which is why `requiredMembers` can be a
// short list while extraction takes everything):
// - `piper_linux_x86_64.tar.gz` and its arm siblings: 406 members = 362 regular files + 39
//   directories + 5 symlinks, every one under `piper/`, with no absolute path, no `..`, no
//   backslash and no hard link. `piper/espeak-ng-data/**` accounts for most of the regular files
//   (its dictionaries, voices and `phondata`); the five symlinks are the three versioned library
//   pairs. `piper/pkgconfig/**` is present and excluded.
// - `piper_windows_amd64.zip`: 363 entries, all under `piper/`, no symlink, `.dll` libraries and
//   `piper.exe`; `piper/pkgconfig/**` is present and excluded.
// A required data-tree member is declared as the directory itself, `piper/espeak-ng-data/`, and a
// trailing separator is read as that directory in both the declared list and the archive listing.
//
// THE PLATFORM KEYS ARE DATA, and they are the pairs a host maps onto:
//
//   process.platform / process.arch   key
//   linux            / x64            linux-x64
//   linux            / arm            linux-armv7l
//   linux            / arm64          linux-arm64
//   darwin           / x64            darwin-x64      (no row: see below)
//   darwin           / arm64          darwin-arm64    (no row: see below)
//   win32            / x64            win32-x64
//
// Any other pair (win32/arm64 among them) maps to nothing and is refused by the existing platform
// sentence. `darwin-x64` and `darwin-arm64` are KNOWN keys with NO row on purpose: the publisher's
// two macOS archives hold no `.dylib` at all — only `piper/piper`, `piper/piper_phonemize`,
// `piper/espeak-ng`, `piper/libtashkeel_model.ort`, `piper/espeak-ng-data/**`, `piper/pkgconfig/**`
// and a `libonnxruntime.1.14.1.dylib.dSYM/**` debug-symbol tree of a library that is not shipped —
// while the `piper` binary's load commands ask dyld for `@rpath/libespeak-ng.1.dylib`,
// `@rpath/libonnxruntime.1.14.1.dylib` and `@rpath/libpiper_phonemize.1.dylib`. An install would
// produce a binary dyld cannot start, so a macOS host is told exactly that in its own sentence and
// the local voice stays unavailable there instead of being called unsupported.
//
// ON THE LINUX DISTRO SPREAD: the bundled executable needs glibc, not a distribution. `readelf` on
// the real `piper/piper` reports `GLIBC_2.17` as its highest required symbol version and needs
// `libespeak-ng.so.1`, `libpiper_phonemize.so.1`, `libonnxruntime.so.1.14.1`, `libpthread.so.0`,
// `libm.so.6` and `libc.so.6` with `RUNPATH $ORIGIN`, so the libraries it loads come from its own
// directory: no distro package, and no X, alsa or pulse library, is involved. Every glibc distro
// from RHEL 7 / Ubuntu 14 on works; Alpine (musl) does not, and `./install.ts` refuses there with
// the C-library sentence BEFORE a download. The linux archives carry 8 `.so` members including the
// three symlinked pairs, which is why the required list, the whole-set extraction and the
// relative-link rule below are what make them installable rather than a single expected file.
//
// THE MEASURED FACTS, and how they were obtained (2026-12-05, curl + sha256sum against the URLs
// below; `api.github.com/repos/rhasspy/piper/releases` returns `digest: null` on all six assets of
// release `2023.11.14-2`, and the Hub states `lfs.oid` only for a voice's `.onnx`, not its
// `.onnx.json`, which is a git SHA-1). Re-deriving them means downloading the real files again:
// nothing here is invented, and the date is the date of that inspection.

const { WorkspaceError } = require('../errors.ts');

// The platforms piper installs on, and the keys of `CATALOG.binaries`. A pair outside this list is
// refused by name.
const PLATFORMS = Object.freeze(['linux-x64', 'linux-armv7l', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64']);

// The `process.platform` + `process.arch` pair of each key, and nothing else.
const PLATFORM_PAIRS = Object.freeze({
  'linux-x64': Object.freeze(['linux', 'x64']),
  'linux-armv7l': Object.freeze(['linux', 'arm']),
  'linux-arm64': Object.freeze(['linux', 'arm64']),
  'darwin-x64': Object.freeze(['darwin', 'x64']),
  'darwin-arm64': Object.freeze(['darwin', 'arm64']),
  'win32-x64': Object.freeze(['win32', 'x64']),
});

// ONE fixed sentence per refusal. Nothing is formatted into these but the platform and the field the
// validator names, so a caller can state the same sentence its test states.
const MESSAGES = Object.freeze({
  platform_unsupported: 'Unsupported platform: piper installs only on linux-x64, linux-armv7l, linux-arm64, darwin-x64, darwin-arm64 and win32-x64.',
  binary_unpinned: 'No piper binary is pinned for that platform, so nothing was downloaded.',
  binary_macos_libraries_missing: 'The publisher\'s macOS piper archive ships no libraries, so no macOS binary is pinned and nothing was downloaded; the local voice stays unavailable on macOS.',
  voice_unknown: 'The piper catalog has no voice with that id.',
  file_unknown: 'The piper catalog names no such file, so nothing was downloaded.',
  entry_invalid: 'Refused: a catalog row is incomplete, so nothing was downloaded.',
});

function fail(code) {
  throw new WorkspaceError(code, MESSAGES[code]);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

// One path segment a catalog row may install under: letters, digits, dots, dashes and underscores.
// `.` and `..` satisfy the character class and are the two segments that leave the directory, so
// they are refused here as well.
function isSafeSegment(value) {
  return typeof value === 'string'
    && /^[A-Za-z0-9._-]+$/.test(value)
    && value !== '.'
    && value !== '..';
}

// One archive member NAME judged by structure: under `piper/`, no absolute path, no backslash, no
// control character, and no `.` or `..` segment. The publisher's charset (`!`, `+`, spaces,
// accents) is accepted as it is, because the data tree's names are not ours to enumerate. The
// archive's single top-level `piper/` directory is the one member whose name is `piper/` itself.
function isSafeMember(value) {
  if (typeof value !== 'string' || value === '') return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  if (value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false;
  if (!value.startsWith('piper/')) return false;
  const segments = value.split('/');
  if (segments.some((segment) => segment === '.' || segment === '..')) return false;
  return true;
}

// The declared REQUIRED members of one archive: a non-empty list of members, each under `piper/`.
function isRequiredMemberList(value) {
  if (!Array.isArray(value) || value.length === 0) return false;
  return value.every(isSafeMember);
}

function isDigest(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

// Where a row's digest came from. A measured digest is ours; a published one is the publisher's.
function isDigestSource(value) {
  return value === 'published' || value === 'measured';
}

// A measurement date, "YYYY-MM-DD", and a real calendar day.
function isIsoDate(value) {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === value;
}

function isByteCount(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function isHttpsUrl(value) {
  if (!isNonblankString(value)) return false;
  let parsed = null;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return parsed.protocol === 'https:' && parsed.hostname !== '';
}

// The exact hostnames a redirect may reach: lowercase, no wildcard, no port, no path. An empty list
// is allowed and means this row's source is never allowed to redirect anywhere.
function isHostList(value) {
  if (!Array.isArray(value)) return false;
  return value.every((host) => typeof host === 'string'
    && host !== ''
    && host === host.trim().toLowerCase()
    && /^[a-z0-9.-]+$/.test(host));
}

// The archive format a row names: a gzip tar read by `tar`, or the zip only Windows gets and
// `./install.ts` reads with `zlib`.
function isArchiveFormat(value) {
  return value === 'tar.gz' || value === 'zip';
}

// --- the shipped catalog ---------------------------------------------------------------------
//
// The date every measured row below was measured on, and the two publishers of this install.
const MEASURED_ON = '2026-12-05';
const PIPER_RELEASE = '2023.11.14-2';
const PIPER_RELEASE_BASE = `https://github.com/rhasspy/piper/releases/download/${PIPER_RELEASE}`;
const VOICES_BASE = 'https://huggingface.co/rhasspy/piper-voices/resolve/main';

// The exact hosts a hop of each publisher may reach. `objects.githubusercontent.com` and
// `release-assets.githubusercontent.com` are GitHub's own release-asset hosts; the Hugging Face
// hosts are the `lfsDomains` of the Hub's published `.well-known/meta.json`, the list the image
// slice already carries.
const GITHUB_ASSET_HOSTS = Object.freeze(['objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
const HUB_ASSET_HOSTS = Object.freeze([
  'cdn-lfs.hf.co',
  'cdn-lfs-us-1.hf.co',
  'cdn-lfs-eu-1.hf.co',
  'transfer.xethub.hf.co',
  'transfer.xethub-eu.hf.co',
]);

// The members that must EXIST after extraction for a linux install to count: the executable, the
// phonemizer, the versioned shared libraries, the tashkeel model and the data tree the executable
// reads from its own directory. The data tree is named as the directory itself (`piper/espeak-ng-data/`,
// a trailing separator reads as that directory), because its hundreds of files are the publisher's
// and are installed by the extraction rule rather than declared one by one. The archive's five
// relative symlinks are installed members but not required ones.
const LINUX_PIPER_REQUIRED = Object.freeze([
  'piper/piper',
  'piper/espeak-ng',
  'piper/piper_phonemize',
  'piper/libonnxruntime.so.1.14.1',
  'piper/libespeak-ng.so.1.52.0.1',
  'piper/libpiper_phonemize.so.1.2.0',
  'piper/libtashkeel_model.ort',
  'piper/espeak-ng-data/',
]);

// The members that must exist after a Windows install. Its shared libraries are `.dll`, its
// executable is `piper.exe`, and it carries no symlink of any kind.
const WINDOWS_PIPER_REQUIRED = Object.freeze([
  'piper/piper.exe',
  'piper/espeak-ng.dll',
  'piper/onnxruntime.dll',
  'piper/onnxruntime_providers_shared.dll',
  'piper/piper_phonemize.dll',
  'piper/libtashkeel_model.ort',
  'piper/espeak-ng-data/',
]);

// The parts of an archive this install drops without failing. Stated here so the exclusion is
// data: `./install.ts` reads this list and never extracts or unpacks a member it excludes.
const EXCLUSIONS = Object.freeze([
  Object.freeze({ type: 'prefix', value: 'piper/pkgconfig' }),
  Object.freeze({ type: 'segment-suffix', value: '.dSYM' }),
]);

// One measured binary row, with every field it states spelled out. `asset` is the file the release
// serves, `format` how it is packed, `requiredMembers` what must exist after extraction, `binary` the
// name it installs as.
function measuredBinaryRow(options) {
  const { platform, asset, sizeBytes, sha256, requiredMembers, binary, format } = options;
  return Object.freeze({
    platform,
    asset,
    format,
    requiredMembers,
    binary,
    licence: 'MIT',
    sizeBytes,
    sha256,
    digestSource: 'measured',
    measuredOn: MEASURED_ON,
    source: `${PIPER_RELEASE_BASE}/${asset}`,
    redirectHosts: GITHUB_ASSET_HOSTS,
  });
}

const BINARY_ARCHIVES = Object.freeze({
  'linux-x64': Object.freeze([
    measuredBinaryRow({
      platform: 'linux-x64',
      asset: 'piper_linux_x86_64.tar.gz',
      format: 'tar.gz',
      binary: 'piper',
      requiredMembers: LINUX_PIPER_REQUIRED,
      sizeBytes: 26460462,
      sha256: 'a50cb45f355b7af1f6d758c1b360717877ba0a398cc8cbe6d2a7a3a26e225992',
    }),
  ]),
  'linux-armv7l': Object.freeze([
    measuredBinaryRow({
      platform: 'linux-armv7l',
      asset: 'piper_linux_armv7l.tar.gz',
      format: 'tar.gz',
      binary: 'piper',
      requiredMembers: LINUX_PIPER_REQUIRED,
      sizeBytes: 25445955,
      sha256: 'c6946fcd57c705ed1d4666ea880f80ba0bbbd14de62ecbdd13460baf3bac8e37',
    }),
  ]),
  'linux-arm64': Object.freeze([
    measuredBinaryRow({
      platform: 'linux-arm64',
      asset: 'piper_linux_aarch64.tar.gz',
      format: 'tar.gz',
      binary: 'piper',
      requiredMembers: LINUX_PIPER_REQUIRED,
      sizeBytes: 26004717,
      sha256: 'fea0fd2d87c54dbc7078d0f878289f404bd4d6eea6e7444a77835d1537ab88eb',
    }),
  ]),
  // No rows: the publisher's macOS archives ship no library to load (see the header). The keys stay
  // so a macOS host is told that, rather than "unsupported platform".
  'darwin-x64': Object.freeze([]),
  'darwin-arm64': Object.freeze([]),
  'win32-x64': Object.freeze([
    measuredBinaryRow({
      platform: 'win32-x64',
      asset: 'piper_windows_amd64.zip',
      format: 'zip',
      binary: 'piper.exe',
      requiredMembers: WINDOWS_PIPER_REQUIRED,
      sizeBytes: 22477236,
      sha256: 'f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea',
    }),
  ]),
});

// One voice file row: the same fields, with the kind of file this is.
function voiceFile(kind, name, sizeBytes, sha256, digestSource, source) {
  const row: {
    kind: any;
    name: any;
    sizeBytes: any;
    sha256: any;
    digestSource: any;
    source: any;
    redirectHosts: any;
    measuredOn?: any;
  } = {
    kind,
    name,
    sizeBytes,
    sha256,
    digestSource,
    source,
    redirectHosts: HUB_ASSET_HOSTS,
  };
  if (digestSource === 'measured') row.measuredOn = MEASURED_ON;
  return Object.freeze(row);
}

// What each voice's two files state: size, SHA-256 and where that digest came from, in the shape
// `[sizeBytes, sha256, digestSource]`. The model object is an LFS object, so the Hub states its
// SHA-256; the config is not, so its digest is the one measured here.
const VOICE_FILE_FACTS = Object.freeze({
  'es_AR-daniela-high': Object.freeze({
    model: Object.freeze([114199011, '7ceb1fc0dab349418c5b54a639ae9ee595212d7c9ea422220d8419163d5cc985', 'published']),
    config: Object.freeze([7248, 'aedbf69647e1d754c62ecf8e0366ca5f16af3e768e3c6b5329af6eb6bde3852b', 'measured']),
  }),
  'en_US-lessac-medium': Object.freeze({
    model: Object.freeze([63201294, '5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f', 'published']),
    config: Object.freeze([4885, 'efe19c417bed055f2d69908248c6ba650fa135bc868b0e6abb3da181dab690a0', 'measured']),
  }),
  'en_US-amy-medium': Object.freeze({
    model: Object.freeze([63221984, 'cf9ccdec59f05adee47173f6fb4d89e8b0c5f30c178748d2572fe4efd1d2724c', 'published']),
    config: Object.freeze([6289, '27490c2197e3e7b566b051fc0b1dae21200e72b44c209731419effdbbe0789e5', 'measured']),
  }),
});

// One voice: its id, the label and language a person picks it by, its licence and its two files.
function voiceRow(id, label, language, dirPath) {
  const facts = VOICE_FILE_FACTS[id];
  const base = `${VOICES_BASE}/${dirPath}/${id}`;
  return Object.freeze({
    id,
    label,
    language,
    licence: 'MIT',
    files: Object.freeze([
      voiceFile('model', `${id}.onnx`, facts.model[0], facts.model[1], facts.model[2], `${base}.onnx`),
      voiceFile('config', `${id}.onnx.json`, facts.config[0], facts.config[1], facts.config[2], `${base}.onnx.json`),
    ]),
  });
}

const VOICES = Object.freeze([
  voiceRow('es_AR-daniela-high', 'Daniela (high, es_AR)', 'es_AR', 'es/es_AR/daniela/high'),
  voiceRow('en_US-lessac-medium', 'Lessac (medium, en_US)', 'en_US', 'en/en_US/lessac/medium'),
  voiceRow('en_US-amy-medium', 'Amy (medium, en_US)', 'en_US', 'en/en_US/amy/medium'),
]);

const CATALOG = Object.freeze({ binaries: BINARY_ARCHIVES, voices: VOICES });

// --- platform keys ---------------------------------------------------------------------------

// The catalog key of one host, or `null` when the host is not a pair this catalog ships for.
function platformKeyFor(platformName, arch) {
  const pair = `${platformName}-${arch}`;
  for (const key of PLATFORMS) {
    const [name, keyArch] = PLATFORM_PAIRS[key];
    if (pair === `${name}-${keyArch}`) return key;
  }
  return null;
}

function currentPlatform() {
  return platformKeyFor(process.platform, process.arch);
}

// A supported platform, or the one fixed refusal. Every entry point that reads a platform key goes
// through here, so an unsupported host is refused before a path or a request exists.
function platformOf(platform) {
  if (typeof platform !== 'string' || !PLATFORMS.includes(platform)) fail('platform_unsupported');
  return platform;
}

// --- members ---------------------------------------------------------------------------------

// A member name as the archive spells it, with trailing separators removed: the form the member
// set and the extracted tree are both read in.
function memberNameOf(value) {
  return typeof value === 'string' ? value.replace(/\/+$/, '') : '';
}

// Whether the catalog drops this member: a declared prefix, or a path segment ending in a declared
// suffix (a `*.dSYM` tree and everything under it).
function isExcluded(value) {
  const name = memberNameOf(value);
  if (name === '') return false;
  for (const rule of EXCLUSIONS) {
    if (rule.type === 'prefix') {
      if (name === rule.value || name.startsWith(`${rule.value}/`)) return true;
    } else if (rule.type === 'segment-suffix') {
      if (name.split('/').some((segment) => segment.endsWith(rule.value))) return true;
    }
  }
  return false;
}

// --- rows ------------------------------------------------------------------------------------

function binaryLists(catalog) {
  const binaries = isPlainObject(catalog) && isPlainObject(catalog.binaries) ? catalog.binaries : {};
  return binaries;
}

function voiceList(catalog) {
  const voices = isPlainObject(catalog) && Array.isArray(catalog.voices) ? catalog.voices : [];
  return voices;
}

// The pinned archive row for one platform, or the fixed refusal that platform deserves: an
// unsupported one, a macOS one the publisher cannot serve, and an ordinary platform with no pin.
function binaryEntryOf(platform, catalog) {
  const key = platformOf(platform);
  const rows = binaryLists(catalog)[key];
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (isPlainObject(row) && row.platform === key) return row;
    }
  }
  if (key === 'darwin-x64' || key === 'darwin-arm64') return fail('binary_macos_libraries_missing');
  return fail('binary_unpinned');
}

// One voice by id, or the one fixed refusal. Nothing outside this list is ever fetched.
function voiceEntryOf(id, catalog) {
  if (typeof id === 'string' && id !== '') {
    for (const row of voiceList(catalog)) {
      if (isPlainObject(row) && row.id === id) return row;
    }
  }
  return fail('voice_unknown');
}

// One normalized FILE row: the only shape download and store read. It carries the row's own licence,
// source, size, digest and digest provenance, and its pinned hosts, so no caller has to walk a
// voice to find them.
function fileRowOf(row, extra) {
  return {
    name: extra.name,
    kind: extra.kind,
    licence: extra.licence,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    digestSource: row.digestSource,
    measuredOn: row.measuredOn === undefined ? null : row.measuredOn,
    source: row.source,
    redirectHosts: Array.isArray(row.redirectHosts) ? row.redirectHosts : [],
  };
}

// Every file this catalog may fetch, flat, in catalog order: the binary archives first, then each
// voice's model and config. File names are unique across the list (the validator holds that), which
// is what makes a name a legal key for one transfer.
function fileEntriesOf(catalog) {
  const entries = [];
  for (const platform of PLATFORMS) {
    const rows = binaryLists(catalog)[platform];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (!isPlainObject(row) || row.platform !== platform) continue;
      entries.push({
        ...fileRowOf(row, { name: row.asset, kind: 'binary', licence: row.licence }),
        platform,
        voiceId: null,
        format: row.format,
        requiredMembers: Array.isArray(row.requiredMembers) ? row.requiredMembers : [],
        binary: row.binary,
      });
    }
  }
  for (const voice of voiceList(catalog)) {
    if (!isPlainObject(voice) || !Array.isArray(voice.files)) continue;
    for (const file of voice.files) {
      if (!isPlainObject(file)) continue;
      entries.push({
        ...fileRowOf(file, { name: file.name, kind: file.kind, licence: voice.licence }),
        platform: null,
        voiceId: voice.id,
      });
    }
  }
  return entries;
}

function fileEntryOf(name, catalog) {
  if (typeof name === 'string' && name !== '') {
    for (const entry of fileEntriesOf(catalog)) {
      if (entry.name === name) return entry;
    }
  }
  return fail('file_unknown');
}

// --- validation ------------------------------------------------------------------------------

// The subject a sentence names: an archive by its asset, a voice by its id, an ordinary file by its
// own name. Nothing here formats a path or a URL into a message.
function subjectOf(shape, row) {
  if (shape === 'voice') return `voice ${typeof row.id === 'string' ? row.id : '(unnamed)'}`;
  const name = shape === 'binary' ? row.asset : row.name;
  return `entry ${typeof name === 'string' ? name : '(unnamed)'}`;
}

const SHAPES = Object.freeze({
  binary: Object.freeze([
    ['asset', isSafeSegment],
    ['format', isArchiveFormat],
    ['requiredMembers', isRequiredMemberList],
    ['binary', isSafeSegment],
    ['licence', isNonblankString],
    ['sizeBytes', isByteCount],
    ['sha256', isDigest],
    ['digestSource', isDigestSource],
    ['source', isHttpsUrl],
    ['redirectHosts', isHostList],
  ]),
  voice: Object.freeze([
    ['id', isSafeSegment],
    ['label', isNonblankString],
    ['language', isNonblankString],
    ['licence', isNonblankString],
  ]),
  file: Object.freeze([
    ['kind', (value) => value === 'model' || value === 'config'],
    ['name', isSafeSegment],
    ['sizeBytes', isByteCount],
    ['sha256', isDigest],
    ['digestSource', isDigestSource],
    ['source', isHttpsUrl],
    ['redirectHosts', isHostList],
  ]),
});

// How a field is named in the sentence that reports it, for the one field whose name is not a word
// a person reads.
const FIELD_LABELS = Object.freeze({ requiredMembers: 'required member list' });

// The FIRST field a row does not state, as a fixed sentence naming that row and that field. `null`
// when the row is complete. This is a data check: nothing is fetched, created or written here.
function firstFieldFailure(shape, row) {
  if (!isPlainObject(row)) return `The catalog ${shape === 'voice' ? 'voice' : 'entry'} is not an object.`;
  const label = (field) => FIELD_LABELS[field] ?? field;
  for (const [field, accept] of SHAPES[shape]) {
    if (row[field] === undefined || row[field] === null) {
      return `The catalog ${subjectOf(shape, row)} states no ${label(field)}.`;
    }
    if (!accept(row[field])) return `The catalog ${subjectOf(shape, row)} states an invalid ${label(field)}.`;
  }
  // Digest provenance is one rule with two halves: a measured digest states the day it was measured
  // on, and a published one states no measurement date of ours.
  if (row.digestSource === 'measured') {
    if (row.measuredOn === undefined || row.measuredOn === null) {
      return `The catalog ${subjectOf(shape, row)} states no measuredOn.`;
    }
    if (!isIsoDate(row.measuredOn)) return `The catalog ${subjectOf(shape, row)} states an invalid measuredOn.`;
  } else if (row.measuredOn !== undefined && row.measuredOn !== null) {
    return `The catalog ${subjectOf(shape, row)} states a measuredOn with a published digest.`;
  }
  // An archive whose executable is not one of its required members cannot install a runnable binary.
  if (shape === 'binary' && !row.requiredMembers.some((member) => memberNameOf(member) === `piper/${row.binary}`)) {
    return `The catalog ${subjectOf(shape, row)} does not declare its binary as a required member.`;
  }
  return null;
}

// The whole catalog checked in the order it is read: every platform key present, every archive row
// complete and pinned, every voice complete with BOTH of its files, and no file name used twice.
// `null` means a row set that may be installed from; a sentence names the first thing to fix.
function validateCatalog(catalog) {
  if (!isPlainObject(catalog)) return 'The catalog is not an object.';
  if (!isPlainObject(catalog.binaries)) return 'The catalog pins no archives.';
  if (!Array.isArray(catalog.voices)) return 'The catalog pins no voices list.';
  for (const key of Object.keys(catalog.binaries)) {
    if (!PLATFORMS.includes(key)) return `The catalog names an unsupported platform ${key}.`;
  }
  const seen = new Set();
  for (const platform of PLATFORMS) {
    const rows = catalog.binaries[platform];
    if (!Array.isArray(rows)) return `The catalog pins no archive list for ${platform}.`;
    for (const row of rows) {
      if (isPlainObject(row) && row.platform !== undefined && row.platform !== platform) {
        return `The catalog ${subjectOf('binary', row)} states an invalid platform.`;
      }
      const failure = firstFieldFailure('binary', row);
      if (failure !== null) return failure;
      if (seen.has(row.asset)) return `The catalog names ${row.asset} twice.`;
      seen.add(row.asset);
      for (const member of row.requiredMembers) {
        if (row.requiredMembers.filter((other) => memberNameOf(other) === memberNameOf(member)).length !== 1) {
          return `The catalog entry ${row.asset} names ${memberNameOf(member)} twice.`;
        }
      }
    }
  }
  for (const voice of catalog.voices) {
    const failure = firstFieldFailure('voice', voice);
    if (failure !== null) return failure;
    if (!Array.isArray(voice.files)) return `The catalog voice ${voice.id} names no files.`;
    const kinds = new Set();
    const named = new Set();
    for (const file of voice.files) {
      const fileFailure = firstFieldFailure('file', file);
      if (fileFailure !== null) return fileFailure;
      if (named.has(file.name)) return `The catalog voice ${voice.id} names ${file.name} twice.`;
      named.add(file.name);
      kinds.add(file.kind);
    }
    if (!kinds.has('model')) return `The catalog voice ${voice.id} pins no model file.`;
    if (!kinds.has('config')) return `The catalog voice ${voice.id} pins no config file.`;
    for (const file of voice.files) {
      if (seen.has(file.name)) return `The catalog names ${file.name} twice.`;
      seen.add(file.name);
    }
  }
  return null;
}

// --- presentation ----------------------------------------------------------------------------

const GB = 1000000000;

// Decimal bytes as a person reads them, and `unknown` for anything this cannot read: a confirmation
// never states a size it does not have.
function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return 'unknown';
  if (bytes >= GB) return `${trimZeros((bytes / GB).toFixed(2))} GB`;
  if (bytes >= 1000000) return `${trimZeros((bytes / 1000000).toFixed(2))} MB`;
  if (bytes >= 1000) return `${trimZeros((bytes / 1000).toFixed(1))} kB`;
  return `${bytes} B`;
}

function trimZeros(value) {
  return value.replace(/\.?0+$/, '');
}

module.exports = {
  CATALOG,
  EXCLUSIONS,
  MESSAGES,
  PLATFORMS,
  binaryEntryOf,
  currentPlatform,
  fileEntriesOf,
  fileEntryOf,
  firstFieldFailure,
  formatBytes,
  isExcluded,
  isSafeMember,
  memberNameOf,
  platformKeyFor,
  platformOf,
  validateCatalog,
  voiceEntryOf,
};
