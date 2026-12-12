import { RequireSession } from "@/components/session";
import { redirectIfSetupIncomplete } from "@/lib/setup-guard";
import { CallHost } from "./call-host";

// This shell reads the session server-side to gate unfinished onboarding, so it must
// block on the request instead of prerendering - same as /chat.
export const instant = false;

/**
 * Lightweight voice-call host for the Fazer extension. When Accept is pressed on another
 * website and no Fazer tab is open, the extension lands here (?callId=&callAction=accept)
 * instead of /chat, so the call answers from the global CallProvider behind the neutral
 * skeleton - never the Unlock Encrypted Chat gate. The CallIsland itself draws the UI.
 *
 * This exact App Lock exemption is deliberately narrow: it cannot mount AppShell, because the
 * rail, Quick Actions, promo links and tab bar would all stay interactive on a locked device.
 * The canonical skeleton stays visible even while a signed-out visitor is being redirected.
 */
export default async function CallPage() {
  await redirectIfSetupIncomplete("/call");
  return (
    <RequireSession fallback={<CallHost />}>
      <CallHost />
    </RequireSession>
  );
}
