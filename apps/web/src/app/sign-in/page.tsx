import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { FazerBootScreen } from "@/components/fazer-boot";
import { GoogleLogo } from "@/components/google-logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { Wordmark } from "@/components/wordmark";
import { BrandPanel } from "./brand-panel";
import { SignInForm } from "./sign-in-form";
import { SignInInstallGate } from "./sign-in-install-gate";

export const metadata: Metadata = { title: "Sign in to Fazer" };

export default function SignInPage() {
  return (
    <Suspense fallback={<FazerBootScreen />}>
      <SignInInstallGate>
        <main
          data-palette="purple"
          className="relative grid min-h-dvh p-0 md:p-5 lg:p-6 bg-[#e8ebf2] dark:bg-[#050507]"
        >
      {/* Mobile-only theme switch floating over the brand image */}
      <div className="absolute right-4 top-4 z-30 text-white md:hidden">
        <ThemeToggle />
      </div>
      <div className="mx-auto flex h-screen w-full max-w-[1360px] flex-col overflow-x-hidden overflow-y-auto bg-white supports-[height:100dvh]:h-dvh md:grid md:h-auto md:overflow-hidden md:rounded-[32px] md:border md:border-border/80 md:shadow-[0_28px_80px_-20px_rgba(15,10,30,0.14)] md:grid-rows-1 md:grid-cols-[1.02fr_1fr] lg:grid-cols-[1.05fr_1fr] lg:rounded-[40px] dark:bg-[#07070a] dark:md:border-white/[0.12] dark:md:shadow-[0_32px_90px_-16px_rgba(0,0,0,0.9)]">
        <BrandPanel />
        <section className="relative z-10 -mt-9 shrink-0 flex flex-col rounded-[32px] border-t border-black/[0.08] bg-white px-6 pt-7 pb-[max(24px,env(safe-area-inset-bottom))] md:mt-0 md:pt-8 md:pb-6 md:border-t-0 md:border-l md:py-6 shadow-[-16px_0_40px_-12px_rgba(0,0,0,0.06)] sm:px-10 sm:py-8 lg:rounded-[40px] dark:border-white/[0.1] dark:bg-[#0b0b10] dark:shadow-[-24px_0_56px_-12px_rgba(0,0,0,0.85),inset_1px_1px_0_rgba(255,255,255,0.06)]">
          <header className="hidden items-center justify-between md:flex">
            <Link
              href="/"
              className="rounded-full focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
            >
              <Wordmark />
            </Link>
            <ThemeToggle />
          </header>

          <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-0 md:py-16">
            <h1 className="text-center text-[28px] leading-[1.05] font-semibold tracking-[-0.04em] text-foreground md:text-[clamp(32px,4.2vw,40px)]">
              Sign in to Fazer
            </h1>
            <Suspense
              fallback={
                <div className="mt-6 flex flex-col items-center">
                  <div className="inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-full border border-slate-200 bg-white text-[15px] font-semibold text-slate-900 shadow-sm dark:border-white/[0.14] dark:bg-white/[0.08] dark:text-white">
                    <GoogleLogo className="size-4.5" />
                    <span>Continue with Google</span>
                  </div>
                </div>
              }
            >
              <SignInForm />
            </Suspense>
          </div>

          <div className="mt-7 pt-4 border-t fazer-hairline text-center space-y-2 md:mt-auto md:pt-6 md:border-t-0 md:pb-2">
            <p className="text-[11px] sm:text-[12px] leading-4 text-muted-foreground/85 whitespace-nowrap">
              By continuing, you agree to our{" "}
              <Link href="/terms" prefetch={false} className="font-medium text-foreground/80 hover:text-foreground underline-offset-4 hover:underline">
                Terms
              </Link>{" "}
              &amp;{" "}
              <Link href="/privacy" prefetch={false} className="font-medium text-foreground/80 hover:text-foreground underline-offset-4 hover:underline">
                Privacy
              </Link>
            </p>
            <p className="text-[12px] sm:text-[13px] text-muted-foreground whitespace-nowrap">
              Got paid already?{" "}
              <Link
                prefetch={false}
                href="/instantclaim"
                className="font-semibold text-[#2563eb] dark:text-[#3b82f6] underline-offset-4 hover:underline"
              >
                Claim here
              </Link>
            </p>
          </div>
        </section>
      </div>
    </main>
      </SignInInstallGate>
    </Suspense>
  );
}
