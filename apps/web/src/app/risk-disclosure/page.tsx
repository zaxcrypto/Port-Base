import type { Metadata } from "next";
import { LegalLayout } from "@/components/legal/legal-layout";
import { riskDisclosureDoc } from "@/content/legal/risk-disclosure";

export const metadata: Metadata = {
  title: "Risk Disclosure | Fazer",
  description: "The material risks of using Fazer and the digital assets, protocols and networks it interfaces with.",
  alternates: { canonical: "/risk-disclosure" },
  robots: { index: true, follow: true },
};

export default function Page() {
  return <LegalLayout doc={riskDisclosureDoc} />;
}
