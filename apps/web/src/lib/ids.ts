import { createHash } from "node:crypto";

/**
 * A UUID (v4 format, as Circle's idempotency keys require) derived from a name, so the same name always
 * gives the same key and every retry of an operation reaches Circle as the same request.
 */
export function deterministicUuid(name: string): string {
  const b = createHash("sha256").update(name).digest();
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.subarray(0, 16).toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
