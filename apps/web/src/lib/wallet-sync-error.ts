export interface WalletSyncErrorDetails {
  error: string;
  cause?: string;
  httpStatus?: number;
  providerCode?: string;
  providerMessage?: string;
  host?: string;
}

function extractHost(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) return undefined;
  try {
    return new URL(rawUrl).host || undefined;
  } catch {
    return undefined;
  }
}

function truncate(value: string, max = 240): string {
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

/**
 * Extracts structured, secret-safe diagnostic details from a wallet sync error and its cause chain
 * (Circle SDK / Axios errors, viem RPC errors, UpstreamError wrappers). Never logs URL paths,
 * query strings, API keys, or authorization headers - only the hostname, HTTP status, and error codes.
 */
export function describeWalletSyncError(error: unknown): WalletSyncErrorDetails {
  const topMessage = error instanceof Error ? error.message : String(error ?? "Unknown error");
  const details: WalletSyncErrorDetails = {
    error: truncate(topMessage),
  };

  let cur: unknown = error;
  let deepestMessage: string | undefined;

  for (let depth = 0; depth < 5 && cur != null; depth += 1) {
    const obj = cur as {
      name?: unknown;
      message?: unknown;
      shortMessage?: unknown;
      code?: unknown;
      status?: unknown;
      url?: unknown;
      cause?: unknown;
      config?: { url?: unknown };
      response?: {
        status?: unknown;
        data?: { code?: unknown; message?: unknown };
      };
    };

    if (depth > 0 && typeof obj.message === "string" && obj.message.length > 0) {
      deepestMessage = obj.message;
    }

    if (details.httpStatus === undefined) {
      const status =
        typeof obj.status === "number"
          ? obj.status
          : typeof obj.response?.status === "number"
            ? obj.response.status
            : undefined;
      if (status !== undefined) details.httpStatus = status;
    }

    if (details.providerCode === undefined) {
      const dataCode = obj.response?.data?.code;
      if (typeof dataCode === "string" || typeof dataCode === "number") {
        details.providerCode = String(dataCode);
      } else if (typeof obj.code === "string" || typeof obj.code === "number") {
        details.providerCode = String(obj.code);
      } else if (
        typeof obj.name === "string" &&
        obj.name !== "Error" &&
        obj.name !== "UpstreamError"
      ) {
        details.providerCode = obj.name;
      }
    }

    if (details.providerMessage === undefined) {
      const msg =
        typeof obj.response?.data?.message === "string"
          ? obj.response.data.message
          : typeof obj.shortMessage === "string"
            ? obj.shortMessage
            : undefined;
      if (msg && msg !== topMessage) {
        details.providerMessage = truncate(msg);
      }
    }

    if (details.host === undefined) {
      const host = extractHost(obj.url) ?? extractHost(obj.config?.url);
      if (host) details.host = host;
    }

    cur = obj.cause;
  }

  if (deepestMessage && deepestMessage !== topMessage) {
    details.cause = truncate(deepestMessage);
  }
  if (details.providerMessage && details.providerMessage === details.cause) {
    delete details.providerMessage;
  }

  return details;
}
