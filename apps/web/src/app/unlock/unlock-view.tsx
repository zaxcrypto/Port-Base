"use client";

import { useRouter } from "next/navigation";
import { AppLockGate } from "@/components/app-lock-gate";
import { BlurredHomeSkeleton } from "@/components/mfa-lock-gate";
import { useSession } from "@/components/session";
import type { AppLockMethods } from "@/lib/app-lock-state";
import type { SessionUser } from "@/lib/session-state";

export function UnlockView({
  nextPath,
  user,
  methods,
}: {
  nextPath: string;
  user: SessionUser;
  methods?: AppLockMethods;
}) {
  const router = useRouter();
  const { signOut } = useSession();
  const targetPath = nextPath === "/" ? "/wallet" : nextPath;

  return (
    <AppLockGate
      serverLockState="locked"
      serverMethods={methods}
      userId={user.id}
      handle={null}
      avatarUrl={user.avatarUrl}
      onUnlocked={() => router.replace(targetPath)}
      onSignOut={signOut}
    >
      <BlurredHomeSkeleton />
    </AppLockGate>
  );
}
