/**
 * Structured logs: one JSON line per event. Fields whose names look secret are always redacted, and
 * free-text fields (messages, errors) are scrubbed of anything shaped like a private key or bearer token,
 * so a secret that slips into an error message never reaches the logs.
 */

const SECRET_NAME = /secret|token|password|passkey|assertion|signature|authorization|cookie|private|api.?key|entity|email/i;
const FREE_TEXT = /^(msg|message|error|cause|reason|detail|details|stack)$/i;
const AUTH_FIELD = /^(?:payment_?pin|pin|otp|totp|recovery_?code|backup_?codes?|code_?verifier)$/i;
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]+@/gi;
const URL_SECRET = /([?&](?:code|state|token|access_token|refresh_token|id_token|api[_-]?key|signature)=)[^&#\s]*/gi;
const HEX_32 = /0x[0-9a-fA-F]{64}\b/g;
const BEARER = /Bearer\s+[A-Za-z0-9._~+/=-]+/g;
// RPC keys embedded in provider URLs/errors (viem's request-failed messages echo the full URL).
const ALCHEMY_KEY_IN_URL = /(\.g\.alchemy\.com\/v2\/)[A-Za-z0-9_-]+/gi;
const RPC_API_KEY = /\b(?:alch_|proapi_)[A-Za-z0-9_-]{6,}\b/g;
// PEM private-key blocks and the DER/PKCS8 base64 blobs used for CDP credentials.
const PEM_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const PKCS8_BLOB = /\b(?:MIG[A-Za-z0-9+/=]{40,}|MC4CAQ[A-Za-z0-9+/=]{20,})\b/g;
// Long base64 runs that contain + or / or end in padding (CDP API key secret shape).
const B64_RUN = /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{64,}={0,2}/g;
const B64_LIKE = /^[A-Za-z0-9+/]*[+/=][A-Za-z0-9+/=]*$/;
const EMAIL_ADDR = /[^\s@]+@[^\s@]+\.[A-Za-z]{2,}/g;

function scrub(text: string): string {
  return text
    .replace(URL_CREDENTIALS, "$1[redacted]@")
    .replace(URL_SECRET, "$1[redacted]")
    .replace(PEM_BLOCK, "[redacted-private-key]")
    .replace(PKCS8_BLOB, "[redacted-key-blob]")
    .replace(HEX_32, "[redacted]")
    .replace(BEARER, "Bearer [redacted]")
    .replace(ALCHEMY_KEY_IN_URL, "$1[redacted]")
    .replace(RPC_API_KEY, "[redacted-api-key]")
    .replace(EMAIL_ADDR, "[redacted-email]")
    .replace(B64_RUN, (m) => (B64_LIKE.test(m) ? "[redacted-b64]" : m));
}

export function redact(value: unknown, key = ""): unknown {
  if (key && (SECRET_NAME.test(key) || AUTH_FIELD.test(key))) return "[redacted]";
  if (typeof value === "string") return FREE_TEXT.test(key) ? scrub(value) : value;
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map((v) => redact(v, key));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, redact(v, k)]));
  }
  return value;
}

type Fields = Record<string, unknown>;

function write(level: "error" | "warn" | "info", msg: string, fields: Fields = {}) {
  const line = JSON.stringify({ level, time: new Date().toISOString(), msg: scrub(msg), ...(redact(fields) as Fields) });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const log = {
  error: (msg: string, fields?: Fields) => write("error", msg, fields),
  warn: (msg: string, fields?: Fields) => write("warn", msg, fields),
  info: (msg: string, fields?: Fields) => write("info", msg, fields),
};
