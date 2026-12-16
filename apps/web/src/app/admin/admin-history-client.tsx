"use client";

import { Activity, Check, Copy, History, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Group, Row, RowIcon } from "@/app/(app)/settings/rows";
import { toast } from "@/components/dynamic-island-toast";
import { networkModeHeaders } from "@/lib/network-mode-client";

interface Transfer {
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
}

interface Audit {
  id: string;
  adminEmail: string;
  action: string;
  details: Record<string, unknown>;
  createdAt: string;
}

interface HistoryData {
  pageSize: number;
  transfers: Transfer[];
  transfersTotal: number;
  audits: Audit[];
  auditsTotal: number;
}

/**
 * The History tab: bridge transfer operations and the admin audit log, each offset-paginated
 * with its own Load more. Data loads only when the tab first opens - never upfront with /admin.
 */
export function AdminHistoryClient() {
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [transfersTotal, setTransfersTotal] = useState(0);
  const [audits, setAudits] = useState<Audit[]>([]);
  const [auditsTotal, setAuditsTotal] = useState(0);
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

  const fetchWindow = useCallback(async (transfersOffset: number, auditsOffset: number): Promise<HistoryData | null> => {
    try {
      const res = await fetch(`/api/admin/history?transfersOffset=${transfersOffset}&auditsOffset=${auditsOffset}`, {
        cache: "no-store",
        headers: networkModeHeaders(),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json?.error?.message ?? "Failed to load admin history");
        return null;
      }
      return json as HistoryData;
    } catch {
      setError("Network error while loading admin history");
      return null;
    }
  }, []);

  // Event-handler reload path (Refresh button) - free to set loading synchronously because it
  // never runs inside an effect.
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const data = await fetchWindow(0, 0);
    if (data) {
      setTransfers(data.transfers);
      setTransfersTotal(data.transfersTotal);
      setAudits(data.audits);
      setAuditsTotal(data.auditsTotal);
    }
    setLoading(false);
  }, [fetchWindow]);

  // The initial fetch inlines its own guarded copy rather than calling load, so the effect body
  // never synchronously sets state (react-hooks/set-state-in-effect) - the same shape the bridge
  // tab uses.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const data = await fetchWindow(0, 0);
      if (cancelled) return;
      if (data) {
        setTransfers(data.transfers);
        setTransfersTotal(data.transfersTotal);
        setAudits(data.audits);
        setAuditsTotal(data.auditsTotal);
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchWindow]);

  async function loadMoreTransfers() {
    setSavingKey("more-transfers");
    try {
      const data = await fetchWindow(transfers.length, 0);
      if (data) {
        setTransfers((prev) => {
          const seen = new Set(prev.map((t) => t.id));
          return [...prev, ...data.transfers.filter((t) => !seen.has(t.id))];
        });
        setTransfersTotal(data.transfersTotal);
      }
    } finally {
      setSavingKey(null);
    }
  }

  async function loadMoreAudits() {
    setSavingKey("more-audits");
    try {
      const data = await fetchWindow(0, audits.length);
      if (data) {
        setAudits((prev) => {
          const seen = new Set(prev.map((a) => a.id));
          return [...prev, ...data.audits.filter((a) => !seen.has(a.id))];
        });
        setAuditsTotal(data.auditsTotal);
      }
    } finally {
      setSavingKey(null);
    }
  }

  async function retryTransfer(burnTxHash: string) {
    setSavingKey(`retry:${burnTxHash}`);
    try {
      const res = await fetch("/api/admin/bridge/retry", {
        method: "POST",
        headers: networkModeHeaders({ "Content-Type": "application/json" }),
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

  if (loading && transfers.length === 0 && audits.length === 0) {
    return (
      <div className="surface rounded-[24px] p-5 text-[14px] text-muted-foreground">
        Loading history...
      </div>
    );
  }

  if (error && transfers.length === 0 && audits.length === 0) {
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

      <Group id="recent-transfers" title="Recent & Stuck Bridge Transfers">
        {transfers.length === 0 ? (
          <Row
            icon={<RowIcon icon={Activity} />}
            label="No bridge transfers yet"
            hint="New CCTP burns will appear here for monitoring and retry."
            expandable
          />
        ) : (
          <>
            {transfers.map((tx) => (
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
            ))}
            {transfers.length < transfersTotal ? (
              <div className="px-4 py-3 flex justify-center">
                <button
                  type="button"
                  disabled={savingKey === "more-transfers"}
                  onClick={() => void loadMoreTransfers()}
                  className="h-9 px-6 rounded-full border border-border bg-card hover:bg-muted text-[13px] font-semibold text-foreground transition-colors cursor-pointer"
                >
                  {savingKey === "more-transfers"
                    ? "Loading..."
                    : `Load more (${transfers.length} of ${transfersTotal})`}
                </button>
              </div>
            ) : null}
          </>
        )}
      </Group>

      <Group id="audit-logs" title="Admin Audit Log">
        {audits.length === 0 ? (
          <Row
            icon={<RowIcon icon={History} />}
            label="No admin actions yet"
            hint="Every settings update or retry action is recorded here."
            expandable
          />
        ) : (
          <>
            {audits.map((log) => (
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
            ))}
            {audits.length < auditsTotal ? (
              <div className="px-4 py-3 flex justify-center">
                <button
                  type="button"
                  disabled={savingKey === "more-audits"}
                  onClick={() => void loadMoreAudits()}
                  className="h-9 px-6 rounded-full border border-border bg-card hover:bg-muted text-[13px] font-semibold text-foreground transition-colors cursor-pointer"
                >
                  {savingKey === "more-audits"
                    ? "Loading..."
                    : `Load more (${audits.length} of ${auditsTotal})`}
                </button>
              </div>
            ) : null}
          </>
        )}
      </Group>
    </div>
  );
}
