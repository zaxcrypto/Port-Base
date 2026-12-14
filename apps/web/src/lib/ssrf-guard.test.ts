import { describe, expect, it } from "vitest";
import { isAllowedPushEndpoint, isPrivateOrInternalHost, sanitizeEnsAvatarRecord } from "./ssrf-guard";

describe("isAllowedPushEndpoint", () => {
  it("accepts the browser-vendor push services", () => {
    expect(isAllowedPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isAllowedPushEndpoint("https://push.services.mozilla.com/wpush/v2/abc")).toBe(true);
    expect(isAllowedPushEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(isAllowedPushEndpoint("https://db3.notify.windows.com/w/?token=abc")).toBe(true);
    expect(isAllowedPushEndpoint("https://notify.windows.com/w/?token=abc")).toBe(true);
  });

  it("rejects attacker-controlled and lookalike hosts", () => {
    expect(isAllowedPushEndpoint("https://evil.example.com/push")).toBe(false);
    expect(isAllowedPushEndpoint("https://fcm.googleapis.com.evil.com/")).toBe(false);
    expect(isAllowedPushEndpoint("https://notnotify.windows.com/")).toBe(false);
    expect(isAllowedPushEndpoint("https://evilnotify.windows.com/")).toBe(false);
  });

  it("rejects internal and metadata targets", () => {
    expect(isAllowedPushEndpoint("https://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isAllowedPushEndpoint("https://127.0.0.1:8080/")).toBe(false);
    expect(isAllowedPushEndpoint("https://192.168.1.1/")).toBe(false);
    expect(isAllowedPushEndpoint("https://10.0.0.5/")).toBe(false);
    expect(isAllowedPushEndpoint("https://localhost:3000/")).toBe(false);
    expect(isAllowedPushEndpoint("https://[::1]/")).toBe(false);
  });

  it("rejects non-https, credentials, and bare public IPs", () => {
    expect(isAllowedPushEndpoint("http://fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(isAllowedPushEndpoint("https://user:pass@fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(isAllowedPushEndpoint("https://142.250.72.14/")).toBe(false);
    expect(isAllowedPushEndpoint("javascript:alert(1)")).toBe(false);
  });

  it("rejects numeric-encoded loopback IPv4 forms", () => {
    // WHATWG parsing normalizes decimal/hex IPv4 into dotted form before our checks run.
    expect(isAllowedPushEndpoint("https://2130706433/")).toBe(false);
    expect(isAllowedPushEndpoint("https://0x7f000001/")).toBe(false);
  });
});

describe("isPrivateOrInternalHost", () => {
  it("flags private ranges and localhost", () => {
    for (const h of ["localhost", "foo.localhost", "10.1.2.3", "172.16.0.1", "172.31.9.9", "192.168.0.1", "127.0.0.2", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1"]) {
      expect(isPrivateOrInternalHost(h), h).toBe(true);
    }
  });

  it("flags private IPv6 forms", () => {
    expect(isPrivateOrInternalHost("::1")).toBe(true);
    expect(isPrivateOrInternalHost("fd00::1")).toBe(true);
    expect(isPrivateOrInternalHost("fe80::1")).toBe(true);
    expect(isPrivateOrInternalHost("::ffff:127.0.0.1")).toBe(true);
  });

  it("passes ordinary public hosts", () => {
    expect(isPrivateOrInternalHost("fcm.googleapis.com")).toBe(false);
    expect(isPrivateOrInternalHost("8.8.8.8")).toBe(false);
    expect(isPrivateOrInternalHost("172.15.0.1")).toBe(false);
    expect(isPrivateOrInternalHost("172.32.0.1")).toBe(false);
  });
});

describe("sanitizeEnsAvatarRecord", () => {
  it("accepts direct https avatars on public hosts", () => {
    expect(sanitizeEnsAvatarRecord("https://example.com/avatar.png")).toBe("https://example.com/avatar.png");
    expect(sanitizeEnsAvatarRecord("https://cdn.example.com/a/b.png?x=1")).toBe("https://cdn.example.com/a/b.png?x=1");
  });

  it("rewrites ipfs avatars to the gateway", () => {
    expect(sanitizeEnsAvatarRecord("ipfs://QmSomeCid123")).toBe("https://ipfs.io/ipfs/QmSomeCid123");
    expect(sanitizeEnsAvatarRecord("ipfs://bafybeicid/path/img.png")).toBe("https://ipfs.io/ipfs/bafybeicid/path/img.png");
  });

  it("accepts small data image URIs", () => {
    expect(sanitizeEnsAvatarRecord("data:image/png;base64,iVBORw0KGgo=")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(sanitizeEnsAvatarRecord("data:image/svg+xml;base64,PHN2Zz4=")).toBe(null); // svg is scriptable, excluded
    expect(sanitizeEnsAvatarRecord("data:text/html;base64,PHN2Zz4=")).toBe(null);
  });

  it("drops NFT-type records entirely (no server-side tokenURI resolution)", () => {
    expect(sanitizeEnsAvatarRecord("eip155:1/erc721:0x06012c8cf97BEaD5deAe237070F9587f8E7A266d/771769")).toBe(null);
  });

  it("rejects internal, non-https, and credentialed URLs", () => {
    expect(sanitizeEnsAvatarRecord("http://example.com/a.png")).toBe(null);
    expect(sanitizeEnsAvatarRecord("https://169.254.169.254/latest")).toBe(null);
    expect(sanitizeEnsAvatarRecord("https://192.168.0.1/a.png")).toBe(null);
    expect(sanitizeEnsAvatarRecord("https://localhost/a.png")).toBe(null);
    expect(sanitizeEnsAvatarRecord("https://user:pass@example.com/a.png")).toBe(null);
    expect(sanitizeEnsAvatarRecord("https://1.2.3.4/a.png")).toBe(null); // bare IPs always rejected
    expect(sanitizeEnsAvatarRecord("javascript:alert(1)")).toBe(null);
  });

  it("rejects empty and oversized records", () => {
    expect(sanitizeEnsAvatarRecord(null)).toBe(null);
    expect(sanitizeEnsAvatarRecord("")).toBe(null);
    expect(sanitizeEnsAvatarRecord("https://example.com/" + "a".repeat(3000))).toBe(null);
  });
});
