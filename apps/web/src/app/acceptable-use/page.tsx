import type { Metadata } from "next";
import { LegalLayout } from "@/components/legal/legal-layout";
import { acceptableUseDoc } from "@/content/legal/acceptable-use";

export const metadata: Metadata = {
  title: "Acceptable Use Policy | Fazer",
  description: "The conduct rules for Fazer.",
  alternates: { canonical: "/acceptable-use" },
  robots: { index: true, follow: true },
};

export default function Page() {
  return <LegalLayout doc={acceptableUseDoc} />;
}
