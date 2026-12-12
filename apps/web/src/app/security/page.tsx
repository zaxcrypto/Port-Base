import type { Metadata } from "next";
import { LegalLayout } from "@/components/legal/legal-layout";
import { securityDoc } from "@/content/legal/security";

export const metadata: Metadata = {
  title: "Security & Non-Custodial Model | Fazer",
  description: "How Fazer's non-custodial security model works.",
  alternates: { canonical: "/security" },
  robots: { index: true, follow: true },
};

export default function Page() {
  return <LegalLayout doc={securityDoc} />;
}
