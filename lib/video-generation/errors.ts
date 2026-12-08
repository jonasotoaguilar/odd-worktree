'use strict';
// ONE refusal type and the fixed sentences of this slice.
//
// Every refusal a video workspace makes is a `WorkspaceError`: a stable `code` a caller can
// branch on plus one fixed sentence a human reads. The sentences are constants here, never
// assembled per call, because a later phase reports exactly the sentence its test states.
// The two artifact sentences that must NAME the artifact are built by `artifacts.ts`, which
// owns the artifact vocabulary.

// Keyed by the refusal code a caller branches on; a code this file does not name is answered with
// `write_failed` below, so the map is a lookup that may miss.
const MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  root_invalid: 'The workspace root must be a path to a directory.',
  slug_invalid: 'The video slug must be one path segment of lowercase letters, digits, dashes and dots.',
  outside_root: 'The video workspace path resolves outside the workspace root.',
  already_exists: 'That artifact already exists; it is replaced only when the caller asks for it.',
  write_failed: 'The artifact could not be written; the existing file is unchanged.',
  asset_missing: 'That asset file does not exist.',
  asset_outside: 'The asset path resolves outside the workspace assets directory.',
  digest_invalid: 'The recorded content digest is not a SHA-256 digest.',
  digest_mismatch: 'The recorded content digest does not match the file on disk.',
  provenance_incomplete: 'A fetched asset must record its source and its licence.',
});

class WorkspaceError extends Error {
  code: string;

  constructor(code: string, message?: string) {
    super(message === undefined ? MESSAGES[code] ?? MESSAGES.write_failed : message);
    this.name = 'WorkspaceError';
    this.code = code;
  }
}

module.exports = {
  MESSAGES,
  WorkspaceError,
};
