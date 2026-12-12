"use client";

import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { ShellBootstrapProvider } from "@/lib/shell-bootstrap-context";
import { DEMO_AVATAR } from "./data";

const DEMO_SHELL = {
  initialUser: { id: "demo", name: "Alex Rivera", email: "alex@fazer.pro", avatarUrl: DEMO_AVATAR },
  appLockLocked: false,
  appLockVerifiedUnlocked: false,
};

/** The real app shell (rail, tab bar, aside) showing the demo identity in its display-only slots. */
export function DemoShell({ currentHref, children }: { currentHref: string; children: ReactNode }) {
  return (
    <ShellBootstrapProvider value={DEMO_SHELL}>
      <AppShell currentHref={currentHref}>{children}</AppShell>
    </ShellBootstrapProvider>
  );
}
