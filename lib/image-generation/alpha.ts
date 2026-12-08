'use strict';
// What the SAVED bytes' header says about alpha, and nothing more.
//
// Transparency is a property of the file, not a promise of the prompt, and the tool
// reports it honestly: `present`, `absent` or `unverified`. This module answers only from the HEADER
// of the bytes the tool already saved and never from the prompt, the route or the wire's own claim:
// - PNG: colour type 4 (greyscale+alpha) or 6 (RGBA) carries an alpha channel, and so does any colour
//   type followed by a `tRNS` chunk (a palette with transparency, or one transparent colour);
//   colour type 0, 2 or 3 without `tRNS` cannot be transparent, so it is `absent`. `tRNS` must
//   precede `IDAT`, so the chunk walk stops at the first `IDAT`/`IEND`.
// - WebP: a `VP8X` chunk's alpha flag (bit 0x10) says the file carries an alpha channel; `VP8X`
//   without that flag and a plain lossy `VP8 ` have none; a lossless `VP8L` states its own
//   `alpha_is_used` bit. Which of these a converter wrote is not guessed: the first image chunk is
//   read in order.
// - JPEG: never carries an alpha channel, so it is `absent`.
// - Anything else — an unknown signature, a truncated chunk walk, a payload too short to answer —
//   is `unverified`, which is the honest answer and never a guess.
//
// A header proves a CHANNEL EXISTS, never that a pixel is transparent: fully opaque RGBA is `present`
// too. That is why the tool's sentence for a `present` result sends the person to
// `scripts/asset_report.py`, which measures the pixels, and why nothing here claims transparency.
//
// Pure, synchronous and dependency free: it reads an in-memory Uint8Array, opens no file and starts
// no timer, and nothing it is given can make it throw — a malformed or hostile buffer is
// `unverified`.

const PRESENT = 'present';
const ABSENT = 'absent';
const UNVERIFIED = 'unverified';

// The three answers this module can give about alpha.
type AlphaAnswer = 'present' | 'absent' | 'unverified';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IHDR_LENGTH = 13;
// PNG colour types, as the IHDR states them.
const PNG_GREYSCALE = 0;
const PNG_TRUECOLOUR = 2;
const PNG_PALETTE = 3;
const PNG_GREYSCALE_ALPHA = 4;
const PNG_TRUECOLOUR_ALPHA = 6;
// A chunk length is a 31-bit unsigned integer; anything past this is not a length a reader accepts.
const MAX_CHUNK_LENGTH = 0x7fffffff;
// The WebP VP8X flag byte: bit 4 is the alpha flag, beside ICC, EXIF, XMP and animation.
const VP8X_ALPHA_FLAG = 0x10;
// The first byte of a lossless VP8L payload: the signature every such chunk starts with.
const VP8L_SIGNATURE = 0x2f;

// The one accepted input shape: bytes, or nothing this module can read. A hostile value is a
// `null` here and `unverified` below, never a throw.
function asBuffer(bytes: unknown): Buffer | null {
  try {
    if (bytes instanceof Uint8Array) {
      return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
  } catch {
    /* an unreachable buffer is no bytes */
  }
  return null;
}

// What an image's own signature says it is: `png`, `jpeg`, `webp` or nothing. Only the signature is
// read, so this never claims the file is a valid image of that format.
function formatOf(bytes: unknown): string {
  const buffer = asBuffer(bytes);
  if (buffer === null) return '';
  if (buffer.length >= PNG_SIGNATURE.length && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return 'png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  if (buffer.length >= 12 && buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return '';
}

// The PNG answer: the IHDR's colour type decides alpha on its own for types 4 and 6, a `tRNS` chunk
// gives it to the others, and a colour type that cannot be transparent is `absent` once the walk
// reaches the pixel data. Every other state is `unverified`.
function pngAlpha(bytes: Buffer): AlphaAnswer {
  if (bytes.length < 33) return UNVERIFIED;
  if (!bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return UNVERIFIED;
  if (bytes.readUInt32BE(8) !== PNG_IHDR_LENGTH) return UNVERIFIED;
  if (bytes.toString('latin1', 12, 16) !== 'IHDR') return UNVERIFIED;

  const colorType = bytes[25];
  if (colorType === PNG_GREYSCALE_ALPHA || colorType === PNG_TRUECOLOUR_ALPHA) return PRESENT;
  if (colorType !== PNG_GREYSCALE && colorType !== PNG_TRUECOLOUR && colorType !== PNG_PALETTE) return UNVERIFIED;

  let offset = PNG_SIGNATURE.length;
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    if (type === 'tRNS') return PRESENT;
    // `tRNS` precedes the pixel data, so nothing after `IDAT` can add transparency.
    if (type === 'IDAT' || type === 'IEND') return ABSENT;
    if (length > MAX_CHUNK_LENGTH) return UNVERIFIED;
    const next = offset + 12 + length;
    if (next > bytes.length) return UNVERIFIED;
    offset = next;
  }
  return UNVERIFIED;
}

// The WebP answer, from the first image-bearing chunk: a `VP8X` extended header states alpha for the
// whole file, a lossless `VP8L` states it in its own header bit, and a plain lossy `VP8 ` has none.
function webpAlpha(bytes: Buffer): AlphaAnswer {
  if (bytes.length < 12) return UNVERIFIED;
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP') return UNVERIFIED;

  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = bytes.toString('latin1', offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    if (type === 'VP8X') {
      if (length < 1 || dataStart + 1 > bytes.length) return UNVERIFIED;
      return (bytes[dataStart] & VP8X_ALPHA_FLAG) !== 0 ? PRESENT : ABSENT;
    }
    if (type === 'VP8 ') return ABSENT;
    if (type === 'VP8L') {
      // The lossless header is five bytes: the 0x2f signature, 14 bits of width, 14 bits of height,
      // the `alpha_is_used` bit (bit 36 of the payload, so bit 4 of its fifth byte) and 3 version bits.
      if (length < 5 || dataStart + 5 > bytes.length) return UNVERIFIED;
      if (bytes[dataStart] !== VP8L_SIGNATURE) return UNVERIFIED;
      return ((bytes[dataStart + 4] >> 4) & 1) === 1 ? PRESENT : ABSENT;
    }
    // RIFF chunks are padded to an even length.
    const next = dataStart + length + (length % 2);
    if (next > bytes.length) return UNVERIFIED;
    offset = next;
  }
  return UNVERIFIED;
}

// The one public answer: `present`, `absent` or `unverified`, and never a throw.
function alphaOf(bytes: unknown): AlphaAnswer {
  const buffer = asBuffer(bytes);
  if (buffer === null || buffer.length === 0) return UNVERIFIED;
  const format = formatOf(buffer);
  if (format === 'png') return pngAlpha(buffer);
  if (format === 'webp') return webpAlpha(buffer);
  // A JPEG cannot carry an alpha channel, whatever it holds.
  if (format === 'jpeg') return ABSENT;
  return UNVERIFIED;
}

module.exports = {
  ABSENT,
  PRESENT,
  UNVERIFIED,
  alphaOf,
  formatOf,
};
