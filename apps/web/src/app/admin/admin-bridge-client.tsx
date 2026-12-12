"use client";

import Image from "next/image";
import {
  Activity,
  Check,
  Copy,
  History,
  RefreshCw,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Group, Row, RowIcon } from "@/app/(app)/settings/rows";
import { toast } from "@/components/dynamic-island-toast";
import { Switch } from "@/components/ui/switch";

interface AdminBridgeData {
  dayUtc: string;
  settings: {
    bridgeEnabled: boolean;
    autoMintEnabled: boolean;
    minAutoMintUsdc: number;
    maxDailyUserAutoMints: number;
    sponsorSolanaAtaRent: boolean;
    gasBufferPct: number;
    treasuryEvmAddress: string | null;
    treasurySolanaAddress: string | null;
  };
  chains: Array<{
    id: string;
    name: string;
    shortName: string;
    icon: string;
    rule: {
      chainId: string;
      enabled: boolean;
      autoMintEnabled: boolean;
      maxSingleMintCents: number;
      dailyCapCents: number;
      minRelayerReserveCents: number;
      platformFeeBps: number;
      recoverGasFee: boolean;
    };
    spend: {
      chainId: string;
      spentCents: number;
      mintCount: number;
    };
    relayer: {
      nativeBalance: string;
      symbol: string;
      address: string | null;
    };
  }>;
  transfers: Array<{
    id: string;
    userId: string;
    burnTxHash: string;
    sourceChain: string;
    destChain: string;
    amountUsdc: string;
    recipient: string;
    isManualClaim: boolean;
    status: "burned" | "minted" | "failed";
    mintTxHash: string | null;
    sponsoredGasUsd: string;
    errorMessage: string | null;
    createdAt: string;
  }>;
  audits: Array<{
    id: string;
    adminEmail: string;
    action: string;
    details: Record<string, unknown>;
    createdAt: string;
  }>;
}

export function AdminBridgeClient() {
  const [data, setData] = useState<AdminBridgeData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  function copyText(value: string, key: string, label: string) {
    void navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    toast.success(`${label} copied`);
    setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1500);
  }

  const [minAutoMintInput, setMinAutoMintInput] = useState("1");
  const [maxUserMintsInput, setMaxUserMintsInput] = useState("5");
  const [gasBufferInput, setGasBufferInput] = useState("15");
  const [treasuryEvmInput, setTreasuryEvmInput] = useState("");
  const [treasurySolInput, setTreasurySolInput] = useState("");
  const [chainDrafts, setChainDrafts] = useState<
    Record<
      string,
      { dailyCapUsd: string; maxSingleMintUsd: string; minReserveUsd: string; platformFeeBps: string }
    >
  >({});

  const applyData = useCallback((typed: AdminBridgeData) => {
    setData(typed);
    setMinAutoMintInput(String(typed.settings.minAutoMintUsdc));
    setMaxUserMintsInput(String(typed.settings.maxDailyUserAutoMints));
    setGasBufferInput(String(typed.settings.gasBufferPct));
    setTreasuryEvmInput(typed.settings.treasuryEvmAddress ?? "");
    setTreasurySolInput(typed.settings.treasurySolanaAddress ?? "");
    const drafts: Record<
      string,
      { dailyCapUsd: string; maxSingleMintUsd: string; minReserveUsd: string; platformFeeBps: string }
    > = {};
    for (const c of typed.chains) {
      drafts[c.id] = {
        dailyCapUsd: (c.rule.dailyCapCents / 100).toFixed(2),
        maxSingleMintUsd: (c.rule.maxSingleMintCents / 100).toFixed(2),
        minReserveUsd: (c.rule.minRelayerReserveCents / 100).toFixed(2),
        platformFeeBps: String(c.rule.platformFeeBps),
      };
    }
    setChainDrafts(drafts);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/bridge", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) {
        setError(json?.error?.message ?? "Failed to load admin bridge policy");
        return;
      }
      applyData(json as AdminBridgeData);
    } catch {
      setError("Network error while loading admin panel");
    } finally {
      setLoading(false);
    }
  }, [applyData]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/admin/bridge", { cache: "no-store" });
        const json = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setError(json?.error?.message ?? "Failed to load admin bridge policy");
          return;
        }
        applyData(json as AdminBridgeData);
      } catch {
        if (!cancelled) setError("Network error while loading admin panel");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyData]);

  async function patchSettings(payload: Record<string, unknown>, key: string, successLabel: string) {
    setSavingKey(key);
    try {
      const res = await fetch("/api/admin/bridge", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "settings", ...payload }),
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

  async function patchChain(
    chainId: string,
    payload: Record<string, unknown>,
    key: string,
    successLabel: string,
  ) {
    setSavingKey(key);
    try {
      const res = await fetch("/api/admin/bridge", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "chain", chainId, ...payload }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json?.error?.message ?? "Chain update failed");
        return;
      }
      toast.success(successLabel);
      await load();
    } finally {
      setSavingKey(null);
    }
  }

  async function retryTransfer(burnTxHash: string) {
    setSavingKey(`retry:${burnTxHash}`);
    try {
      const res = await fetch("/api/admin/bridge/retry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ burnTxHash }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json?.error?.message ?? "Retry mint failed");
        return;
      }
      toast.success("Mint retried and completed");
      await load();
    } finally {
      setSavingKey(null);
    }
  }

  if (loading && !data) {
    return (
      <div className="surface rounded-[24px] p-5 text-[14px] text-muted-foreground">
        Loading bridge controls...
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
      <div className="flex items-center justify-between px-2">
        <span className="text-[13px] font-medium text-muted-foreground">
          UTC Day: {data.dayUtc}
        </span>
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

      <Group id="global-controls" title="Global Bridge Controls">
        <Row
          label={<span className="truncate block">CCTP Bridge Enabled</span>}
          hint="Emergency kill switch. Turning this off blocks all new CCTP burns across every chain."
          expandable
          end={
            <div onClick={(e) => e.stopPropagation()}>
              <Switch
                checked={data.settings.bridgeEnabled}
                disabled={savingKey === "bridgeEnabled"}
                onCheckedChange={(checked) =>
                  void patchSettings({ bridgeEnabled: checked }, "bridgeEnabled", "Bridge status updated")
                }
                aria-label="Toggle CCTP Bridge Enabled"
              />
            </div>
          }
        />
        <Row
          label={<span className="truncate block">Auto-Mint Sponsorship</span>}
          hint="Global sponsorship toggle. When off, every user must claim manually on the destination chain."
          expandable
          end={
            <div onClick={(e) => e.stopPropagation()}>
              <Switch
                checked={data.settings.autoMintEnabled}
                disabled={savingKey === "autoMintEnabled"}
                onCheckedChange={(checked) =>
                  void patchSettings(
                    { autoMintEnabled: checked },
                    "autoMintEnabled",
                    "Auto-mint sponsorship updated",
                  )
                }
                aria-label="Toggle Auto-Mint Sponsorship"
              />
            </div>
          }
        />
        <Row
          label={<span className="truncate block">Sponsor Solana ATA Rent</span>}
          hint="When off, first-time Solana recipients without a USDC ATA must Manual Claim instead of using relayer SOL for account rent."
          expandable
          end={
            <div onClick={(e) => e.stopPropagation()}>
              <Switch
                checked={data.settings.sponsorSolanaAtaRent}
                disabled={savingKey === "sponsorSolanaAtaRent"}
                onCheckedChange={(checked) =>
                  void patchSettings(
                    { sponsorSolanaAtaRent: checked },
                    "sponsorSolanaAtaRent",
                    "Solana ATA rent rule updated",
                  )
                }
                aria-label="Toggle Sponsor Solana ATA Rent"
              />
            </div>
          }
        />
        <Row
          label={<span className="truncate block">Anti-Bot Limits</span>}
          hint="Minimum USDC required for free auto-mint and max free auto-mints per user per UTC day."
          expandable
          end={
            <span className="text-[12.5px] font-medium text-muted-foreground whitespace-nowrap">
              Min ${data.settings.minAutoMintUsdc} · {data.settings.maxDailyUserAutoMints}/day
            </span>
          }
        >
          <div className="mt-3 rounded-2xl border border-border bg-background/60 dark:bg-white/[0.03] p-3.5 grid grid-cols-2 sm:grid-cols-[1fr_1fr_auto] gap-2.5 items-end">
            <label className="flex flex-col gap-1.5 text-[11.5px] font-medium text-muted-foreground">
              <span>Min USDC ($)</span>
              <input
                type="number"
                step="0.5"
                min="0"
                value={minAutoMintInput}
                onChange={(e) => setMinAutoMintInput(e.target.value)}
                className="h-9 w-full rounded-xl border border-input bg-card px-3 text-[13.5px] font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </label>
            <label className="flex flex-col gap-1.5 text-[11.5px] font-medium text-muted-foreground">
              <span>Max Free / Day</span>
              <input
                type="number"
                step="1"
                min="1"
                value={maxUserMintsInput}
                onChange={(e) => setMaxUserMintsInput(e.target.value)}
                className="h-9 w-full rounded-xl border border-input bg-card px-3 text-[13.5px] font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </label>
            <button
              type="button"
              disabled={savingKey === "antiBot"}
              onClick={() =>
                void patchSettings(
                  {
                    minAutoMintUsdc: Number(minAutoMintInput || 0),
                    maxDailyUserAutoMints: Number(maxUserMintsInput || 5),
                  },
                  "antiBot",
                  "Anti-bot limits saved",
                )
              }
              className="col-span-2 sm:col-span-1 h-9 px-6 rounded-full bg-theme-btn text-white text-[13px] font-semibold cursor-pointer active:scale-95 transition-all"
            >
              Save
            </button>
          </div>
        </Row>
        <Row
          label={<span className="truncate block">Fee & Treasury Settings</span>}
          hint="Gas spike buffer (%) added to live gas recovery and optional custom treasury addresses (defaults to relayer)."
          expandable
          end={
            <span className="text-[12.5px] font-medium text-muted-foreground whitespace-nowrap">
              +{data.settings.gasBufferPct}% buffer
            </span>
          }
        >
          <div className="mt-3 rounded-2xl border border-border bg-background/60 dark:bg-white/[0.03] p-3.5 space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <label className="flex flex-col gap-1 text-[11.5px] font-medium text-muted-foreground">
                <span>Gas Buffer (%)</span>
                <input
                  type="number"
                  step="1"
                  min="0"
                  max="200"
                  value={gasBufferInput}
                  onChange={(e) => setGasBufferInput(e.target.value)}
                  className="h-9 w-full rounded-xl border border-input bg-card px-3 text-[13px] font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11.5px] font-medium text-muted-foreground">
                <span>EVM Treasury (optional)</span>
                <input
                  type="text"
                  placeholder="Defaults to EVM relayer"
                  value={treasuryEvmInput}
                  onChange={(e) => setTreasuryEvmInput(e.target.value)}
                  className="h-9 w-full rounded-xl border border-input bg-card px-3 text-[12.5px] fazer-mono text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11.5px] font-medium text-muted-foreground">
                <span>Solana Treasury (optional)</span>
                <input
                  type="text"
                  placeholder="Defaults to Solana relayer"
                  value={treasurySolInput}
                  onChange={(e) => setTreasurySolInput(e.target.value)}
                  className="h-9 w-full rounded-xl border border-input bg-card px-3 text-[12.5px] fazer-mono text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </label>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                disabled={savingKey === "feeTreasury"}
                onClick={() =>
                  void patchSettings(
                    {
                      gasBufferPct: Number(gasBufferInput || 15),
                      treasuryEvmAddress: treasuryEvmInput.trim() || null,
                      treasurySolanaAddress: treasurySolInput.trim() || null,
                    },
                    "feeTreasury",
                    "Fee & treasury settings saved",
                  )
                }
                className="h-9 px-6 rounded-full bg-theme-btn text-white text-[13px] font-semibold cursor-pointer active:scale-95 transition-all"
              >
                Save
              </button>
            </div>
          </div>
        </Row>
      </Group>

      <Group id="chain-rules" title="Chain Rules & Daily Caps">
        {data.chains.map((chain) => {
          const draft = chainDrafts[chain.id] ?? {
            dailyCapUsd: "10.00",
            maxSingleMintUsd: "0.10",
            minReserveUsd: "10.00",
            platformFeeBps: chain.id === "arc" ? "0" : "5",
          };
          const spentUsd = (chain.spend.spentCents / 100).toFixed(2);
          const capUsd = (chain.rule.dailyCapCents / 100).toFixed(2);
          return (
            <Row
              key={chain.id}
              plainIcon
              icon={
                <Image
                  src={chain.icon}
                  alt={chain.shortName}
                  width={28}
                  height={28}
                  className="size-7 rounded-full object-contain"
                />
              }
              label={chain.shortName}
              expandable
              end={
                <span
                  className={`text-[12px] font-semibold whitespace-nowrap ${
                    chain.rule.enabled
                      ? "text-success"
                      : "text-muted-foreground"
                  }`}
                >
                  {chain.rule.enabled ? "Active" : "Paused"}
                </span>
              }
            >
              <div className="pt-2 text-[13px]">
                <div className="rounded-2xl border border-border bg-background/60 dark:bg-white/[0.03] fazer-divide overflow-hidden">
                  <div className="px-3.5 py-2.5 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground truncate">{chain.name}</span>
                      <span className="text-[12px] text-muted-foreground whitespace-nowrap">
                        {chain.relayer.nativeBalance} {chain.relayer.symbol}
                      </span>
                    </div>
                    <div className="text-[12px] text-muted-foreground">
                      Today: ${spentUsd} / ${capUsd} ({chain.spend.mintCount} mints)
                    </div>
                  </div>

                  <div className="flex items-center justify-between px-3.5 py-2.5">
                    <span className="text-foreground font-medium">
                      Enable {chain.shortName} Bridge
                    </span>
                    <Switch
                      checked={chain.rule.enabled}
                      disabled={savingKey === `enable:${chain.id}`}
                      onCheckedChange={(checked) =>
                        void patchChain(
                          chain.id,
                          { enabled: checked },
                          `enable:${chain.id}`,
                          `${chain.shortName} ${checked ? "enabled" : "paused"}`,
                        )
                      }
                      aria-label={`Enable ${chain.shortName} Bridge`}
                    />
                  </div>

                  <div className="flex items-center justify-between px-3.5 py-2.5">
                    <span className="text-foreground font-medium">
                      Free Auto-Mint on {chain.shortName}
                    </span>
                    <Switch
                      checked={chain.rule.autoMintEnabled}
                      disabled={savingKey === `automint:${chain.id}`}
                      onCheckedChange={(checked) =>
                        void patchChain(
                          chain.id,
                          { autoMintEnabled: checked },
                          `automint:${chain.id}`,
                          `${chain.shortName} auto-mint updated`,
                        )
                      }
                      aria-label={`Toggle ${chain.shortName} auto-mint`}
                    />
                  </div>

                  <div className="flex items-center justify-between px-3.5 py-2.5">
                    <span className="text-foreground font-medium">
                      Recover Gas Fee in USDC
                    </span>
                    <Switch
                      checked={chain.rule.recoverGasFee}
                      disabled={savingKey === `recover:${chain.id}`}
                      onCheckedChange={(checked) =>
                        void patchChain(
                          chain.id,
                          { recoverGasFee: checked },
                          `recover:${chain.id}`,
                          `${chain.shortName} gas recovery ${checked ? "enabled" : "free"}`,
                        )
                      }
                      aria-label={`Toggle ${chain.shortName} gas recovery`}
                    />
                  </div>

                  <div className="p-3.5 grid grid-cols-2 sm:grid-cols-[1fr_1fr_1fr_1fr_auto] gap-2 items-end">
                    <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">
                      <span className="truncate">Daily Cap ($)</span>
                      <input
                        type="number"
                        step="1"
                        min="0"
                        value={draft.dailyCapUsd}
                        onChange={(e) =>
                          setChainDrafts((prev) => ({
                            ...prev,
                            [chain.id]: { ...draft, dailyCapUsd: e.target.value },
                          }))
                        }
                        className="h-9 w-full rounded-xl border border-input bg-card px-2.5 text-[13px] font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">
                      <span className="truncate">Max Tx ($)</span>
                      <input
                        type="number"
                        step="0.05"
                        min="0.01"
                        value={draft.maxSingleMintUsd}
                        onChange={(e) =>
                          setChainDrafts((prev) => ({
                            ...prev,
                            [chain.id]: { ...draft, maxSingleMintUsd: e.target.value },
                          }))
                        }
                        className="h-9 w-full rounded-xl border border-input bg-card px-2.5 text-[13px] font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">
                      <span className="truncate">Reserve ($)</span>
                      <input
                        type="number"
                        step="1"
                        min="0"
                        value={draft.minReserveUsd}
                        onChange={(e) =>
                          setChainDrafts((prev) => ({
                            ...prev,
                            [chain.id]: { ...draft, minReserveUsd: e.target.value },
                          }))
                        }
                        className="h-9 w-full rounded-xl border border-input bg-card px-2.5 text-[13px] font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">
                      <span className="truncate">Fee (bps, 5=0.05%)</span>
                      <input
                        type="number"
                        step="1"
                        min="0"
                        max="500"
                        value={draft.platformFeeBps}
                        onChange={(e) =>
                          setChainDrafts((prev) => ({
                            ...prev,
                            [chain.id]: { ...draft, platformFeeBps: e.target.value },
                          }))
                        }
                        className="h-9 w-full rounded-xl border border-input bg-card px-2.5 text-[13px] font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={savingKey === `save:${chain.id}`}
                      onClick={() =>
                        void patchChain(
                          chain.id,
                          {
                            dailyCapUsd: Number(draft.dailyCapUsd || 0),
                            maxSingleMintUsd: Number(draft.maxSingleMintUsd || 0.1),
                            minRelayerReserveUsd: Number(draft.minReserveUsd || 10),
                            platformFeeBps: Number(draft.platformFeeBps || 0),
                          },
                          `save:${chain.id}`,
                          `${chain.shortName} limits saved`,
                        )
                      }
                      className="col-span-2 sm:col-span-1 h-9 px-5 rounded-full bg-theme-btn text-white text-[13px] font-semibold cursor-pointer active:scale-95 transition-all"
                    >
                      Save
                    </button>
                  </div>
                </div>
              </div>
            </Row>
          );
        })}
      </Group>

      <Group id="recent-transfers" title="Recent & Stuck Bridge Transfers">
        {data.transfers.length === 0 ? (
          <Row
            icon={<RowIcon icon={Activity} />}
            label="No bridge transfers yet"
            hint="New CCTP burns will appear here for monitoring and retry."
            expandable
          />
        ) : (
          data.transfers.map((tx) => (
            <Row
              key={tx.id}
              icon={<RowIcon icon={Activity} />}
              label={
                <span className="truncate">
                  {tx.amountUsdc} USDC · {tx.sourceChain} → {tx.destChain}
                </span>
              }
              expandable
              end={
                <span
                  className={`text-[11px] font-semibold uppercase tracking-wider whitespace-nowrap ${
                    tx.status === "minted"
                      ? "text-success"
                      : tx.status === "failed"
                        ? "text-destructive"
                        : "text-[#0284c7] dark:text-[#38bdf8]"
                  }`}
                >
                  {tx.status}
                </span>
              }
            >
              <div className="pt-2 text-[12.5px]">
                <div className="rounded-2xl border border-border bg-background/60 dark:bg-white/[0.03] fazer-divide overflow-hidden">
                  {[
                    { key: `burn:${tx.id}`, label: "Burn Tx", value: tx.burnTxHash },
                    ...(tx.mintTxHash
                      ? [{ key: `mint:${tx.id}`, label: "Mint Tx", value: tx.mintTxHash }]
                      : []),
                    { key: `rcpt:${tx.id}`, label: "Recipient", value: tx.recipient },
                  ].map((item) => (
                    <div
                      key={item.key}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                    >
                      <span className="text-muted-foreground shrink-0">{item.label}</span>
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="fazer-mono text-[12px] text-foreground truncate">
                          {item.value.length > 18
                            ? `${item.value.slice(0, 8)}...${item.value.slice(-6)}`
                            : item.value}
                        </span>
                        <button
                          type="button"
                          onClick={() => copyText(item.value, item.key, item.label)}
                          aria-label={`Copy ${item.label}`}
                          className="size-7 rounded-full border border-border bg-card hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                        >
                          {copiedKey === item.key ? (
                            <Check className="size-3.5 text-success" />
                          ) : (
                            <Copy className="size-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
                  <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                    <span className="text-muted-foreground">Sponsored Gas</span>
                    <span className="font-semibold text-foreground">${tx.sponsoredGasUsd}</span>
                  </div>
                  {tx.errorMessage ? (
                    <div className="px-3.5 py-2.5 text-destructive break-words">
                      {tx.errorMessage}
                    </div>
                  ) : null}
                  {tx.status !== "minted" ? (
                    <div className="px-3.5 py-2.5">
                      <button
                        type="button"
                        disabled={savingKey === `retry:${tx.burnTxHash}`}
                        onClick={() => void retryTransfer(tx.burnTxHash)}
                        className="w-full sm:w-auto h-9 px-5 rounded-full bg-theme-btn text-white text-[12.5px] font-semibold cursor-pointer active:scale-95 transition-all"
                      >
                        {savingKey === `retry:${tx.burnTxHash}` ? "Retrying..." : "Retry Mint"}
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            </Row>
          ))
        )}
      </Group>

      <Group id="audit-logs" title="Admin Audit Log">
        {data.audits.length === 0 ? (
          <Row
            icon={<RowIcon icon={History} />}
            label="No admin actions yet"
            hint="Every settings update or retry action is recorded here."
            expandable
          />
        ) : (
          data.audits.map((log) => (
            <Row
              key={log.id}
              icon={<RowIcon icon={History} />}
              label={<span className="truncate">{log.action}</span>}
              expandable
              end={
                <span className="text-[12px] text-muted-foreground whitespace-nowrap">
                  {new Date(log.createdAt).toLocaleDateString()}
                </span>
              }
            >
              <div className="space-y-1 text-[12.5px] text-muted-foreground">
                <div>
                  {log.adminEmail} · {new Date(log.createdAt).toLocaleString()}
                </div>
                <pre className="text-[11.5px] whitespace-pre-wrap break-all">
                  {JSON.stringify(log.details)}
                </pre>
              </div>
            </Row>
          ))
        )}
      </Group>
    </div>
  );
}
