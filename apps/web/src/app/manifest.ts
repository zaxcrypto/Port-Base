import type { MetadataRoute } from "next";

/** PWA metadata; standalone is required for iOS Home Screen Web Push support. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Fazer",
    short_name: "Fazer",
    description: "Send USDC to anyone and chat on Fazer.",
    start_url: "/wallet",
    display: "standalone",
    background_color: "#0a0c11",
    theme_color: "#0a0c11",
    icons: [
      { src: "/brand/pwa-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/brand/pwa-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/brand/pwa-icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png" },
      { src: "/brand/fazer-icon-3d.svg", sizes: "any", type: "image/svg+xml" },
    ],
  };
}
