"use client";

/**
 * Lightweight same-origin tab leader coordinator using a localStorage lease plus
 * BroadcastChannel (with storage-event fallback when BroadcastChannel is unavailable).
 *
 * Only one visible, eligible tab holds leadership at a time; followers receive live
 * updates from the leader instead of opening duplicate SSE streams or polling loops.
 * When the leader hides, locks, or unloads, it steps down immediately so another eligible
 * tab promotes cleanly. In sandboxed iframes or SSR where storage/channels are blocked,
 * the coordinator fails safe to single-tab leader mode.
 */

export interface TabLeader<T = unknown> {
  isLeader(): boolean;
  broadcast(payload: T): void;
  evaluate(): void;
  stepDown(): void;
  dispose(): void;
}

export interface TabLeaderOptions<T> {
  canLead?: () => boolean;
  onRoleChange?: (leader: boolean) => void;
  onMessage?: (payload: T) => void;
  leaseMs?: number;
  heartbeatMs?: number;
}

type LeaseRecord = { tabId: string; expiresAt: number };
type WireEnvelope<T> =
  | { kind: "release"; tabId: string }
  | { kind: "claim"; tabId: string; expiresAt: number }
  | { kind: "data"; tabId: string; payload: T; nonce?: string };

const DEFAULT_LEASE_MS = 12_000;
const DEFAULT_HEARTBEAT_MS = 4_000;

function makeTabId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function defaultCanLead(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

function parseLease(raw: string | null): LeaseRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (
      parsed &&
      typeof parsed.tabId === "string" &&
      parsed.tabId.length > 0 &&
      typeof parsed.expiresAt === "number" &&
      Number.isFinite(parsed.expiresAt)
    ) {
      return { tabId: parsed.tabId, expiresAt: parsed.expiresAt };
    }
  } catch {
    // Corrupt lease record is treated as expired.
  }
  return null;
}

export function createTabLeader<T = unknown>(
  name: string,
  opts: TabLeaderOptions<T> = {},
): TabLeader<T> {
  const leaseKey = `fazer:leader:${name}`;
  const dataKey = `fazer:leader_data:${name}`;
  const channelName = `fazer:leader:${name}`;
  const leaseMs = opts.leaseMs ?? DEFAULT_LEASE_MS;
  const heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const canLead = opts.canLead ?? defaultCanLead;
  const tabId = makeTabId();

  // SSR or environments without window fail safe to single-tab leader.
  if (typeof window === "undefined") {
    return {
      isLeader: () => true,
      broadcast: () => {},
      evaluate: () => {},
      stepDown: () => {},
      dispose: () => {},
    };
  }

  let storageAvailable = true;
  try {
    const probe = `${leaseKey}:probe`;
    window.localStorage.setItem(probe, "1");
    window.localStorage.removeItem(probe);
  } catch {
    storageAvailable = false;
  }

  let channel: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(channelName);
    }
  } catch {
    channel = null;
  }

  // Sandboxed iframe with neither storage nor BroadcastChannel: act as standalone leader.
  if (!storageAvailable && !channel) {
    let standaloneLeader = canLead();
    return {
      isLeader: () => standaloneLeader,
      broadcast: () => {},
      evaluate: () => {
        const next = canLead();
        if (next !== standaloneLeader) {
          standaloneLeader = next;
          opts.onRoleChange?.(standaloneLeader);
        }
      },
      stepDown: () => {
        if (standaloneLeader) {
          standaloneLeader = false;
          opts.onRoleChange?.(false);
        }
      },
      dispose: () => {},
    };
  }

  let disposed = false;
  let leader = false;
  let lastDataNonce = "";

  const setLeader = (next: boolean) => {
    if (next === leader) return;
    leader = next;
    opts.onRoleChange?.(leader);
  };

  const readLease = (): LeaseRecord | null => {
    if (!storageAvailable) return null;
    try {
      return parseLease(window.localStorage.getItem(leaseKey));
    } catch {
      return null;
    }
  };

  const writeLease = (expiresAt: number): boolean => {
    if (!storageAvailable) return true;
    try {
      window.localStorage.setItem(leaseKey, JSON.stringify({ tabId, expiresAt }));
      const verify = parseLease(window.localStorage.getItem(leaseKey));
      return verify?.tabId === tabId;
    } catch {
      return false;
    }
  };

  const clearOwnLease = (): void => {
    if (!storageAvailable) return;
    try {
      const current = readLease();
      if (current?.tabId === tabId) {
        window.localStorage.removeItem(leaseKey);
      }
    } catch {
      // Best-effort cleanup.
    }
  };

  const postEnvelope = (msg: WireEnvelope<T>): void => {
    if (channel) {
      try {
        channel.postMessage(msg);
      } catch {
        // Channel closed or unavailable.
      }
    }
    if (msg.kind === "data" && storageAvailable && !channel) {
      try {
        window.localStorage.setItem(dataKey, JSON.stringify(msg));
      } catch {
        // Storage quota / sandbox failure is non-fatal.
      }
    }
  };

  const evaluate = (): void => {
    if (disposed) return;
    const eligible = canLead();
    const now = Date.now();
    if (!eligible) {
      if (leader) {
        clearOwnLease();
        setLeader(false);
        postEnvelope({ kind: "release", tabId });
      }
      return;
    }

    const existing = readLease();
    if (!existing || existing.tabId === tabId || existing.expiresAt <= now) {
      const expiresAt = now + leaseMs;
      const won = writeLease(expiresAt);
      if (won) {
        const wasLeader = leader;
        setLeader(true);
        if (!wasLeader) {
          postEnvelope({ kind: "claim", tabId, expiresAt });
        }
      } else {
        setLeader(false);
      }
    } else {
      setLeader(false);
    }
  };

  const stepDown = (): void => {
    if (disposed) return;
    const wasLeader = leader;
    clearOwnLease();
    setLeader(false);
    if (wasLeader) {
      postEnvelope({ kind: "release", tabId });
    }
  };

  const broadcast = (payload: T): void => {
    if (disposed) return;
    const nonce = `${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    postEnvelope({ kind: "data", tabId, payload, nonce });
  };

  const handleEnvelope = (raw: unknown): void => {
    if (disposed || typeof raw !== "object" || raw === null) return;
    const msg = raw as Partial<WireEnvelope<T>>;
    if (msg.tabId === tabId) return;
    if (msg.kind === "release") {
      evaluate();
      return;
    }
    if (msg.kind === "claim") {
      if (leader) {
        const current = readLease();
        if (current && current.tabId !== tabId && current.expiresAt > Date.now()) {
          setLeader(false);
        }
      }
      return;
    }
    if (msg.kind === "data" && "payload" in msg) {
      if (typeof msg.nonce === "string") {
        if (msg.nonce === lastDataNonce) return;
        lastDataNonce = msg.nonce;
      }
      opts.onMessage?.(msg.payload as T);
    }
  };

  if (channel) {
    channel.onmessage = (event) => handleEnvelope(event.data);
  }

  const onStorage = (event: StorageEvent) => {
    if (disposed) return;
    if (event.key === leaseKey) {
      evaluate();
      return;
    }
    if (event.key === dataKey && event.newValue) {
      try {
        handleEnvelope(JSON.parse(event.newValue));
      } catch {
        // Ignore malformed storage payload.
      }
    }
  };

  const onPageHide = () => {
    stepDown();
  };

  // Hidden tabs run eligibility through canLead like every other evaluation, so a
  // grace-period consumer may keep the lease briefly while default canLead still releases.
  const onVisibility = () => {
    evaluate();
  };

  window.addEventListener("storage", onStorage);
  window.addEventListener("pagehide", onPageHide);
  document.addEventListener("visibilitychange", onVisibility);

  const heartbeat = setInterval(() => {
    if (disposed) return;
    evaluate();
  }, heartbeatMs);

  // Initial election attempt on creation.
  evaluate();

  return {
    isLeader: () => leader,
    broadcast,
    evaluate,
    stepDown,
    dispose: () => {
      if (disposed) return;
      stepDown();
      disposed = true;
      clearInterval(heartbeat);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibility);
      channel?.close();
      channel = null;
    },
  };
}
