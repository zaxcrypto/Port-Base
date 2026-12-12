import { formatUsdc } from "@/lib/chain";
import { HANDLE_PATTERNS, linkRecipient, type Platform } from "@/lib/platforms";
import { DEFAULT_POLICY } from "@/lib/policy";
import { SendPageClient } from "../../send-page-client";

export const instant = false;

export default async function PrefilledSendPage({
  params,
}: {
  params: Promise<{ platform: string; handle: string }>;
}) {
  const { platform, handle } = await params;
  let decodedHandle = handle;
  try {
    decodedHandle = decodeURIComponent(handle);
  } catch {
    decodedHandle = handle;
  }
  const linked = linkRecipient(platform, decodedHandle);
  const validRecipient: { platform: Platform; handle: string } | null =
    linked.handle && HANDLE_PATTERNS[linked.platform].test(linked.handle)
      ? { platform: linked.platform, handle: linked.handle }
      : null;

  return (
    <SendPageClient
      passkeyAbove={formatUsdc(DEFAULT_POLICY.passkeyThreshold)}
      initialRecipient={validRecipient}
    />
  );
}
