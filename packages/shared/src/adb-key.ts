import crypto from 'node:crypto';

/**
 * Users' ADB public keys.
 *
 * Remote ADB exposes a phone over TCP. Without a key registry the bridge accepts
 * any client that can reach the port — i.e. it grants a full shell on the device
 * to anyone on the network. This module turns a key from ~/.android/adbkey.pub
 * into a form the provider can compare against the key presented at connection
 * time.
 *
 * The adbkey.pub file format is base64 of Android's RSAPublicKey struct (not PEM,
 * not OpenSSH), optionally with a "user@host" comment after a space.
 */

const MAX_KEY_LENGTH = 8192;

/**
 * The pattern adbkit uses when parsing a key, minus its trailing `\s*`: it runs
 * on trimmed input, and `.*` followed by `\s*` backtracks quadratically on a
 * long run of spaces.
 */
const ADB_PUBKEY_RE =
  /^((?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?)\0?( .*|)$/;

export interface ParsedAdbKey {
  /** Normalized key: base64 only, without the comment or whitespace. */
  publicKey: string;
  /** MD5 fingerprint of the struct, hex pairs separated by colons. */
  fingerprint: string;
  /** Comment from the file, usually "user@host". Can be empty. */
  comment: string;
  /** RSA modulus in hex — the exact key identifier. */
  modulus: string;
}

export class InvalidAdbKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidAdbKeyError';
  }
}

/**
 * Parses the contents of adbkey.pub and computes the fingerprint.
 *
 * The fingerprint is computed identically to adbkit (MD5 of the whole struct) so
 * that what the user sees in the UI matches what the provider sees at connection
 * time. MD5 is an identifier here, not a safeguard — authorization compares the
 * RSA modulus, not the hash.
 */
export function parseAdbPublicKey(raw: string): ParsedAdbKey {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new InvalidAdbKeyError('Key is empty');
  }
  // A real adbkey.pub is ~700 characters plus a short comment. The cap keeps a
  // pasted megabyte from ever reaching the regex.
  if (trimmed.length > MAX_KEY_LENGTH) {
    throw new InvalidAdbKeyError('Key is too long');
  }

  const match = ADB_PUBKEY_RE.exec(trimmed);
  if (!match) {
    throw new InvalidAdbKeyError(
      'Unrecognized key format — expected the contents of ~/.android/adbkey.pub'
    );
  }

  const [, base64, rawComment] = match;
  const struct = Buffer.from(base64, 'base64');
  if (!struct.length) {
    throw new InvalidAdbKeyError('Key is empty after base64 decoding');
  }

  // Android's RSAPublicKey struct: len | n0inv | n[len] | rr[len] | exponent.
  // Short input ("this is not a key" decodes to 3 bytes) must be rejected before
  // readUInt32LE, which would otherwise throw a RangeError (HTTP 500).
  if (struct.length < 12) {
    throw new InvalidAdbKeyError('Invalid ADB key struct (too short)');
  }
  const words = struct.readUInt32LE(0);
  const len = words * 4;
  if (words === 0 || struct.length !== 4 + 4 + len + len + 4) {
    throw new InvalidAdbKeyError(
      'Invalid ADB key struct (length mismatch)'
    );
  }

  // The modulus is stored little-endian — reverse it to get the number.
  const modulusLE = struct.subarray(8, 8 + len);
  const modulus = Buffer.from(modulusLE).reverse().toString('hex').replace(/^0+/, '');

  const fingerprint = crypto
    .createHash('md5')
    .update(struct)
    .digest('hex')
    .replace(/../g, '$&:')
    .slice(0, -1);

  return {
    publicKey: base64,
    fingerprint,
    comment: rawComment.trim(),
    modulus,
  };
}
