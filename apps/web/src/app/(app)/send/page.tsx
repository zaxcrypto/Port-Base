import { formatUsdc } from "@/lib/chain";
import { DEFAULT_POLICY } from "@/lib/policy";
import { SendPageClient } from "./send-page-client";

export default function SendPage() {
  return <SendPageClient passkeyAbove={formatUsdc(DEFAULT_POLICY.passkeyThreshold)} />;
}
