import type { Metadata } from "next";
import { LegalLayout } from "@/components/legal/legal-layout";
import { termsDoc } from "@/content/legal/terms";

export const metadata: Metadata = {
  title: "Terms of Service | Fazer",
  description: "The Terms of Service for using Fazer: the fazer.pro web app, the Fazer Chrome extension, and Fazer's Telegram, Discord and X integrations.",
  alternates: { canonical: "/terms" },
  robots: { index: true, follow: true },
};

export default function Page() {
  return <LegalLayout doc={termsDoc} />;
}
