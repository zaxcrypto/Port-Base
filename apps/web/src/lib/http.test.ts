import { describe, expect, it, vi } from "vitest";
import { guarded } from "./http";
import { SolanaTxError } from "./solana-cctp";

describe("guarded", () => {
  it("passes the handler's response through", async () => {
    const res = await guarded("test", async () => Response.json({ ok: true }, { status: 201 }));
    expect(res.status).toBe(201);
  });

  it("turns an unexpected failure into a 503 without leaking its details", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await guarded("send", async () => {
      throw new Error("ESCROW_ADDRESS missing; secret=abc123");
    });
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
    expect(JSON.stringify(body)).not.toContain("abc123");
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("surfaces actionable SolanaTxError messages instead of generic unavailability", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const insuff = await guarded("bridge/burn", async () => {
      throw new SolanaTxError("InsufficientFunds", "Insufficient USDC balance on Solana", "raw detail");
    });
    expect(insuff.status).toBe(400);
    const insuffBody = await insuff.json();
    expect(insuffBody.error.code).toBe("INSUFFICIENT_BALANCE");
    expect(insuffBody.error.message).toBe("Insufficient USDC balance on Solana");
    expect(JSON.stringify(insuffBody)).not.toContain("raw detail");

    const rent = await guarded("bridge/burn", async () => {
      throw new SolanaTxError(
        "InsufficientSolForRent",
        "Solana gas sponsor is temporarily low on SOL, please try again shortly",
      );
    });
    expect(rent.status).toBe(503);
    const rentBody = await rent.json();
    expect(rentBody.error.code).toBe("SERVICE_UNAVAILABLE");
    expect(rentBody.error.message).toContain("low on SOL");

    log.mockRestore();
  });

  it("rethrows Next.js dynamic prerender bailout errors without logging 503 request failures", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const bailout = Object.assign(new Error("Dynamic server usage"), {
      digest: "DYNAMIC_SERVER_USAGE",
    });

    await expect(
      guarded("account/sessions:get", async () => {
        throw bailout;
      }),
    ).rejects.toBe(bailout);
    expect(log).not.toHaveBeenCalled();

    log.mockRestore();
  });
});
