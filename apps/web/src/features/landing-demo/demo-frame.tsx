import type { ReactNode } from "react";
import { DemoInteractionLock } from "./runtime";

/**
 * Document-level settings for a framed demo: phones reserve the status bar and Dynamic Island the
 * landing page's device frame draws over the top of the screen, and nothing shows a scrollbar.
 * A plain <style> so it applies on the first paint, portals (sheets, toasts) included.
 */
export function DemoFrame({ device, children }: { device: "phone" | "desktop" | "panel"; children: ReactNode }) {
  const safeTop = device === "phone" ? "--fz-safe-top:54px;" : "";
  return (
    <>
      <style>{`html{${safeTop}scrollbar-width:none;overflow:hidden}html::-webkit-scrollbar{display:none}body{overflow:hidden}nextjs-portal{display:none!important}[data-drawer-backdrop]{background:rgba(255,255,255,0.2)!important;backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px)}`}</style>
      <DemoInteractionLock />
      {/* Inert from the first server-rendered paint, before hydration; display:contents keeps the shell layout unchanged. */}
      <div inert style={{ display: "contents" }}>
        {children}
      </div>
    </>
  );
}
