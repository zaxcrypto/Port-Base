"use client";

import { z } from "zod";
import { PrivacyControls } from "@/features/profile/privacy-wizard";
import { useApi } from "@/lib/api/use-api";
import { Group } from "./rows";

const meResponse = z.looseObject({
  user: z.looseObject({
    discoverable: z.boolean().optional(),
    isPrivate: z.boolean().optional(),
  }),
  profile: z.looseObject({
    discoverable: z.boolean().optional(),
    isPrivate: z.boolean().optional(),
    walletPublic: z.boolean().optional(),
  }).optional(),
});

/**
 * Settings -> Privacy: the exact same controls as Profile -> Privacy (PrivacyControls is the single
 * source of truth, zero duplicated logic). State syncs both ways because every write invalidates
 * the shared /api/me and /api/profile caches.
 */
export function PrivacySettings() {
  const { remote } = useApi("/api/me", meResponse);
  const user = remote.status === "ready" ? remote.data.user : null;
  const profile = remote.status === "ready" ? remote.data.profile : null;
  return (
    <Group id="privacy" title="Privacy">
      <PrivacyControls
        discoverable={profile?.discoverable ?? user?.discoverable ?? true}
        isPrivate={profile?.isPrivate ?? user?.isPrivate ?? false}
        walletPublic={profile?.walletPublic ?? false}
      />
    </Group>
  );
}
