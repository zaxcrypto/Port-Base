import { createHash } from "node:crypto";

/** Computes a deterministic weak ETag from JSON-serializable state. */
export function computeWeakEtag(value: unknown): string {
  const digest = createHash("sha256")
    .update(JSON.stringify(value) ?? "")
    .digest("hex")
    .slice(0, 16);
  return `W/"${digest}"`;
}

export function etagMatches(headerValue: string | null, etag: string): boolean {
  if (!headerValue) return false;
  return headerValue
    .split(",")
    .map((part) => part.trim())
    .some((candidate) => candidate === etag || candidate === "*");
}

/** Responds with 304 Not Modified when If-None-Match matches, otherwise JSON with ETag + no-store. */
export function respondWithEtag(request: Request, payload: unknown, etagInput: unknown = payload): Response {
  const etag = computeWeakEtag(etagInput);
  const headers = { ETag: etag, "Cache-Control": "private, no-store" };
  if (etagMatches(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  return Response.json(payload, { headers });
}
