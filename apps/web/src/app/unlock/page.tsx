import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { readServerShellBootstrap } from "@/lib/server-shell-bootstrap";
import { safeNext } from "@/lib/session-state";
import { UnlockView } from "./unlock-view";

export const metadata: Metadata = { title: "Unlock Fazer" };

/** Lock state is request-specific and must never come from a shared prerender. */
export const instant = false;

export default async function UnlockPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  await connection();
  const rawNext = (await searchParams).next;
  const nextPath = safeNext(Array.isArray(rawNext) ? rawNext[0] : rawNext);
  const bootstrap = await readServerShellBootstrap();

  if (!bootstrap.initialUser) redirect("/sign-in");
  if (!bootstrap.appLockLocked) redirect(nextPath);

  return <UnlockView nextPath={nextPath} user={bootstrap.initialUser} methods={bootstrap.appLockMethods} />;
}
