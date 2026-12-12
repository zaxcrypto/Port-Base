"use client";

import { createContext, useContext } from "react";
import type { ServerShellBootstrap } from "./server-shell-bootstrap";

const EMPTY_BOOTSTRAP: ServerShellBootstrap = { initialUser: null, appLockLocked: false, appLockVerifiedUnlocked: false };
const Context = createContext<ServerShellBootstrap>(EMPTY_BOOTSTRAP);

/** Display-only identity bootstrap supplied by the dynamic protected server layout. */
export function ShellBootstrapProvider({
  value,
  children,
}: {
  value: ServerShellBootstrap;
  children: React.ReactNode;
}) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useShellBootstrap(): ServerShellBootstrap {
  return useContext(Context);
}
