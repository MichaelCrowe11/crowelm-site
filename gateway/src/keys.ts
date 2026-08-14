import { randomBytes, timingSafeEqual } from "node:crypto";
import { argon2id, argon2Verify } from "hash-wasm";

/**
 * API key issuance and verification.
 *
 * §13: hashed with Argon2id, never stored or logged in plaintext, displayed
 * once at creation.
 *
 * Argon2 is deliberately slow, which is right for passwords and awkward for a
 * credential checked on every inference request. The resolution is the stored
 * prefix: `key_prefix` is indexed, so a lookup narrows to a single candidate row
 * and exactly one Argon2 verification runs per request rather than one per key
 * in the table. The prefix is not a secret and is safe to index — it is the
 * fragment already shown in the UI.
 */

const LIVE_PREFIX = "clm_live_";
/** 32 bytes of entropy, base64url — well beyond brute-force regardless of hash. */
const SECRET_BYTES = 32;

const ARGON2_PARAMS = {
  parallelism: 1,
  iterations: 3,
  memorySize: 19_456, // 19 MiB — the OWASP-recommended Argon2id baseline.
  hashLength: 32,
  outputType: "encoded",
} as const;

export interface IssuedKey {
  /** Full secret. Returned once, at creation, and never recoverable after. */
  plaintext: string;
  /** Stored for display and for narrowing lookups. Not a secret. */
  keyPrefix: string;
  keyHash: string;
}

export async function issueKey(): Promise<IssuedKey> {
  const secret = randomBytes(SECRET_BYTES).toString("base64url");
  const plaintext = `${LIVE_PREFIX}${secret}`;

  const keyHash = await argon2id({
    password: plaintext,
    salt: randomBytes(16),
    ...ARGON2_PARAMS,
  });

  return {
    plaintext,
    // e.g. clm_live_a1b2 — enough to identify a key in a list, useless alone.
    keyPrefix: `${LIVE_PREFIX}${secret.slice(0, 4)}`,
    keyHash,
  };
}

/** The indexed fragment for a presented key, or null if it is not our format. */
export function prefixOf(presented: string): string | null {
  if (!presented.startsWith(LIVE_PREFIX)) return null;
  const secret = presented.slice(LIVE_PREFIX.length);
  if (secret.length < 8) return null;
  return `${LIVE_PREFIX}${secret.slice(0, 4)}`;
}

export async function verifyKey(presented: string, storedHash: string): Promise<boolean> {
  try {
    return await argon2Verify({ password: presented, hash: storedHash });
  } catch {
    // A malformed stored hash must read as "does not match", never as a crash
    // that could be distinguished from a wrong key by timing or status.
    return false;
  }
}

/** Constant-time compare for non-hashed secrets (the internal service token). */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
