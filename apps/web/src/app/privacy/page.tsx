import type { Metadata } from "next";
import { LegalLayout } from "@/components/legal/legal-layout";
import { privacyDoc } from "@/content/legal/privacy";

export const metadata: Metadata = {
  title: "Privacy Policy | Fazer",
  description: "How Fazer - the fazer.pro web app and the Fazer Chrome extension - collects, uses, retains and protects your data.",
  alternates: { canonical: "/privacy" },
  robots: { index: true, follow: true },
};

export default function Page() {
  return <LegalLayout doc={privacyDoc} />;
}
