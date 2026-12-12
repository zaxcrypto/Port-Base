import type { MetadataRoute } from "next";
import { LEGAL_NAV } from "@/content/legal/meta";

const site = () => process.env.BETTER_AUTH_URL?.trim() || "https://fazer.pro";

/**
 * Crawl policy: the landing page and the public legal suite are indexable; the app,
 * panel, claim flows, framed demos and every API route stay out of search indexes.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: ["/", ...LEGAL_NAV.map((entry) => entry.href)],
      disallow: [
        "/api/",
        "/panel",
        "/demo/",
        "/verify/",
        "/unlock",
        "/setup",
        "/claim",
        "/instantclaim",
        "/refunds",
        "/wallet",
        "/send",
        "/bridge",
        "/swap",
        "/vaults",
        "/gateway",
        "/chat",
        "/settings",
        "/activity",
        "/profile",
        "/call",
        "/sign-in",
        "/telegram/",
        "/tma/",
        "/u/",
        "/@",
        "/admin",
      ],
    },
    sitemap: `${site()}/sitemap.xml`,
  };
}
