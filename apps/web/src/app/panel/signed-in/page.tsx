import type { Metadata } from "next";
import { FazerMark3D } from "@/components/wordmark";

export const metadata: Metadata = { title: "Signed in to Fazer" };

/** Where the side panel's sign-in tab lands. The panel notices the new session by itself. */
export default function PanelSignedInPage() {
  return (
    <main className="grid min-h-dvh place-items-center px-6 text-center">
      <div className="max-w-sm">
        <FazerMark3D className="mx-auto block w-20" />
        <h1 className="mt-7 text-[30px] leading-tight font-semibold tracking-[-0.035em]">You&apos;re signed in</h1>
        <p className="mt-3 text-[16px] text-pretty text-muted-foreground">
          Go back to your tab. Fazer is ready to send. You can close this tab.
        </p>
      </div>
    </main>
  );
}
