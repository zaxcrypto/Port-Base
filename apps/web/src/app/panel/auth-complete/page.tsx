import type { Metadata } from "next";
import { AuthCompleteView } from "./auth-complete-view";

export const metadata: Metadata = { title: "Signed in to Fazer" };

export default function AuthCompletePage() {
  return <AuthCompleteView />;
}
