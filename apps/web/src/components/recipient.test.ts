import { describe, expect, it, vi } from "vitest";
import { fetchSocialLookup } from "./recipient";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("fetchSocialLookup", () => {
  it("resolves a valid recipient on HTTP 200", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, {
        handle: "BuildWithBeast",
        name: "0xBeast",
        avatarUrl: "https://pbs.twimg.com/profile_images/1_normal.jpg",
        onDots: true,
      }),
    );

    const lookup = await fetchSocialLookup("x", "BuildWithBeast", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      retryDelayMs: 5,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(lookup).toEqual({
      status: "found",
      profile: {
        handle: "BuildWithBeast",
        name: "0xBeast",
        avatarUrl: "https://pbs.twimg.com/profile_images/1_200x200.jpg",
        onDots: true,
      },
    });
  });

  it("retries once on an initial 401 auth race and succeeds on the second attempt", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(401, { error: { code: "UNAUTHORIZED", message: "Sign in to continue" } }))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          handle: "BuildWithBeast",
          name: "0xBeast",
          avatarUrl: null,
          onDots: false,
        }),
      );

    const lookup = await fetchSocialLookup("x", "BuildWithBeast", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      retryDelayMs: 5,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(lookup).toEqual({
      status: "found",
      profile: {
        handle: "BuildWithBeast",
        name: "0xBeast",
        avatarUrl: null,
        onDots: false,
      },
    });
  });

  it("retries once when the initial request rejects and returns found if recovery succeeds", async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error("transient network failure"))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          handle: "BuildWithBeast",
          name: "0xBeast",
          avatarUrl: null,
          onDots: false,
        }),
      );

    const lookup = await fetchSocialLookup("x", "BuildWithBeast", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      retryDelayMs: 5,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(lookup.status).toBe("found");
  });

  it("does not retry 404 HANDLE_NOT_FOUND", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(404, { error: { code: "HANDLE_NOT_FOUND", message: "No X account found" } }),
    );

    const lookup = await fetchSocialLookup("x", "missinguser", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      retryDelayMs: 5,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(lookup).toEqual({ status: "missing", bot: null });
  });

  it("returns unknown after both attempts fail with 503", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(503, { error: { code: "X_UNAVAILABLE", message: "Try again" } }),
    );

    const lookup = await fetchSocialLookup("x", "BuildWithBeast", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      retryDelayMs: 5,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(lookup).toEqual({ status: "unknown" });
  });
});
