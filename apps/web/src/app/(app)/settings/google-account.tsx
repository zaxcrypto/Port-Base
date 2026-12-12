"use client";

import { GoogleLogo } from "@/components/google-logo";
import { useSession } from "@/components/session";
import { Button } from "@/components/ui/button";
import { Row } from "./rows";

/** The Google account the session belongs to. */
export function GoogleAccountRow() {
  const { session, signOut } = useSession();
  const label = (
    <span className="font-semibold text-[15px] text-foreground truncate max-w-[200px] sm:max-w-none">
      {session.status === "signed-in" ? session.user.email : "Google"}
    </span>
  );

  // Sign out stays reachable through an unavailable session check: signOut clears client state
  // locally even when the API can't confirm the session.
  const canSignOut = session.status === "signed-in" || session.status === "unavailable";
  const end = canSignOut ? (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      onClick={() => signOut()}
      className="h-8 rounded-full px-3.5 text-[13px] font-semibold text-destructive hover:bg-destructive/10 border border-destructive/25 hover:text-destructive cursor-pointer transition-colors"
    >
      Sign out
    </Button>
  ) : null;

  return (
    <Row
      plainIcon
      icon={
        <span className="size-8 rounded-[24%] bg-white dark:bg-card flex items-center justify-center shadow-xs border border-border/60 shrink-0">
          <GoogleLogo className="size-4" />
        </span>
      }
      label={label}
      end={end}
    />
  );
}
