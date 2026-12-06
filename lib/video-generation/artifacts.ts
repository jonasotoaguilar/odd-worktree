'use strict';
// T1 (S1, S6 — video-generation), T22 (S12 — video-providers-local): the seven artifacts of a
// production and their validators.
//
// This module is DATA plus pure checks. One artifact is one JSON document with a fixed name,
// in the order the phases of S1 produce it: plan, script, scene_plan, assets, timeline,
// render, publish. Each declares the fields a later phase reads — a required key and the type it
// must hold — so no phase has to guess what an earlier one wrote.
//
// A declared field is what a later phase CANNOT work without; the optional facts of a document are
// simply absent from its list and pass through untouched, which is how `publish` carries its tags,
// chapters, thumbnail and notes without making any of them mandatory.
//
// There is no schema library here and none is added: a validator walks the declared fields in
// order and refuses the FIRST one that is missing or holds the wrong type with a fixed
// sentence naming that field. The caller is told what to fix instead of being handed a path
// into a JSON blob.
//
// `validateArtifact` is the whole contract: it answers the value unchanged, or throws a
// `WorkspaceError` whose `code` is `unknown_artifact`, `not_object`, `missing_field` or
// `invalid_field`.

const { WorkspaceError } = require('./errors.ts');

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// The types a field may declare. `number` means a finite number: `NaN` and `Infinity` do not
// survive JSON, so they are not a duration, a width or a frame rate either.
const FIELD_TYPES = Object.freeze({
  string: (value) => typeof value === 'string',
  number: (value) => typeof value === 'number' && Number.isFinite(value),
  array: (value) => Array.isArray(value),
  object: (value) => isPlainObject(value),
  boolean: (value) => typeof value === 'boolean',
});

const ARTICLES = Object.freeze({
  string: 'a string',
  number: 'a number',
  array: 'an array',
  object: 'an object',
  boolean: 'a boolean',
});

function field(key, type) {
  return Object.freeze({ key, type });
}

function artifact(name, fields) {
  return Object.freeze({ name, file: `${name}.json`, fields: Object.freeze(fields) });
}

// The phase order is the resume order: a later phase may read every artifact before it.
const ARTIFACTS = Object.freeze([
  artifact('plan', [field('title', 'string'), field('platform', 'string'), field('target_duration', 'number')]),
  artifact('script', [field('title', 'string'), field('scenes', 'array')]),
  artifact('scene_plan', [field('scenes', 'array')]),
  artifact('assets', [field('assets', 'array')]),
  artifact('timeline', [
    field('segments', 'array'),
    field('width', 'number'),
    field('height', 'number'),
    field('fps', 'number'),
  ]),
  artifact('render', [field('engine', 'string'), field('output', 'string'), field('duration', 'number')]),
  // T22: the publication stage, written after the render, because a package is made of the file the
  // render really wrote. Its target list is the phase's own decision and never inferred here.
  artifact('publish', [field('targets', 'array'), field('title', 'string'), field('description', 'string')]),
]);

const ARTIFACT_NAMES = Object.freeze(ARTIFACTS.map((entry) => entry.name));

// --- the fixed sentences, each naming the artifact (or the field) it is about ------------

function unknownArtifactMessage(name) {
  return `The video workspace has no artifact named \`${String(name)}\`.`;
}

function missingArtifactMessage(name) {
  return `The ${name} artifact has not been written yet.`;
}

function unreadableArtifactMessage(name) {
  return `The ${name} artifact could not be read.`;
}

function invalidJsonMessage(name) {
  return `The ${name} artifact is not valid JSON.`;
}

function notObjectMessage(name) {
  return `The ${name} artifact must be a JSON object.`;
}

function missingFieldMessage(name, key) {
  return `The ${name} artifact is missing the required field \`${key}\`.`;
}

function invalidFieldMessage(name, key, type) {
  return `The ${name} artifact is invalid: \`${key}\` must be ${ARTICLES[type] ?? type}.`;
}

// --- the validator -----------------------------------------------------------------------

function findArtifact(name) {
  const found = ARTIFACTS.find((entry) => entry.name === name);
  if (!found) throw new WorkspaceError('unknown_artifact', unknownArtifactMessage(name));
  return found;
}

function artifactFile(name) {
  return findArtifact(name).file;
}

// The first failing field, in declaration order, as one sentence. A field holding `undefined`
// is missing: JSON cannot carry it, so nothing on disk can satisfy it.
function validateArtifact(name, value) {
  const entry = findArtifact(name);
  if (!isPlainObject(value)) throw new WorkspaceError('not_object', notObjectMessage(entry.name));
  for (const declared of entry.fields) {
    const held = Object.prototype.hasOwnProperty.call(value, declared.key) ? value[declared.key] : undefined;
    if (held === undefined) throw new WorkspaceError('missing_field', missingFieldMessage(entry.name, declared.key));
    if (!FIELD_TYPES[declared.type](held)) {
      throw new WorkspaceError('invalid_field', invalidFieldMessage(entry.name, declared.key, declared.type));
    }
  }
  return value;
}

// `workspace.ts` reports a missing, unreadable or unparsable document with the artifact named,
// so those three sentences cross the module boundary; the rest stay private to the validator.
module.exports = {
  ARTIFACTS,
  ARTIFACT_NAMES,
  artifactFile,
  findArtifact,
  invalidJsonMessage,
  missingArtifactMessage,
  unreadableArtifactMessage,
  validateArtifact,
};
