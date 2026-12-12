import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiRequest } from "./client";
import { settingsResponse, walletResponse } from "./contract";
import { MOCK } from "./mocks";
import { subscribeMfaStepUp } from "../mfa-step-up-bus";

const fakeFetch = (status: number, body: unknown, contentType = "application/json"): typeof fetch =>
  (async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": contentType },
    })) as typeof fetch;

describe("apiRequest", () => {
  it("returns the parsed body on success", async () => {
    const data = await apiRequest("/api/wallet", walletResponse, {}, fakeFetch(200, MOCK.wallet));
    expect(data.wallet?.balance).toBe("125.5");
  });

  it("throws an ApiError with the server's code and message", async () => {
    const err = await apiRequest(
      "/api/send",
      walletResponse,
      {},
      fakeFetch(403, { error: { code: "PASSKEY_REQUIRED", message: "Confirm with your passkey" } }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 403, code: "PASSKEY_REQUIRED", message: "Confirm with your passkey" });
  });

  it("refuses a success body that does not match the contract", async () => {
    const err = await apiRequest("/api/wallet", walletResponse, {}, fakeFetch(200, { wallet: { balance: 5 } })).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({ code: "INTERNAL" });
  });

  it("turns a non-JSON error page into an ApiError", async () => {
    const err = await apiRequest("/api/wallet", walletResponse, {}, fakeFetch(502, "<html>Bad gateway</html>", "text/html")).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({ status: 502, code: "INTERNAL" });
  });

  it("turns a network failure into an ApiError", async () => {
    const failing = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const err = await apiRequest("/api/wallet", walletResponse, {}, failing).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 0, code: "INTERNAL" });
  });
});

describe("apiRequest, 2FA step-up interception", () => {
  afterEach(() => vi.unstubAllGlobals());

  const stepUp403 = (message = "Two-factor verification is required to authorize this action.") =>
    new Response(JSON.stringify({ error: { code: "STEP_UP_2FA_REQUIRED", message } }), {
      status: 403,
      headers: { "content-type": "application/json" },
    });
  const okSettings = () =>
    new Response(JSON.stringify(MOCK.settings), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  it("retries with x-fazer-step-up-token once the wizard mints a token (Headers never spread away)", async () => {
    vi.stubGlobal("window", {});
    const fetchSpy = vi.fn().mockResolvedValueOnce(stepUp403()).mockResolvedValueOnce(okSettings());
    const unsub = subscribeMfaStepUp((req) => {
      expect(req.actionScope).toBe("settings");
      req.resolve("tok-abc");
    });
    try {
      const data = await apiRequest(
        "/api/settings",
        settingsResponse,
        { method: "PUT", body: "{}" },
        fetchSpy,
      );
      expect(data.settings.dailyLimit).toBeDefined();
      // The whole bug: the retry's Headers instance used to be spread into nothing, so the
      // token never reached the server and every verified save failed with STEP_UP_2FA_REQUIRED.
      const retryHeaders = new Headers(fetchSpy.mock.calls[1][1]?.headers);
      expect(retryHeaders.get("x-fazer-step-up-token")).toBe("tok-abc");
    } finally {
      unsub();
    }
  });

  it("surfaces the server's message when the step-up prompt resolves without a token", async () => {
    vi.stubGlobal("window", {});
    const fetchSpy = vi.fn().mockResolvedValueOnce(stepUp403());
    const unsub = subscribeMfaStepUp((req) => req.resolve(null));
    try {
      const err = await apiRequest(
        "/api/settings",
        settingsResponse,
        { method: "PUT", body: "{}" },
        fetchSpy,
      ).catch((e: unknown) => e);
      expect(err).toMatchObject({
        status: 403,
        code: "STEP_UP_2FA_REQUIRED",
        message: "Two-factor verification is required to authorize this action.",
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      unsub();
    }
  });

  it("a token-scoped retry that still 403s is thrown, never re-prompted", async () => {
    vi.stubGlobal("window", {});
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(stepUp403())
      .mockResolvedValueOnce(stepUp403("Two-factor verification expired or invalid. Please verify again."));
    let prompts = 0;
    const unsub = subscribeMfaStepUp((req) => {
      prompts += 1;
      req.resolve("tok-old");
    });
    try {
      const err = await apiRequest(
        "/api/settings",
        settingsResponse,
        { method: "PUT", body: "{}" },
        fetchSpy,
      ).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: "STEP_UP_2FA_REQUIRED", message: expect.stringContaining("expired or invalid") });
      expect(prompts).toBe(1);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      unsub();
    }
  });
});
