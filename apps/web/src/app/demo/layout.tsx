import type { Metadata } from "next";

/** Framed product demos for the landing page: local demo state only, never indexed. */
export const metadata: Metadata = {
  title: "Fazer",
  robots: { index: false, follow: false },
};

export default function DemoLayout({ children }: LayoutProps<"/demo">) {
  return children;
}
