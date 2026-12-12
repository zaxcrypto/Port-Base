import type { z } from "zod";
import type { MfaActionScope } from "@/lib/mfa";
import { extensionFetch } from "@/lib/extension-bridge";
import { MFA_STEP_UP_HEADER, notifyMfaRequired, requestMfaStepUp } from "@/lib/mfa-step-up-bus";
import { NETWORK_MODE_HEADER } from "@/lib/network-mode";
import { readNetworkMode } from "@/lib/network-mode-client";
import { apiErrorBody, type ApiErrorCode } from "./contract";

function inferMfaScope(path: string): MfaActionScope {
  if (path.startsWith("/api/send")) return "send";
  if (path.startsWith("/api/swap")) return "swap";
  if (path.startsWith("/api/bridge")) return "bridge";
  if (path.startsWith("/api/vaults/action")) return "vault";
  if (path.startsWith("/api/gateway")) return "gateway";
  if (path.startsWith("/api/settings")) return "settings";
  if (path.startsWith("/api/auth/2fa")) return "2fa_manage";
  return "security";
}

/** A failed API call. `status` is 0 when the request never reached the server. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Call a Fazer API route and validate the response against its contract schema.
 * Throws ApiError on any failure, so callers never act on a body they did not expect.
 */
export async function apiRequest<S extends z.ZodType>(
  path: string,
  schema: S,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<z.infer<S>> {
  let res: Response;
  try {
    // Headers instances don't spread (no enumerable own props), normalize instead, or the
    // step-up retry's x-fazer-step-up-token would be dropped and the server sees no token.
    const headers = new Headers(init.headers);
    headers.set("accept", "application/json");
    if (!headers.has(NETWORK_MODE_HEADER)) headers.set(NETWORK_MODE_HEADER, readNetworkMode());
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    const runFetch = fetchImpl === fetch ? extensionFetch : fetchImpl;
    res = await runFetch(path, {
      ...init,
      credentials: init.credentials ?? "include",
      cache: init.cache ?? "no-store",
      headers,
    });
  } catch {
    throw new ApiError(0, "INTERNAL", "Could not reach Fazer. Check your connection and try again.");
  }

  const body: unknown = await res.json().catch(() => undefined);

  if (!res.ok) {
    const parsed = apiErrorBody.safeParse(body);
    if (
      parsed.success &&
      res.status === 403 &&
      parsed.data.error.code === "MFA_REQUIRED" &&
      typeof window !== "undefined"
    ) {
      notifyMfaRequired();
    }
    if (
      parsed.success &&
      res.status === 403 &&
      parsed.data.error.code === "STEP_UP_2FA_REQUIRED" &&
      typeof window !== "undefined" &&
      !(new Headers(init.headers).has(MFA_STEP_UP_HEADER))
    ) {
      const token = await requestMfaStepUp(inferMfaScope(path));
      if (token) {
        const retryHeaders = new Headers(init.headers);
        retryHeaders.set(MFA_STEP_UP_HEADER, token);
        return apiRequest(path, schema, { ...init, headers: retryHeaders }, fetchImpl);
      }
    }
    if (res.status === 429 || (parsed.success && parsed.data.error.code === "RATE_LIMITED")) {
      // One frosted-glass notice for any 429, so callers surface a clean message instead of
      // uncaught errors or spinners; the fixed id collapses bursts of parallel limited calls.
      if (typeof window !== "undefined") {
        void import("@/components/dynamic-island-toast")
          .then(({ toast }) => {
            toast.error("Too many requests. Please wait a moment and try again.");
          })
          .catch(() => {});
      }
    }
    if (parsed.success) throw new ApiError(res.status, parsed.data.error.code, parsed.data.error.message);
    throw new ApiError(res.status, "INTERNAL", `Request failed with HTTP ${res.status}`);
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError(res.status, "INTERNAL", "Unexpected response from Fazer");
  return parsed.data;
}
