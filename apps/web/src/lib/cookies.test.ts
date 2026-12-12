import { NextResponse } from "next/server";
import { describe, expect, it } from "vitest";
import { flowCookieName, setClaimCookie, setFlowCookie } from "./cookies";

const header = (res: NextResponse) => res.headers.get("set-cookie") ?? "";

describe("cookies", () => {
  it("sends the claim session to the wallet framed on x.com: SameSite=None, Secure, httpOnly", () => {
    for (const site of ["https://dots.example", "http://localhost:3000"]) {
      const res = NextResponse.json({});
      setClaimCookie(res, site, "token", 1800);
      const cookie = header(res);
      expect(cookie).toMatch(/SameSite=none/i);
      expect(cookie).toMatch(/; Secure/i);
      expect(cookie).toMatch(/HttpOnly/i);
    }
  });

  it("keeps X's sign-in cookie Lax, named as before and scoped to /api/x: it only rides X's redirect back", () => {
    const res = NextResponse.json({});
    setFlowCookie(res, "https://dots.example", "x", "token");
    const cookie = header(res);
    expect(cookie).toMatch(/^__Secure-dots_x_flow=/);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Path=\/api\/x;/);
  });

  it("gives every other OAuth platform a cookie of its own, scoped to its own callback", () => {
    expect(flowCookieName("https://dots.example", "farcaster")).toBe("__Secure-dots_farcaster_flow");
    expect(flowCookieName("http://localhost:3000", "x")).toBe("dots_x_flow");
    const res = NextResponse.json({});
    setFlowCookie(res, "https://dots.example", "farcaster", "token");
    expect(header(res)).toMatch(/Path=\/api\/oauth\/farcaster;/);
  });
});
