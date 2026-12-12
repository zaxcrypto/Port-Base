"use client";

import { BadgeCheck, Lock, UserX } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ThemeToggle } from "@/components/theme-toggle";

type PublicProfileResponse =
  | { exists: false }
  | { exists: true; visibility: "private"; username: string }
  | {
      exists: true;
      visibility: "public";
      username: string;
      handle: string;
      displayName: string;
      avatarUrl: string;
      bio: string | null;
      verified: boolean;
    };

/**
 * The standalone public Fazer ID page behind `/@<fazer_id>` and `/u/<fazer_id>`.
 * Public profiles show avatar, name, handle and bio plus a `Pay @<id>` CTA; private
 * profiles render a sanitized "This profile is private" card; unknown handles get a
 * branded "User not found" state. No sensitive personal or financial data ever renders.
 */
export function PublicProfileView({ username }: { username: string }) {
  const [state, setState] = useState<
    | { kind: "loading" }
    | { kind: "not_found" }
    | { kind: "private"; username: string }
    | { kind: "public"; profile: Extract<PublicProfileResponse, { visibility: "public" }> }
  >({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/public-profile/${encodeURIComponent(username)}`, {
          cache: "no-store",
        });
        if (!res.ok) {
          if (!cancelled) setState({ kind: "not_found" });
          return;
        }
        const body = (await res.json()) as PublicProfileResponse;
        if (cancelled) return;
        if (!body.exists) setState({ kind: "not_found" });
        else if (body.visibility === "private") setState({ kind: "private", username: body.username });
        else setState({ kind: "public", profile: body });
      } catch {
        if (!cancelled) setState({ kind: "not_found" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [username]);

  return (
    <main className="relative grid min-h-dvh place-items-center bg-[#f4f5f7] dark:bg-[#080a0f] px-4 py-10">
      <div className="absolute right-4 top-4">
        <ThemeToggle />
      </div>

      <div className="flex w-full max-w-sm flex-col items-center">
        {/* eslint-disable-next-line @next/next/no-img-element -- static brand asset */}
        <img
          src="/brand/fazer-icon-3d.svg?v=2"
          alt="Fazer"
          className="size-14 rounded-[16px] ring-1 ring-black/[0.05] dark:ring-white/10"
        />

        {state.kind === "loading" ? (
          <div className="mt-6 w-full rounded-[28px] border border-black/[0.06] bg-white p-8 dark:border-white/[0.08] dark:bg-[#10131a]">
            <div className="mx-auto size-20 animate-pulse rounded-full bg-black/[0.06] dark:bg-white/[0.08]" />
            <div className="mx-auto mt-4 h-4 w-32 animate-pulse rounded-full bg-black/[0.06] dark:bg-white/[0.08]" />
            <div className="mx-auto mt-2 h-3 w-20 animate-pulse rounded-full bg-black/[0.05] dark:bg-white/[0.06]" />
          </div>
        ) : state.kind === "not_found" ? (
          <div className="mt-6 w-full rounded-[28px] border border-black/[0.06] bg-white px-6 py-10 text-center dark:border-white/[0.08] dark:bg-[#10131a]">
            <div className="mx-auto grid size-14 place-items-center rounded-full bg-black/[0.04] dark:bg-white/[0.06]">
              <UserX className="size-6 text-muted-foreground" />
            </div>
            <h1 className="mt-4 text-[19px] font-semibold tracking-tight text-foreground">
              User not found
            </h1>
            <p className="mt-1 text-[13.5px] text-muted-foreground">
              No Fazer profile exists for @{username}.
            </p>
            <Link
              href="/"
              className="mt-6 inline-flex h-11 items-center rounded-full bg-theme-btn px-6 text-[13.5px] font-semibold text-white transition-all hover:opacity-90 active:scale-95"
            >
              Go to Fazer
            </Link>
          </div>
        ) : state.kind === "private" ? (
          <div className="mt-6 w-full rounded-[28px] border border-black/[0.06] bg-white px-6 py-10 text-center dark:border-white/[0.08] dark:bg-[#10131a]">
            <div className="mx-auto grid size-20 place-items-center rounded-full bg-black/[0.05] dark:bg-white/[0.07]">
              <Lock className="size-7 text-muted-foreground" />
            </div>
            <h1 className="mt-4 text-[19px] font-semibold tracking-tight text-foreground">
              This profile is private
            </h1>
            <p className="mt-1 text-[13.5px] font-medium text-muted-foreground">@{state.username}</p>
            <p className="mx-auto mt-3 max-w-[260px] text-[13px] leading-relaxed text-muted-foreground">
              This Fazer member has chosen to keep their profile hidden.
            </p>
            <Link
              href={`/send?fazer=${encodeURIComponent(state.username)}`}
              className="mt-6 inline-flex h-11 w-full items-center justify-center rounded-full bg-theme-btn text-[13.5px] font-semibold text-white transition-all hover:opacity-90 active:scale-95"
            >
              Pay @{state.username}
            </Link>
          </div>
        ) : (
          <div className="mt-6 w-full rounded-[28px] border border-black/[0.06] bg-white px-6 py-10 text-center shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:border-white/[0.08] dark:bg-[#10131a]">
            {state.profile.avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- profile avatar URL
              <img
                src={state.profile.avatarUrl}
                alt=""
                className="mx-auto size-20 rounded-full object-cover ring-1 ring-black/[0.05] dark:ring-white/10"
              />
            ) : (
              <div className="mx-auto grid size-20 place-items-center rounded-full bg-black/[0.05] text-[24px] font-semibold text-muted-foreground dark:bg-white/[0.07]">
                {state.profile.username.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="mt-4 flex items-center justify-center gap-1.5">
              <h1 className="text-[19px] font-semibold tracking-tight text-foreground">
                {state.profile.displayName}
              </h1>
              {state.profile.verified ? (
                <BadgeCheck className="size-[18px] fill-[#1d9bf0] text-white dark:text-[#10131a]" />
              ) : null}
            </div>
            <p className="mt-0.5 text-[14px] font-medium text-muted-foreground">
              {state.profile.handle}
            </p>
            {state.profile.bio ? (
              <p className="mx-auto mt-3 max-w-[280px] text-[13.5px] leading-relaxed text-foreground/80">
                {state.profile.bio}
              </p>
            ) : null}
            <Link
              href={`/send?fazer=${encodeURIComponent(state.profile.username)}`}
              className="mt-6 inline-flex h-11 w-full items-center justify-center rounded-full bg-theme-btn text-[14px] font-semibold text-white transition-all hover:opacity-90 active:scale-95"
            >
              Pay {state.profile.handle}
            </Link>
          </div>
        )}
      </div>
    </main>
  );
}
