import { unstable_rethrow } from "next/navigation";
import type { ZodError } from "zod";
import type { ApiErrorCode } from "./api/contract";
import type { MockResult } from "./api/mocks";
import { ensureDbWarm } from "@/db/client";
import { EnvironmentConfigError } from "./env";
import { log } from "./log";
import { UpstreamError, WalletNotAccessibleError } from "./upstream";

/** Shared error shape for every API route: { error: { code, message } }. */
export function apiError(status: number, code: ApiErrorCode, message: string, extra?: Record<string, unknown>) {
  return Response.json({ error: { code, message, ...extra } }, { status });
}

export function badRequest(error: ZodError) {
  return apiError(400, "BAD_REQUEST", "Invalid request", { issues: error.issues });
}

/** Stub response for routes whose behaviour is specified but not built yet. */
export function notImplemented(feature: string, steps: string[]) {
  return apiError(501, "NOT_IMPLEMENTED", `${feature} is not wired yet`, { steps });
}

/** Serve a fixture from src/lib/api/mocks.ts. */
export function mockResponse(result: MockResult) {
  return Response.json(result.body, { status: result.status });
}

/** Ensures authenticated API responses are never cached by browsers or CDNs across accounts. */
function withPrivateNoStore(response: Response): Response {
  if (response.headers.has("cache-control")) return response;
  try {
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch {
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "private, no-store");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
}

/**
 * Run a route handler, turning an unexpected failure (missing configuration, the database or a provider
 * down) into a 503. The details go to the server log only, never to the client.
 */
export async function guarded(label: string, handler: () => Promise<Response>, options?: { deferDbWarm?: boolean }): Promise<Response> {
  try {
    // Wake the pooler before auth/session reads: a cold first query used to die halfway
    // through a handler as an opaque 503, here it just costs a retryable `select 1`.
    if (!options?.deferDbWarm) await ensureDbWarm();
    return withPrivateNoStore(await handler());
  } catch (error) {
    // Let Next.js handle its own control-flow errors (e.g. connection(), cookies(), headers()
    // dynamic bailouts during static generation) instead of logging them as 503 request failures.
    unstable_rethrow(error);
    // drizzle wraps driver errors as "Failed query: ..." and hides the real Postgres error on
    // .cause, log both so pooler/statement failures are diagnosable.
    const cause = error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
    const refId = crypto.randomUUID().slice(0, 8);
    log.error("request failed", {
      route: label,
      refId,
      error: error instanceof Error ? error.message : String(error),
      ...(cause !== undefined
        ? { cause: cause instanceof Error ? cause.message : String(cause) }
        : {}),
    });
    // Surface structured actionable SolanaTxError messages cleanly instead of masking them as generic 503s.
    if (
      error &&
      typeof error === "object" &&
      "name" in error &&
      (error as { name?: unknown }).name === "SolanaTxError" &&
      "userMessage" in error &&
      typeof (error as { userMessage?: unknown }).userMessage === "string"
    ) {
      const solErr = error as { code?: string; userMessage: string };
      const status =
        solErr.code === "InsufficientFunds" || solErr.code === "AccountNotFound" ? 400 : 503;
      const apiCode: ApiErrorCode =
        solErr.code === "InsufficientFunds"
          ? "INSUFFICIENT_BALANCE"
          : status === 400
            ? "BAD_REQUEST"
            : "SERVICE_UNAVAILABLE";
      return apiError(status, apiCode, solErr.userMessage, { refId });
    }
    // The private-beta backstop in the mainnet wallet-creation funnel surfaces as the same clean
    // 403 the route-level guards return. Name-matched (not instanceof) because beta-access imports
    // apiError from this module - a direct import here would cycle.
    if (error instanceof Error && error.name === "MainnetBetaAccessRequiredError") {
      return apiError(403, "MAINNET_BETA_ACCESS_REQUIRED", error.message, { refId });
    }
    if (error instanceof WalletNotAccessibleError) {
      log.warn("wallet not accessible at provider", { route: label, refId, mode: error.mode, code: "WALLET_NOT_ACCESSIBLE" });
      return apiError(409, "WALLET_NOT_ACCESSIBLE", `${error.message} (Ref: ${refId})`, { refId });
    }
    if (error instanceof EnvironmentConfigError) {
      const msg =
        error.mode === "mainnet"
          ? "Mainnet payments are not configured yet. Switch to Testnet Mode in Settings to continue."
          : "Testnet payments are not configured yet. Please try again shortly.";
      return apiError(503, "SERVICE_UNAVAILABLE", msg, { refId });
    }
    const base =
      error instanceof UpstreamError
        ? error.message
        : "Fazer is temporarily unavailable. Try again in a moment.";
    return apiError(503, "SERVICE_UNAVAILABLE", `${base} (Ref: ${refId})`, { refId });
  }
}
