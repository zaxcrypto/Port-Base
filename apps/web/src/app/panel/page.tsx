import type { Metadata } from "next";
import { Suspense } from "react";
import { formatUsdc } from "@/lib/chain";
import { DEFAULT_POLICY } from "@/lib/policy";
import { PanelApp, PanelSkeleton } from "./panel-app";
import { PanelTheme } from "./panel-theme";

export const metadata: Metadata = { title: "Fazer" };

/**
 * The Chrome extension's side panel: this page, framed by the extension beside X. It is the website
 * itself, signed in with the website's own session, so every money action stays here.
 */
export default function PanelPage() {
  return (
    <div data-panel-frame className="contents">
      <PanelTheme />
      <Suspense fallback={<PanelSkeleton />}>
        <PanelApp passkeyAbove={formatUsdc(DEFAULT_POLICY.passkeyThreshold)} />
      </Suspense>
    </div>
  );
}
