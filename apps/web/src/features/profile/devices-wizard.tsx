"use client";

import { Monitor, Smartphone } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { ProfileWizardSheet } from "./profile-wizard-sheet";

interface SessionItem {
  id: string;
  device: string;
  mobile: boolean;
  createdAt: string;
  lastActiveAt: string;
  current: boolean;
}

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "Active now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

/** Shared Devices wizard, lists the signed-in sessions and revokes them remotely. */
export function DevicesWizard({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const [items, setItems] = useState<SessionItem[] | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [confirmingOthers, setConfirmingOthers] = useState(false);
  const [revokingOthers, setRevokingOthers] = useState(false);

  const load = useCallback(() => {
    void fetch("/api/account/sessions", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error("failed");
        const body = (await res.json()) as { sessions?: SessionItem[] };
        setItems(Array.isArray(body?.sessions) ? body.sessions : []);
      })
      .catch(() => {
        toast.error("Couldn't load devices");
        setItems([]);
      });
  }, []);

  // Reset each time the sheet opens (derived-state-on-open pattern).
  const [wasOpen, setWasOpen] = useState(false);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setItems(null);
      setConfirmingOthers(false);
    }
  }

  useEffect(() => {
    if (!isOpen) return;
    load();
  }, [isOpen, load]);

  const revoke = async (id: string) => {
    if (revoking) return;
    setRevoking(id);
    try {
      const res = await fetch(`/api/account/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) {
        toast.error("Couldn't log out device");
        return;
      }
      setItems((prev) => prev?.filter((s) => s.id !== id) ?? null);
      toast.success("Device logged out");
    } catch {
      toast.error("Couldn't log out device");
    } finally {
      setRevoking(null);
    }
  };

  const revokeOthers = async () => {
    if (revokingOthers) return;
    setRevokingOthers(true);
    try {
      const res = await fetch("/api/account/sessions/revoke-others", { method: "POST" });
      if (!res.ok) {
        toast.error("Couldn't log out devices");
        return;
      }
      const body = (await res.json().catch(() => null)) as { revoked?: number } | null;
      setItems((prev) => prev?.filter((s) => s.current) ?? null);
      setConfirmingOthers(false);
      toast.success(`Logged out ${body?.revoked ?? 0} device${(body?.revoked ?? 0) === 1 ? "" : "s"}`);
    } catch {
      toast.error("Couldn't log out devices");
    } finally {
      setRevokingOthers(false);
    }
  };

  const otherCount = items?.filter((s) => !s.current).length ?? 0;

  return (
    <ProfileWizardSheet isOpen={isOpen} onClose={onClose} title="Devices">
      <div className="rounded-2xl border border-border bg-background/60 dark:bg-white/[0.03] fazer-divide overflow-hidden">
        {items === null ? (
          <>
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-3 px-3.5 py-3">
                <Skeleton className="size-9 rounded-full" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-[140px]" />
                  <Skeleton className="h-2.5 w-[90px]" />
                </div>
              </div>
            ))}
          </>
        ) : items.length === 0 ? (
          <p className="px-3.5 py-6 text-center text-[13px] text-muted-foreground">No active devices</p>
        ) : (
          items.map((s) => (
            <div key={s.id} className="flex items-center justify-between gap-3 px-3.5 py-3">
              <div className="flex items-center gap-3 min-w-0">
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted/60 text-muted-foreground">
                  {s.mobile ? (
                    <Smartphone className="size-4" />
                  ) : (
                    <Monitor className="size-4" />
                  )}
                </span>
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-foreground truncate">{s.device}</p>
                  <p className="text-[12px] text-muted-foreground">
                    {s.current ? "This device" : relativeTime(s.lastActiveAt)}
                  </p>
                </div>
              </div>
              {!s.current ? (
                <button
                  type="button"
                  onClick={() => void revoke(s.id)}
                  disabled={revoking === s.id}
                  className="h-8 px-4 rounded-full bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] text-[12px] font-semibold transition-all cursor-pointer active:scale-95 disabled:opacity-60 shrink-0 select-none"
                >
                  {revoking === s.id ? "…" : "Log out"}
                </button>
              ) : null}
            </div>
          ))
        )}
      </div>

      {items !== null && otherCount > 0 ? (
        confirmingOthers ? (
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setConfirmingOthers(false)}
              className="h-11 flex-1 rounded-full bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] text-[13.5px] font-semibold transition-all cursor-pointer active:scale-95 select-none"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void revokeOthers()}
              disabled={revokingOthers}
              className={cn(
                "h-11 flex-1 rounded-full bg-destructive hover:bg-destructive-hover text-white",
                "text-[13.5px] font-semibold transition-all cursor-pointer active:scale-95 disabled:opacity-60 select-none",
              )}
            >
              {revokingOthers ? "Logging out…" : "Confirm"}
            </button>
          </div>
        ) : (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setConfirmingOthers(true)}
              className="h-10 px-6 rounded-full bg-destructive hover:bg-destructive-hover text-white text-[13px] font-semibold tracking-tight transition-all cursor-pointer active:scale-[0.98] select-none shadow-none"
            >
              Log out other devices
            </button>
          </div>
        )
      ) : null}
    </ProfileWizardSheet>
  );
}
