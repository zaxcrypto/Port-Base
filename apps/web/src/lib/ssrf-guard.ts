/**
 * Shared SSRF guards for server-side and server-mediated outbound URLs.
 *
 * Two consumers today:
 * - Web Push subscription endpoints: the server POSTs VAPID-signed pushes to whatever endpoint a
 *   client registers, so the host must be a known browser-vendor push service.
 * - ENS avatar text records: returned to clients for rendering; NFT-type avatar records are never
 *   resolved here because following an attacker's tokenURI is itself a blind SSRF.
 */

/** Push service hosts exactly matched, plus any subdomain of these parents. */
const PUSH_EXACT_HOSTS = new Set([
  "fcm.googleapis.com",
  "push.services.mozilla.com",
  "web.push.apple.com",
]);
const PUSH_PARENT_SUFFIXES = ["notify.windows.com"];

function ipv4Parts(host: string): number[] | null {
  // The WHATWG URL parser already normalizes decimal/hex/octal IPv4 forms into dotted-quad
  // hostnames, so at this point a dotted-quad check covers the encoded forms too.
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => {
    if (!/^\d{1,3}$/.test(p)) return -1;
    return Number.parseInt(p, 10);
  });
  if (nums.some((n) => n < 0 || n > 255)) return null;
  return nums;
}

function isPrivateIpv4(parts: number[]): boolean {
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // RFC1918
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local incl. 169.254.169.254 metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT shared address space
  if (a === 192 && b === 0) return true; // IETF protocol assignments incl. 192.0.0.0/24
  if (a === 192 && b === 88) return true; // 192.88.99/24 deprecated relay anycast
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark testing
  if (a >= 224) return true; // multicast + reserved
  return false;
}

function isPrivateIpv6(host: string): boolean {
  const h = host.toLowerCase();
  if (h === "::1" || h === "::") return true; // loopback / unspecified
  if (h.startsWith("fe80") || h.startsWith("fe90") || h.startsWith("fea0") || h.startsWith("feb0")) return true; // link-local fe80::/10
  if (h.startsWith("fc") || h.startsWith("fd")) return true; // unique-local fc00::/7
  if (h.startsWith("ff")) return true; // multicast
  // IPv4-mapped ::ffff:a.b.c.d reuses the IPv4 rules.
  const mapped = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) {
    const parts = ipv4Parts(mapped[1]);
    if (parts) return isPrivateIpv4(parts);
  }
  return false;
}

/** True when the host is localhost-ish or a private/loopback/link-local/metadata IP literal. */
export function isPrivateOrInternalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (h === "localhost" || h.endsWith(".localhost") || h === "local" || h.endsWith(".internal") || h.endsWith(".lan")) {
    return true;
  }
  const v4 = ipv4Parts(h);
  if (v4) return isPrivateIpv4(v4);
  if (h.includes(":")) return isPrivateIpv6(h);
  return false;
}

function parseHttpsUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  return url;
}

/**
 * Validates a Web Push endpoint against the strict vendor allowlist. Anything else - other hosts,
 * credentials, non-HTTPS, IP literals - is rejected, since browser vendors never issue endpoints
 * outside their own push domains.
 */
export function isAllowedPushEndpoint(raw: string): boolean {
  const url = parseHttpsUrl(raw);
  if (!url) return false;
  const host = url.hostname.toLowerCase();
  if (isPrivateOrInternalHost(host)) return false;
  if (ipv4Parts(host) || host.includes(":")) return false; // push services are never bare IPs
  if (PUSH_EXACT_HOSTS.has(host)) return true;
  return PUSH_PARENT_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

const IPFS_GATEWAY = "https://ipfs.io/ipfs/";
const DATA_IMAGE_MAX_LENGTH = 32_768;
const AVATAR_URL_MAX_LENGTH = 2048;

/**
 * Sanitizes a raw ENS `avatar` text record into a URL safe to hand back to clients.
 *
 * NFT-type records (`eip155:...`) are deliberately unsupported: resolving them means following an
 * attacker-controlled tokenURI server-side, which is the blind SSRF this guard exists to kill.
 * Accepted forms:
 * - `https://` on a public host (no IP literals, no localhost, no credentials)
 * - `ipfs://<cid>[/<path>]` rewritten to the public gateway
 * - small `data:image/{png,jpeg,gif,webp,svg+xml}` URIs
 */
export function sanitizeEnsAvatarRecord(record: string | null | undefined): string | null {
  if (!record) return null;
  const value = record.trim();
  if (!value || value.length > DATA_IMAGE_MAX_LENGTH) return null;

  if (value.startsWith("data:image/")) {
    if (!/^data:image\/(png|jpe?g|gif|webp);base64,[a-zA-Z0-9+/=]+$/.test(value)) return null;
    return value;
  }

  if (value.startsWith("ipfs://")) {
    const rest = value.slice("ipfs://".length);
    // CIDv0 (Qm...) and CIDv1 (b...) are alphanumeric; paths may follow the CID.
    if (!/^[a-zA-Z0-9]+(\/[a-zA-Z0-9._~!$&'()*+,;=:@%/-]*)?$/.test(rest)) return null;
    const rewritten = `${IPFS_GATEWAY}${rest}`;
    return rewritten.length <= AVATAR_URL_MAX_LENGTH ? rewritten : null;
  }

  if (!value.startsWith("https://")) return null;
  if (value.length > AVATAR_URL_MAX_LENGTH) return null;
  const url = parseHttpsUrl(value);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  if (isPrivateOrInternalHost(host)) return null;
  if (ipv4Parts(host) || host.includes(":")) return null;
  return url.toString();
}
