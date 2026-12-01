// Splitting large JSON across several KVS values. Forge KVS caps one value
// at 240 KiB, and the 30-day demo history is bigger than that.

export const CHUNK_BYTES = 200 * 1024;

const byteLength = (s) => Buffer.byteLength(s, 'utf8');

/**
 * Split a string into pieces of at most `maxBytes` UTF-8 bytes, never cutting
 * a surrogate pair in half. Joining the pieces gives the original string.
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
    while (byteLength(text.slice(i, end)) > maxBytes) {
      end = i + Math.max(1, Math.floor((end - i) * 0.9));
    }
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    out.push(text.slice(i, end));
    i = end;
  }
  return out;
}

/** @param {unknown} value @param {number} [maxBytes] */
export function chunkJson(value, maxBytes = CHUNK_BYTES) {
  return chunkString(JSON.stringify(value), maxBytes);
}

/** @param {string[]} chunks */
export function joinJson(chunks) {
  if (!Array.isArray(chunks) || chunks.some((c) => typeof c !== 'string')) {
    throw new TypeError('joinJson needs an array of strings');
  }
  return JSON.parse(chunks.join(''));
}
