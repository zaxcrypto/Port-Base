"use client";

import { useEffect } from "react";

/**
 * Last-resort error boundary for failures inside the root layout itself. Even here the user
 * must get an interactive recovery action instead of a blank white screen. Inline styles only:
 * the failure may have taken down the stylesheets or providers this page can no longer trust.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[fazer] global error boundary", error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#f4f5f7",
          color: "#0d1017",
          fontFamily: "system-ui, -apple-system, sans-serif",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 16, padding: 24, textAlign: "center" }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- static brand asset */}
          <img src="/brand/fazer-icon-3d.svg?v=2" alt="Fazer" width={48} height={48} style={{ borderRadius: 15 }} />
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Something went wrong</h1>
          <button
            type="button"
            onClick={reset}
            style={{
              height: 44,
              minWidth: 160,
              padding: "0 28px",
              borderRadius: 9999,
              border: "none",
              background: "#33b7dd",
              color: "#ffffff",
              fontSize: 14,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Try again
          </button>
          <button
            type="button"
            // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- the global error boundary replaces the root layout, so the router cannot be trusted; a hard navigation is the resilient escape hatch
            onClick={() => window.location.assign("/")}
            style={{ background: "none", border: "none", color: "#5e6573", fontSize: 13, fontWeight: 500, cursor: "pointer" }}
          >
            Back to Fazer
          </button>
        </div>
      </body>
    </html>
  );
}
