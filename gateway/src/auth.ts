import { GatewayError } from "./domain.ts";
import { prefixOf, safeEqual, verifyKey } from "./keys.ts";
import type { Store } from "./store.ts";

export interface Caller {
  orgId: string;
  apiKeyId: string | null;
  userId: string | null;
  scopes: string[];
  /** How this caller authenticated — recorded in the audit log. */
  via: "api-key" | "service";
}

function bearer(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/**
 * Authenticate a request.
 *
 * Two ways in, and they are deliberately not equivalent:
 *
 *   - A `clm_live_*` API key. This is what Gateway clients hold, and it carries
 *     its own org, scopes, and revocation state.
 *   - The internal service token, used by the console, which must also name the
 *     org it is acting for. It is a shared secret between two services we run,
 *     not a customer credential, and it never leaves our infrastructure.
 *
 * Both land in the same `Caller` and therefore the same enforcement path. §7.2:
 * one path, one place to get it right.
 */
export async function authenticate(
  authorization: string | undefined,
  orgHeader: string | undefined,
  store: Store,
): Promise<Caller> {
  const token = bearer(authorization);
  if (!token) {
    throw new GatewayError("unauthorized", "Missing bearer credential.");
  }

  const serviceToken = process.env.CROWELM_SERVICE_TOKEN;
  if (serviceToken && safeEqual(token, serviceToken)) {
    if (!orgHeader) {
      throw new GatewayError(
        "unauthorized",
        "Service-token requests must name an organization in x-crowelm-org.",
      );
    }
    return {
      orgId: orgHeader,
      apiKeyId: null,
      userId: null,
      scopes: ["chat", "admin"],
      via: "service",
    };
  }

  // Narrow by the indexed, non-secret prefix so exactly one Argon2 verification
  // runs per request rather than one per key in the table.
  const prefix = prefixOf(token);
  if (!prefix) {
    throw new GatewayError("unauthorized", "Malformed API key.");
  }

  const candidates = await store.keysByPrefix(prefix);
  for (const candidate of candidates) {
    if (await verifyKey(token, candidate.keyHash)) {
      if (candidate.revokedAt) {
        throw new GatewayError("unauthorized", "This API key has been revoked.");
      }
      // Fire-and-forget: last-used is useful, and not worth failing a request.
      void store.touchKey(candidate.id).catch(() => undefined);
      return {
        orgId: candidate.orgId,
        apiKeyId: candidate.id,
        userId: null,
        scopes: candidate.scopes,
        via: "api-key",
      };
    }
  }

  // Same message and status whether the prefix matched nothing or the secret
  // was wrong — a distinguishable response would confirm prefixes.
  throw new GatewayError("unauthorized", "Invalid API key.");
}

export function requireScope(caller: Caller, scope: string): void {
  if (!caller.scopes.includes(scope)) {
    throw new GatewayError(
      "unauthorized",
      `This key is not scoped for "${scope}".`,
    );
  }
}
