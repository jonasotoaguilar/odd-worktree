'use strict';
// S1 (odd-auto-identity): the name an unnamed session takes from its ODD, and the guard
// that stops every later write from replacing an identity that already exists.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const { MAX_SUBJECT, autoIdentityName, humanizeOddName } = require('../../lib/odd/odd-auto-identity.ts');

describe('the ODD name an identity uses', () => {
  test('a slug reads as a sentence', () => {
    assert.equal(humanizeOddName('file-card-heading'), 'File card heading');
    assert.equal(humanizeOddName('odd-auto-identity'), 'Odd auto identity');
    // Both separators the registry allows, plus the dot, read as spaces.
    assert.equal(humanizeOddName('a_b.c-d'), 'A b c d');
    // Surrounding and repeated whitespace never reaches the subject.
    assert.equal(humanizeOddName('  file   card  '), 'File card');
    // The one name a document carries in caps is still sentence case.
    assert.equal(humanizeOddName('PROMPT'), 'Prompt');
  });

  test('nothing worth naming answers null instead of throwing', () => {
    for (const value of ['', '   ', '---', null, undefined, 42, {}, []]) {
      assert.equal(humanizeOddName(value), null, `expected null for ${JSON.stringify(value)}`);
    }
  });

  test('a name longer than the identity tool accepts is cut, not rejected', () => {
    const subject = humanizeOddName('a'.repeat(400));
    assert.equal(Array.from(subject).length, MAX_SUBJECT);
    assert.equal(MAX_SUBJECT, 120);
  });
});

describe('when the seed may happen', () => {
  test('an unnamed session takes the ODD name', () => {
    assert.equal(autoIdentityName('', 'file-card-heading'), 'File card heading');
    assert.equal(autoIdentityName(undefined, 'file-card-heading'), 'File card heading');
    assert.equal(autoIdentityName(null, 'file-card-heading'), 'File card heading');
  });

  test('an existing identity always wins', () => {
    // A declared subject, a human rename, and the name this module set on an earlier
    // write all read the same way: somebody already answered.
    assert.equal(autoIdentityName('CodeGraph prompt routing release', 'file-card-heading'), null);
    assert.equal(autoIdentityName('  ', 'file-card-heading'), 'File card heading');
  });

  test('a call that named no ODD seeds nothing', () => {
    assert.equal(autoIdentityName('', null), null);
    assert.equal(autoIdentityName('', ''), null);
  });
});
