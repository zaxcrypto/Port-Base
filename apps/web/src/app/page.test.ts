import { isValidElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookieGet: vi.fn<(name: string) => { value: string } | undefined>(),
  redirect: vi.fn(),
  liveSession: vi.fn(),
}));

vi.mock("next/font/google", () => ({
  Outfit: () => ({ className: "", variable: "", style: {} }),
  Quicksand: () => ({ className: "", variable: "", style: {} }),
  Instrument_Sans: () => ({ className: "", variable: "", style: {} }),
  Plus_Jakarta_Sans: () => ({ className: "", variable: "", style: {} }),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: mocks.cookieGet })),
}));
vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
vi.mock("next/navigation", () => ({
  redirect: mocks.redirect.mockImplementation((url: string) => {
    const err = new Error(`redirect ${url}`) as Error & { digest?: string };
    err.digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  }),
}));
vi.mock("@/lib/session", () => ({ requireAuthSessionAllowUnverifiedMfa: mocks.liveSession }));

import Home from "./page";

describe("/", () => {
  beforeEach(() => {
    mocks.cookieGet.mockReset().mockReturnValue(undefined);
    mocks.redirect.mockClear();
    mocks.liveSession.mockReset();
  });

  it("redirects a verified signed-in session to the wallet before rendering the landing", async () => {
    mocks.cookieGet.mockImplementation((n) =>
      n === "__Secure-better-auth.session_token" ? { value: "tok" } : undefined,
    );
    mocks.liveSession.mockResolvedValue({ id: "u1" });
    await expect(Home()).rejects.toMatchObject({ digest: expect.stringContaining("/wallet") });
    expect(mocks.liveSession).toHaveBeenCalledTimes(1);
  });

  it("renders the landing for a first-time visitor without touching the session store", async () => {
    const result = await Home();
    expect(isValidElement(result)).toBe(true);
    expect(mocks.liveSession).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("renders the landing when the cookie's session is stale instead of looping", async () => {
    mocks.cookieGet.mockImplementation((n) =>
      n === "better-auth.session_token" ? { value: "dead" } : undefined,
    );
    mocks.liveSession.mockResolvedValue(new Response(null, { status: 401 }));
    const result = await Home();
    expect(isValidElement(result)).toBe(true);
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});
