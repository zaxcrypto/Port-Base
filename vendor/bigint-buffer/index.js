"use strict";

/**
 * Pure-JS implementation of bigint-buffer's public API. These are exactly the code paths the
 * upstream package falls back to when its optional native binding is absent.
 */

/**
 * Convert a little-endian buffer into a BigInt.
 * @param {Buffer} buf The little-endian buffer to convert
 * @returns {bigint} A BigInt with the little-endian representation of buf.
 */
function toBigIntLE(buf) {
  const reversed = Buffer.from(buf);
  reversed.reverse();
  const hex = reversed.toString("hex");
  if (hex.length === 0) {
    return BigInt(0);
  }
  return BigInt(`0x${hex}`);
}

/**
 * Convert a big-endian buffer into a BigInt
 * @param {Buffer} buf The big-endian buffer to convert.
 * @returns {bigint} A BigInt with the big-endian representation of buf.
 */
function toBigIntBE(buf) {
  const hex = Buffer.from(buf).toString("hex");
  if (hex.length === 0) {
    return BigInt(0);
  }
  return BigInt(`0x${hex}`);
}

/**
 * Convert a BigInt to a little-endian buffer.
 * @param {bigint} num   The BigInt to convert.
 * @param {number} width The number of bytes that the resulting buffer should be.
 * @returns {Buffer} A little-endian buffer representation of num.
 */
function toBufferLE(num, width) {
  const hex = num.toString(16);
  const buffer = Buffer.from(hex.padStart(width * 2, "0").slice(0, width * 2), "hex");
  buffer.reverse();
  return buffer;
}

/**
 * Convert a BigInt to a big-endian buffer.
 * @param {bigint} num   The BigInt to convert.
 * @param {number} width The number of bytes that the resulting buffer should be.
 * @returns {Buffer} A big-endian buffer representation of num.
 */
function toBufferBE(num, width) {
  const hex = num.toString(16);
  return Buffer.from(hex.padStart(width * 2, "0").slice(0, width * 2), "hex");
}

module.exports = { toBigIntLE, toBigIntBE, toBufferLE, toBufferBE };
