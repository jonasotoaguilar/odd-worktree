'use strict';
// T32 (S30 — image-generation): the header read that answers what the SAVED bytes prove about alpha.
//
// Contract under test, through the module's one public function plus the signature reader:
// - a PNG is `present` when its IHDR colour type is 4 (greyscale+alpha) or 6 (RGBA), and when any
//   colour type is followed by a `tRNS` chunk before the pixel data; colour type 0, 2 or 3 without
//   `tRNS` is `absent`;
// - a WebP is `present` when a `VP8X` chunk's alpha flag (0x10) is set or a lossless `VP8L` states its
//   `alpha_is_used` bit; `VP8X` without the flag and a plain lossy `VP8 ` are `absent`;
// - a JPEG never carries an alpha channel, so it is `absent`;
// - anything unreadable, truncated or of unknown shape is `unverified`, and NO input ever throws;
// - a header proves a channel EXISTS and never that a pixel is transparent: fully opaque RGBA is
//   `present` too, which is why the tool sends a `present` answer to `scripts/asset_report.py`.
//
// Every fixture is built here from raw header bytes, so no image blob is copied in.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const alpha = require('../../lib/image-generation/alpha.js');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// A PNG chunk with a zero CRC: the reader walks chunk lengths and types, and never checks a CRC, so a
// fixture only has to be shaped like the file a real encoder writes.
function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, data, Buffer.alloc(4)]);
}

// One PNG: IHDR (bit depth 8, the given colour type), the extra chunks, one IDAT and IEND.
function pngBytes({ colorType = 6, before = [], after = [], truncate = 0 } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const bytes = Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    ...before,
    pngChunk('IDAT', Buffer.from([0x78, 0x9c, 0x03, 0x00])),
    ...after,
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return truncate > 0 ? bytes.subarray(0, bytes.length - truncate) : bytes;
}

function riffChunk(type, data) {
  const head = Buffer.alloc(8);
  head.write(type, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  const padding = data.length % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0);
  return Buffer.concat([head, data, padding]);
}

// One WebP: an 8-byte RIFF header around the `WEBP` form and its chunks, padded as RIFF requires.
function webpBytes(chunks, { truncate = 0 } = {}) {
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), ...chunks]);
  const header = Buffer.alloc(8);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(body.length, 4);
  const bytes = Buffer.concat([header, body]);
  return truncate > 0 ? bytes.subarray(0, bytes.length - truncate) : bytes;
}

// The extended WebP header: its first payload byte holds the flags, bit 4 being alpha.
function vp8xChunk({ alphaChannel = false } = {}) {
  const data = Buffer.alloc(10);
  data[0] = alphaChannel ? 0x10 : 0x00;
  data.writeUIntLE(0, 1, 3); // reserved, canvas width-1
  return riffChunk('VP8X', data);
}

// The lossless WebP header: 0x2f, 14 bits of width, 14 of height, the `alpha_is_used` bit and 3
// version bits — so the alpha flag is bit 4 of the fifth payload byte.
function vp8lChunk({ alphaUsed = false } = {}) {
  const data = Buffer.alloc(5);
  data[0] = 0x2f;
  data[4] = alphaUsed ? 0x10 : 0x00;
  return riffChunk('VP8L', data);
}

function vp8Chunk() {
  return riffChunk('VP8 ', Buffer.from([0x00, 0x00, 0x00, 0x9d, 0x01, 0x2a]));
}

// A JPEG from its two markers: start of image, one APP0 segment, end of image.
function jpegBytes() {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
}

describe('a PNG answers from its IHDR colour type and its tRNS chunk', () => {
  test('RGBA (colour type 6) carries an alpha channel', () => {
    assert.equal(alpha.alphaOf(pngBytes({ colorType: 6 })), alpha.PRESENT);
  });

  test('greyscale+alpha (colour type 4) carries an alpha channel', () => {
    assert.equal(alpha.alphaOf(pngBytes({ colorType: 4 })), alpha.PRESENT);
  });

  test('truecolour (colour type 2) without tRNS has no alpha channel', () => {
    assert.equal(alpha.alphaOf(pngBytes({ colorType: 2 })), alpha.ABSENT);
  });

  test('greyscale (colour type 0) without tRNS has no alpha channel', () => {
    assert.equal(alpha.alphaOf(pngBytes({ colorType: 0 })), alpha.ABSENT);
  });

  test('a palette (colour type 3) without tRNS has no alpha channel', () => {
    assert.equal(alpha.alphaOf(pngBytes({ colorType: 3 })), alpha.ABSENT);
  });

  test('a palette with a tRNS chunk carries transparency', () => {
    assert.equal(alpha.alphaOf(pngBytes({ colorType: 3, before: [pngChunk('tRNS', Buffer.from([0x00]))] })), alpha.PRESENT);
  });

  test('a truecolour image with one transparent colour in tRNS carries transparency', () => {
    assert.equal(alpha.alphaOf(pngBytes({ colorType: 2, before: [pngChunk('tRNS', Buffer.alloc(6))] })), alpha.PRESENT);
  });

  test('a tRNS after the pixel data is not read as alpha, because PNG puts it before IDAT', () => {
    assert.equal(alpha.alphaOf(pngBytes({ colorType: 2, after: [pngChunk('tRNS', Buffer.alloc(6))] })), alpha.ABSENT);
  });

  test('a header that is not a whole PNG is unverified', () => {
    assert.equal(alpha.alphaOf(pngBytes().subarray(0, 20)), alpha.UNVERIFIED, 'truncated inside the header');
    assert.equal(alpha.alphaOf(PNG_SIGNATURE), alpha.UNVERIFIED, 'the signature alone answers nothing');
    // A colour type that needs the chunk walk cannot be answered while the walk cannot finish.
    assert.equal(alpha.alphaOf(pngBytes({ colorType: 2 }).subarray(0, 40)), alpha.UNVERIFIED, 'truncated before the pixel data');
    // Once the walk reaches the pixel data nothing after it can add transparency, so a tail the walk
    // never needs does not make the answer a guess.
    assert.equal(alpha.alphaOf(pngBytes({ colorType: 2, truncate: 4 })), alpha.ABSENT);
  });

  test('a colour type PNG does not define is unverified, never a guess', () => {
    assert.equal(alpha.alphaOf(pngBytes({ colorType: 5 })), alpha.UNVERIFIED);
  });
});

describe('a WebP answers from its own first image chunk', () => {
  test('VP8X with the alpha flag set carries an alpha channel', () => {
    assert.equal(alpha.alphaOf(webpBytes([vp8xChunk({ alphaChannel: true }), vp8Chunk()])), alpha.PRESENT);
  });

  test('VP8X without the alpha flag has no alpha channel', () => {
    assert.equal(alpha.alphaOf(webpBytes([vp8xChunk({ alphaChannel: false }), vp8Chunk()])), alpha.ABSENT);
  });

  test('a plain lossy VP8 has no alpha channel', () => {
    assert.equal(alpha.alphaOf(webpBytes([vp8Chunk()])), alpha.ABSENT);
  });

  test('a lossless VP8L answers its own alpha_is_used bit', () => {
    assert.equal(alpha.alphaOf(webpBytes([vp8lChunk({ alphaUsed: true })])), alpha.PRESENT);
    assert.equal(alpha.alphaOf(webpBytes([vp8lChunk({ alphaUsed: false })])), alpha.ABSENT);
  });

  test('a WebP with no image chunk, or a truncated one, is unverified', () => {
    assert.equal(alpha.alphaOf(webpBytes([])), alpha.UNVERIFIED);
    assert.equal(alpha.alphaOf(webpBytes([vp8xChunk({ alphaChannel: true })]).subarray(0, 16)), alpha.UNVERIFIED);
    assert.equal(alpha.alphaOf(webpBytes([vp8lChunk({ alphaUsed: true })], { truncate: 6 })), alpha.UNVERIFIED);
    assert.equal(alpha.alphaOf(Buffer.from('RIFFxxxxWEBP', 'latin1')), alpha.UNVERIFIED, 'a RIFF header with no chunk');
  });
});

describe('a JPEG never carries alpha, and nothing else is claimed', () => {
  test('a JPEG is absent', () => {
    assert.equal(alpha.alphaOf(jpegBytes()), alpha.ABSENT);
  });

  test('an empty body is unverified', () => {
    assert.equal(alpha.alphaOf(Buffer.alloc(0)), alpha.UNVERIFIED);
    assert.equal(alpha.alphaOf(new Uint8Array(0)), alpha.UNVERIFIED);
  });

  test('an unknown signature is unverified', () => {
    assert.equal(alpha.alphaOf(Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(32)])), alpha.UNVERIFIED);
  });
});

describe('the reader answers the three states and never throws', () => {
  test('the signature reader names png, jpeg and webp, and nothing for the rest', () => {
    assert.equal(alpha.formatOf(pngBytes()), 'png');
    assert.equal(alpha.formatOf(jpegBytes()), 'jpeg');
    assert.equal(alpha.formatOf(webpBytes([vp8Chunk()])), 'webp');
    assert.equal(alpha.formatOf(Buffer.from('GIF89a')), '');
    assert.equal(alpha.formatOf(Buffer.alloc(0)), '');
  });

  test('only those three answers are ever returned, whatever it is given', () => {
    const inputs = [
      undefined,
      null,
      0,
      '',
      'not bytes',
      {},
      [],
      Buffer.alloc(1),
      Buffer.alloc(64, 0xff),
      pngBytes({ truncate: 1 }),
      webpBytes([vp8xChunk({ alphaChannel: true })], { truncate: 1 }),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xff, 0xff, 0xff]),
      new Uint8Array([0xff, 0xd8, 0xff]),
    ];
    const states = new Set([alpha.PRESENT, alpha.ABSENT, alpha.UNVERIFIED]);
    for (const input of inputs) {
      const answer = alpha.alphaOf(input);
      assert.ok(states.has(answer), `${String(input).slice(0, 12)}: ${answer} is one of the three states`);
    }
  });

  test('a header proves a channel exists, not that a pixel is transparent', () => {
    // An RGBA PNG whose pixels are all fully opaque is still `present`: that is why the tool's
    // sentence sends a `present` header to scripts/asset_report.py before anything is published.
    const opaque = pngBytes({ colorType: 6 });
    assert.equal(alpha.alphaOf(opaque), alpha.PRESENT);
    assert.equal(alpha.alphaOf(pngBytes({ colorType: 2 })), alpha.ABSENT);
  });
});
