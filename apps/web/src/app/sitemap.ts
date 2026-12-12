import type { MetadataRoute } from "next";
import { LEGAL_LAST_UPDATED_ISO, LEGAL_NAV } from "@/content/legal/meta";

const site = () => process.env.BETTER_AUTH_URL?.trim() || "https://fazer.pro";

/** Public crawlable URLs: the landing page and the legal & policy suite. */
export default function sitemap(): MetadataRoute.Sitemap {
  const base = site();
  const legalUpdated = new Date(LEGAL_LAST_UPDATED_ISO);
  return [
    { url: base, lastModified: legalUpdated },
    ...LEGAL_NAV.map((entry) => ({
      url: `${base}${entry.href}`,
      lastModified: legalUpdated,
    })),
  ];
}
