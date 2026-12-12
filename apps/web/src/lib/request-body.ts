/**
 * Bounded request-body reads for unauthenticated endpoints (webhooks, callbacks). Next.js route
 * handlers impose no body size limit of their own, so a forged POST can otherwise make the server
 * buffer megabytes per request before signature validation ever runs - a memory-exhaustion amplifier.
 * The declared Content-Length is checked first (cheap reject, stream untouched); the read itself is
 * byte-counted, so a lying or chunked body is cut off at the same cap.
 */
export type CappedBody = { ok: true; text: string } | { ok: false; reason: "too_large" };

export async function readBodyCapped(request: Request, maxBytes: number): Promise<CappedBody> {
  const declared = Number(request.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, reason: "too_large" };
  if (!request.body) {
    // Already-consumed or bodyless request: fall back to text(), still capped by length above.
    const text = await request.text().catch(() => "");
    return text.length > maxBytes ? { ok: false, reason: "too_large" } : { ok: true, text };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "too_large" };
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

/** 64 KiB covers every legitimate webhook payload these endpoints serve (Circle/Discord/Telegram/QStash). */
export const MAX_WEBHOOK_BODY_BYTES = 64 * 1024;
