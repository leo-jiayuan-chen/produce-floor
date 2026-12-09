// Splitting large JSON across several KVS values. Forge KVS caps one value
// at 240 KiB, and the 30-day demo history is bigger than that.

import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';

export const CHUNK_BYTES = 200 * 1024;

// KVS stores each piece as a JSON string, so every quote and backslash is
// escaped on the way in. Measure the stored form, not the raw text.
const byteLength = (s) => Buffer.byteLength(JSON.stringify(s), 'utf8');

/**
 * Split a string into pieces whose stored (JSON-escaped) form is at most
 * `maxBytes` UTF-8 bytes, never cutting a surrogate pair in half. Joining the
 * pieces gives the original string.
 * @param {string} text
 * @param {number} [maxBytes]
 * @returns {string[]}
 */
export function chunkString(text, maxBytes = CHUNK_BYTES) {
  if (typeof text !== 'string') throw new TypeError('chunkString needs a string');
  if (!(maxBytes >= 4)) throw new RangeError('maxBytes must be at least 4');
  const out = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + maxBytes);
    while (end - i > 1 && byteLength(text.slice(i, end)) > maxBytes) {
      end = i + Math.max(1, Math.floor((end - i) * 0.9));
    }
    const last = text.charCodeAt(end - 1);
    // Never end on half a surrogate pair; a piece that is only that half takes the whole pair.
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end = end - i > 1 ? end - 1 : end + 1;
    out.push(text.slice(i, end));
    i = end;
  }
  return out;
}

// The free plan counts KVS reads by size, and the history is read whenever a
// function starts cold. Compressed it is about a tenth of the JSON.
const BROTLI = {
  [constants.BROTLI_PARAM_QUALITY]: 9,
  [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
};

/**
 * JSON, compressed and base64-encoded, in pieces that fit a KVS value.
 * @param {unknown} value @param {number} [maxBytes]
 */
export function packJson(value, maxBytes = CHUNK_BYTES) {
  const text = JSON.stringify(value);
  const packed = brotliCompressSync(Buffer.from(text, 'utf8'), { params: { ...BROTLI, [constants.BROTLI_PARAM_SIZE_HINT]: Buffer.byteLength(text) } });
  return chunkString(packed.toString('base64'), maxBytes);
}

/** @param {string[]} chunks pieces from packJson */
export function unpackJson(chunks) {
  if (!Array.isArray(chunks) || chunks.some((c) => typeof c !== 'string')) {
    throw new TypeError('unpackJson needs an array of strings');
  }
  return JSON.parse(brotliDecompressSync(Buffer.from(chunks.join(''), 'base64')).toString('utf8'));
}
