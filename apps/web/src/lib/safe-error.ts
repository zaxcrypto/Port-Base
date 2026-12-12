import { redactRpcSecrets } from "./rpc";

const URL_RE = /https?:\/\/\S+/gi;
const MAX_LENGTH = 300;

/**
 * Turns an upstream error (viem, fetch, bundler, RPC) into text that is safe to send to the
 * client: RPC secrets are redacted, embedded URLs are stripped, and the message is capped so
 * a verbose upstream dump can never smuggle endpoints or keys into an API response.
 */
export function publicErrorMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  let text = redactRpcSecrets(raw)
    .replace(URL_RE, "[url]")
    .replace(/[-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length > MAX_LENGTH) text = `${text.slice(0, MAX_LENGTH).trimEnd()}...`;
  return text || fallback;
}
