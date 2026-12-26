"use client";

import { Check, Copy, KeyRound, Phone, Plus, RefreshCw, ShieldCheck, Ticket, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Group, Row, RowIcon } from "@/app/(app)/settings/rows";
import { toast } from "@/components/dynamic-island-toast";
import { cn } from "@/lib/utils";

type NetworkModeValue = "testnet" | "mainnet";
type AccessModeValue = "private" | "public";

interface AdminAccessData {
  config: {
    defaultNetworkMode: NetworkModeValue | null;
    mainnetAccessMode: AccessModeValue | null;
    callsGlobalEnabled: boolean;
    callsAdminEnabled: boolean;
    updatedAt: string | null;
  };
  effective: {
    defaultNetworkMode: NetworkModeValue;
    mainnetAccessMode: AccessModeValue;
    callsGlobalEnabled: boolean;
    callsAdminEnabled: boolean;
    envDefaultNetworkMode: NetworkModeValue;
    envMainnetAccessMode: AccessModeValue;
  };
  codes: Array<{
    code: string;
    maxUses: number;
    usedCount: number;
    expiresAt: string | null;
    createdAt: string;
  }>;
}

/** Small segmented pair in the canonical idiom: pure white active pill on porcelain, midnight card in dark. */
function SegmentedPair<T extends string>({
  options,
  value,
  disabled,
  onSelect,
  ariaLabel,
}: {
  options: { value: T; label: string }[];
  value: T;
  disabled?: boolean;
  onSelect: (value: T) => void;
  ariaLabel: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex items-center rounded-full bg-muted p-0.5 border border-border/60"
      onClick={(e) => e.stopPropagation()}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            onClick={() => {
              if (!active) onSelect(option.value);
            }}
            className={cn(
              "h-7 px-3.5 rounded-full text-[12.5px] font-semibold transition-all cursor-pointer select-none whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed",
              active
                ? "bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)]"
                : "text-muted-foreground border border-transparent hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** The Access & Network tab: runtime network toggles and beta invite code management. */
export function AdminAccessClient() {
  const [data, setData] = useState<AdminAccessData | null>(null);
  const [nowMs, setNowMs] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);

  const [customCodeInput, setCustomCodeInput] = useState("");
  const [maxUsesInput, setMaxUsesInput] = useState("1");
  const [expiryInput, setExpiryInput] = useState("");

  // Event-handler reload path (Refresh button, post-mutation refresh) - free to set loading
  // synchronously because it never runs inside an effect.
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/access", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) {
        setError(json?.error?.message ?? "Failed to load access settings");
        return;
      }
      setData(json as AdminAccessData);
      // Captured with the payload rather than read during render, so row expiry rendering stays pure.
      setNowMs(Date.now());
    } catch {
      setError("Network error while loading access settings");
    } finally {
      setLoading(false);
    }
  }, []);

  // The initial fetch inlines its own guarded copy rather than calling load, so the effect body
  // never synchronously sets state (react-hooks/set-state-in-effect) - the same shape the bridge
  // tab uses.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/admin/access", { cache: "no-store" });
        const json = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setError(json?.error?.message ?? "Failed to load access settings");
          return;
        }
        setData(json as AdminAccessData);
        setNowMs(Date.now());
      } catch {
        if (!cancelled) setError("Network error while loading access settings");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function putConfig(payload: Record<string, unknown>, key: string, successLabel: string) {
    setSavingKey(key);
    try {
      const res = await fetch("/api/admin/access", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json?.error?.message ?? "Update failed");
        return;
      }
      toast.success(successLabel);
      await load();
    } finally {
      setSavingKey(null);
    }
  }

  async function createCode() {
    setSavingKey("create-code");
    try {
      const maxUses = Math.max(1, Math.floor(Number(maxUsesInput || "1")));
      const res = await fetch("/api/admin/access/codes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(customCodeInput.trim() ? { code: customCodeInput.trim() } : {}),
          maxUses,
          ...(expiryInput ? { expiresAt: new Date(expiryInput).toISOString() } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json?.error?.message ?? "Could not create invite code");
        return;
      }
      toast.success(`Invite code ${json.code} created`);
      setCustomCodeInput("");
      setMaxUsesInput("1");
      setExpiryInput("");
      await load();
    } finally {
      setSavingKey(null);
    }
  }

  async function revokeCode(code: string) {
    setSavingKey(`revoke:${code}`);
    try {
      const res = await fetch(`/api/admin/access/codes/${encodeURIComponent(code)}`, { method: "DELETE" });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(json?.error?.message ?? "Could not revoke invite code");
        return;
      }
      toast.success("Invite code revoked");
      setConfirmRevoke(null);
      await load();
    } finally {
      setSavingKey(null);
    }
  }

  function copyCode(code: string) {
    void navigator.clipboard?.writeText(code);
    setCopiedKey(code);
    toast.success("Invite code copied");
    setTimeout(() => {
      setCopiedKey((prev) => (prev === code ? null : prev));
    }, 1500);
  }

  if (loading && !data) {
    return (
      <div className="surface rounded-[24px] p-5 text-[14px] text-muted-foreground">
        Loading access settings...
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="surface rounded-[24px] p-5 space-y-3">
        <p className="text-[14px] font-medium text-destructive">{error}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="h-9 px-5 rounded-full bg-theme-btn text-white text-[13px] font-semibold cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-7">
      <div className="flex items-center justify-end px-2">
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="h-8 px-4 rounded-full bg-white text-neutral-900 border border-black/10 dark:bg-[#12151c] dark:text-white dark:border-white/15 text-[12.5px] font-semibold flex items-center gap-1.5 cursor-pointer active:scale-95 transition-all"
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      <Group id="network-access" title="Network Access">
        <Row
          icon={<RowIcon icon={KeyRound} />}
          label={<span className="truncate block">Default Login Network</span>}
          hint="New accounts start on this network until they pick their own in Settings."
          expandable
          end={
            <SegmentedPair
              ariaLabel="Default Login Network"
              value={data.effective.defaultNetworkMode}
              disabled={savingKey === "defaultNetworkMode"}
              onSelect={(mode) =>
                void putConfig(
                  { defaultNetworkMode: mode },
                  "defaultNetworkMode",
                  `New users now land on ${mode === "mainnet" ? "Mainnet" : "Testnet"}`,
                )
              }
              options={[
                { value: "testnet", label: "Testnet" },
                { value: "mainnet", label: "Mainnet" },
              ]}
            />
          }
        />
        <Row
          icon={<RowIcon icon={Ticket} />}
          label={<span className="truncate block">Mainnet Access</span>}
          hint="Private asks for an invite code before mainnet turns on. Public opens it to everyone."
          expandable
          end={
            <SegmentedPair
              ariaLabel="Mainnet Access"
              value={data.effective.mainnetAccessMode}
              disabled={savingKey === "mainnetAccessMode"}
              onSelect={(mode) =>
                void putConfig(
                  { mainnetAccessMode: mode },
                  "mainnetAccessMode",
                  `Mainnet is now ${mode === "public" ? "open to everyone" : "invite-only"}`,
                )
              }
              options={[
                { value: "private", label: "Private" },
                { value: "public", label: "Public" },
              ]}
            />
          }
        />
      </Group>

      <Group id="voice-calls-access" title="Voice Calls">
        <Row
          icon={<RowIcon icon={Phone} />}
          label={<span className="truncate block">Enable Call access (Global users)</span>}
          hint="Allow all signed-in users to place voice calls in chat."
          expandable
          end={
            <SegmentedPair
              ariaLabel="Enable Call access for global users"
              value={data.effective.callsGlobalEnabled ? "on" : "off"}
              disabled={savingKey === "callsGlobalEnabled"}
              onSelect={(val) =>
                void putConfig(
                  { callsGlobalEnabled: val === "on" },
                  "callsGlobalEnabled",
                  `Global voice calls ${val === "on" ? "enabled" : "disabled"}`,
                )
              }
              options={[
                { value: "off", label: "Off" },
                { value: "on", label: "On" },
              ]}
            />
          }
        />
        <Row
          icon={<RowIcon icon={ShieldCheck} />}
          label={<span className="truncate block">Enable Call access (Admins)</span>}
          hint="Allow admin accounts to test voice calls while global access is off."
          expandable
          end={
            <SegmentedPair
              ariaLabel="Enable Call access for admins"
              value={data.effective.callsAdminEnabled ? "on" : "off"}
              disabled={savingKey === "callsAdminEnabled"}
              onSelect={(val) =>
                void putConfig(
                  { callsAdminEnabled: val === "on" },
                  "callsAdminEnabled",
                  `Admin voice calls ${val === "on" ? "enabled" : "disabled"}`,
                )
              }
              options={[
                { value: "off", label: "Off" },
                { value: "on", label: "On" },
              ]}
            />
          }
        />
      </Group>

      <Group id="beta-invite-codes" title="Beta Invite Codes">
        <Row
          icon={<RowIcon icon={Plus} />}
          label={<span className="truncate block">Create Invite Code</span>}
          hint="Custom or auto-generated code, with a use limit and optional expiry."
          expandable
        >
          <div className="mt-3 rounded-2xl border border-border bg-background/60 dark:bg-white/[0.03] p-3.5 grid grid-cols-2 sm:grid-cols-[1.4fr_0.7fr_1fr_auto] gap-2 items-end">
            <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">
              <span className="truncate">Code (blank = auto)</span>
              <input
                type="text"
                value={customCodeInput}
                onChange={(e) => setCustomCodeInput(e.target.value)}
                placeholder="fazer-..."
                aria-label="Custom invite code"
                className="h-9 w-full rounded-xl border border-input bg-card px-2.5 text-[13px] font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring fazer-mono"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">
              <span className="truncate">Max Uses</span>
              <input
                type="number"
                step="1"
                min="1"
                value={maxUsesInput}
                onChange={(e) => setMaxUsesInput(e.target.value)}
                aria-label="Max uses"
                className="h-9 w-full rounded-xl border border-input bg-card px-2.5 text-[13px] font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">
              <span className="truncate">Expiry (optional)</span>
              <input
                type="datetime-local"
                value={expiryInput}
                onChange={(e) => setExpiryInput(e.target.value)}
                aria-label="Expiry"
                className="h-9 w-full rounded-xl border border-input bg-card px-2.5 text-[13px] font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </label>
            <button
              type="button"
              disabled={savingKey === "create-code"}
              onClick={() => void createCode()}
              className="col-span-2 sm:col-span-1 h-9 px-5 rounded-full bg-theme-btn text-white text-[13px] font-semibold cursor-pointer active:scale-95 transition-all"
            >
              {savingKey === "create-code" ? "Creating..." : "Create"}
            </button>
          </div>
        </Row>

        {data.codes.length === 0 ? (
          <Row
            icon={<RowIcon icon={Ticket} />}
            label="No invite codes yet"
            hint="Codes created here can be redeemed from the mainnet access wizard."
            expandable
          />
        ) : (
          data.codes.map((c) => {
            const exhausted = c.usedCount >= c.maxUses;
            const expired = c.expiresAt !== null && new Date(c.expiresAt).getTime() <= nowMs;
            const inactive = exhausted || expired;
            return (
              <Row
                key={c.code}
                icon={<RowIcon icon={Ticket} />}
                label={
                  <span className={cn("fazer-mono truncate block text-[13.5px]", inactive && "text-muted-foreground line-through")}>
                    {c.code}
                  </span>
                }
                hint={`Created ${new Date(c.createdAt).toLocaleDateString()}${c.expiresAt ? ` - expires ${new Date(c.expiresAt).toLocaleDateString()}` : " - no expiry"}${exhausted ? " - exhausted" : expired ? " - expired" : ""}`}
                expandable
                end={
                  <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <span className="text-[12.5px] font-medium text-muted-foreground whitespace-nowrap fazer-num">
                      {c.usedCount}/{c.maxUses}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyCode(c.code)}
                      aria-label={`Copy invite code ${c.code}`}
                      className="size-8 rounded-full border border-border bg-card hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                    >
                      {copiedKey === c.code ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
                    </button>
                    {confirmRevoke === c.code ? (
                      <button
                        type="button"
                        disabled={savingKey === `revoke:${c.code}`}
                        onClick={() => void revokeCode(c.code)}
                        aria-label={`Confirm revoke invite code ${c.code}`}
                        className="h-8 px-3 rounded-full border border-destructive/40 bg-card text-destructive text-[12px] font-semibold hover:bg-destructive/5 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        {savingKey === `revoke:${c.code}` ? "Revoking..." : "Revoke?"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmRevoke(c.code)}
                        aria-label={`Revoke invite code ${c.code}`}
                        className="size-8 rounded-full border border-border bg-card hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-destructive transition-colors cursor-pointer"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    )}
                  </div>
                }
              />
            );
          })
        )}
      </Group>
    </div>
  );
}
