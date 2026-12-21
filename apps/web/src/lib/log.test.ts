import { describe, expect, it, vi } from "vitest";
import { log, redact } from "./log";

describe("redact", () => {
  it("scrubs provider causes, callback parameters and verification fields", () => {
    const result = redact({
      cause: ["Bearer sample", "postgres://tester:example@localhost/db", "/callback?code=abc&state=xyz"],
      paymentPin: "123456", otp: "654321", codeVerifier: "sample", code: "TIMEOUT",
    });
    expect(result).toEqual({
      cause: ["Bearer [redacted]", "postgres://[redacted]@localhost/db", "/callback?code=[redacted]&state=[redacted]"],
      paymentPin: "[redacted]", otp: "[redacted]", codeVerifier: "[redacted]", code: "TIMEOUT",
    });
  });
  it("hides fields whose names look secret, at any depth", () => {
    expect(
      redact({
        paymentId: "p1",
        apiKey: "k",
        CLAIM_SIGNER_PRIVATE_KEY: "x",
        nested: { authorization: "Bearer abc", cookie: "a=b", passkeyAssertion: "{}", signature: "0x1" },
        list: [{ token: "t" }],
      }),
    ).toEqual({
      paymentId: "p1",
      apiKey: "[redacted]",
      CLAIM_SIGNER_PRIVATE_KEY: "[redacted]",
      nested: { authorization: "[redacted]", cookie: "[redacted]", passkeyAssertion: "[redacted]", signature: "[redacted]" },
      list: [{ token: "[redacted]" }],
    });
  });

  it("hides values that look like private keys or bearer tokens wherever they appear", () => {
    const key = `0x${"ab".repeat(32)}`;
    expect(redact({ message: `failed with ${key} and Bearer abc.def` })).toEqual({ message: "failed with [redacted] and Bearer [redacted]" });
  });

  it("keeps ordinary values, addresses and transaction-hash fields readable", () => {
    const address = "0x000000000000000000000000000000000000b0b0";
    const txHash = `0x${"77".repeat(32)}`;
    expect(redact({ to: address, amount: "25", count: 3, txHash })).toEqual({ to: address, amount: "25", count: 3, txHash });
  });
});

describe("log", () => {
  it("writes one JSON line with level, message and redacted fields", () => {
    const write = vi.spyOn(console, "error").mockImplementation(() => {});
    log.error("send failed", { paymentId: "p1", circleApiKey: "secret" });
    const line = JSON.parse(write.mock.calls[0][0] as string);
    expect(line).toMatchObject({ level: "error", msg: "send failed", paymentId: "p1", circleApiKey: "[redacted]" });
    expect(typeof line.time).toBe("string");
    write.mockRestore();
  });
});

describe("log secret scrubbing (wave 3)", () => {
  it("redacts PEM private-key blocks inside free text", () => {
    const pem = "-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49\n-----END PRIVATE KEY-----";
    const out = redact({ error: `load failed: ${pem} done` }) as { error: string };
    expect(out.error).toBe("load failed: [redacted-private-key] done");
  });

  it("redacts PKCS8/DER base64 blobs and long padded base64 runs", () => {
    const der = "MIG" + "a".repeat(60);
    const apiSecret = Buffer.alloc(70, 7).toString("base64"); // ends with =
    const out = redact({ message: `keys: ${der} and ${apiSecret}` }) as { message: string };
    expect(out.message).not.toContain(der);
    expect(out.message).not.toContain(apiSecret);
    // A plain long alphanumeric run without +,/ or = stays readable.
    const plainId = "a1".repeat(40);
    const out2 = redact({ message: `id ${plainId}` }) as { message: string };
    expect(out2.message).toContain(plainId);
  });

  it("redacts email-shaped substrings and email-named fields, keeps @handles", () => {
    const out = redact({ error: "send to user.person@example.com failed", email: "x@y.co", handle: "@alice", user: "bob" }) as Record<string, string>;
    expect(out.error).toBe("send to [redacted-email] failed");
    expect(out.email).toBe("[redacted]");
    expect(out.handle).toBe("@alice");
    expect(out.user).toBe("bob");
  });
});
