"use client";

import { ThemeProvider } from "next-themes";
import { usePathname } from "next/navigation";
import { createContext, useContext, useLayoutEffect, useState } from "react";
import { BridgeProvider } from "@/lib/bridge-context";
import { PersonalizationProvider } from "@/lib/personalization";
import { VaultProvider } from "@/features/vaults/vault-context";
import { GatewayProvider } from "@/features/gateway/gateway-context";
import { ChatProvider } from "@/features/chat/chat-context";
import { CallProvider } from "@/features/chat/calls/call-context";
import { CallIsland } from "@/features/chat/calls/call-island";
import { SessionProvider } from "@/components/session";
import { TelegramWebAppProvider } from "@/lib/telegram-context";
import { PushPermissionBanner } from "@/components/push-notifications";
import { TopProgressBar } from "@/components/top-progress-bar";
import { DynamicIslandToastProvider } from "@/components/dynamic-island-toast";
import { QuickSettingsProvider } from "@/components/quick-settings-drawer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { isLandingDemoPath } from "@/features/landing-demo/paths";

type Theme = "light" | "dark";

const ForceTheme = createContext<(theme: Theme | undefined) => void>(() => {});

/**
 * Shows this page in `theme` without saving it. The theme the visitor picks is kept in localStorage,
 * which every Fazer tab shares, the extension's side panel included, so saving here would change them all.
 */
export function useForcedTheme(theme: Theme | null) {
  const force = useContext(ForceTheme);
  useLayoutEffect(() => {
    if (!theme) return;
    force(theme);
    return () => force(undefined);
  }, [theme, force]);
}

/** Push prompts and service-worker maintenance belong to the real app, never to a static demo document. */
function AppPushPermissionBanner() {
  const pathname = usePathname();
  if (isLandingDemoPath(pathname ?? "")) return null;
  return <PushPermissionBanner />;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [forcedTheme, setForcedTheme] = useState<Theme>();
  return (
    // Porcelain (light) is the house look; the toggle switches to Midnight.
    <ThemeProvider
      attribute="class"
      defaultTheme="light"
      enableSystem={false}
      forcedTheme={forcedTheme}
      disableTransitionOnChange
    >
      <ForceTheme.Provider value={setForcedTheme}>
        <PersonalizationProvider>
          <BridgeProvider>
            <VaultProvider>
              <GatewayProvider>
                <ChatProvider>
                  <CallProvider>
                    <CallIsland />
                    <SessionProvider>
                    <TelegramWebAppProvider>
                    <AppPushPermissionBanner />
                    <TooltipProvider delayDuration={300}>
                      <TopProgressBar />
                      <DynamicIslandToastProvider>
                        <QuickSettingsProvider>{children}</QuickSettingsProvider>
                      </DynamicIslandToastProvider>
                    </TooltipProvider>
                    </TelegramWebAppProvider>
                    </SessionProvider>
                  </CallProvider>
                </ChatProvider>
              </GatewayProvider>
            </VaultProvider>
          </BridgeProvider>
        </PersonalizationProvider>
      </ForceTheme.Provider>
    </ThemeProvider>
  );
}
