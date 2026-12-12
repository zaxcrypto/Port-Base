import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTabLeader } from "./tab-leader";

class FakeBroadcastChannel {
  static channels = new Map<string, Set<FakeBroadcastChannel>>();
  onmessage: ((event: MessageEvent) => void) | null = null;
  readonly name: string;

  constructor(name: string) {
    this.name = name;
    let set = FakeBroadcastChannel.channels.get(name);
    if (!set) {
      set = new Set();
      FakeBroadcastChannel.channels.set(name, set);
    }
    set.add(this);
  }

  postMessage(data: unknown): void {
    const peers = FakeBroadcastChannel.channels.get(this.name);
    if (!peers) return;
    for (const peer of peers) {
      if (peer !== this) {
        peer.onmessage?.({ data } as MessageEvent);
      }
    }
  }

  close(): void {
    FakeBroadcastChannel.channels.get(this.name)?.delete(this);
  }
}

describe("createTabLeader", () => {
  const storage = new Map<string, string>();
  const listeners = new Map<string, Set<EventListener>>();

  beforeEach(() => {
    vi.useFakeTimers();
    storage.clear();
    listeners.clear();
    FakeBroadcastChannel.channels.clear();

    const fakeWindow = {
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, v);
        },
        removeItem: (k: string) => {
          storage.delete(k);
        },
      },
      addEventListener: (type: string, fn: EventListener) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn);
      },
    };
    const fakeDocument = {
      visibilityState: "visible",
      addEventListener: fakeWindow.addEventListener,
      removeEventListener: fakeWindow.removeEventListener,
    };

    vi.stubGlobal("window", fakeWindow);
    vi.stubGlobal("document", fakeDocument);
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("elects a single leader across two tabs and delivers broadcasts to the follower", () => {
    const receivedByB: Array<{ value: number }> = [];
    const tabA = createTabLeader<{ value: number }>("wallet-test", { leaseMs: 10_000, heartbeatMs: 3_000 });
    const tabB = createTabLeader<{ value: number }>("wallet-test", {
      leaseMs: 10_000,
      heartbeatMs: 3_000,
      onMessage: (msg) => receivedByB.push(msg),
    });

    expect(tabA.isLeader()).toBe(true);
    expect(tabB.isLeader()).toBe(false);

    tabA.broadcast({ value: 42 });
    expect(receivedByB).toEqual([{ value: 42 }]);

    tabA.dispose();
    tabB.dispose();
  });

  it("promotes the follower immediately when the leader steps down", () => {
    const roleChangesB: boolean[] = [];
    const tabA = createTabLeader("failover-test", { leaseMs: 10_000, heartbeatMs: 3_000 });
    const tabB = createTabLeader("failover-test", {
      leaseMs: 10_000,
      heartbeatMs: 3_000,
      onRoleChange: (leader) => roleChangesB.push(leader),
    });

    expect(tabA.isLeader()).toBe(true);
    expect(tabB.isLeader()).toBe(false);

    tabA.stepDown();
    expect(tabA.isLeader()).toBe(false);
    expect(tabB.isLeader()).toBe(true);
    expect(roleChangesB).toEqual([true]);

    tabA.dispose();
    tabB.dispose();
  });

  it("prevents ineligible (hidden or locked) tabs from taking leadership", () => {
    let locked = true;
    const tabA = createTabLeader("locked-test", {
      canLead: () => !locked,
      leaseMs: 10_000,
      heartbeatMs: 3_000,
    });

    expect(tabA.isLeader()).toBe(false);

    locked = false;
    tabA.evaluate();
    expect(tabA.isLeader()).toBe(true);

    locked = true;
    tabA.evaluate();
    expect(tabA.isLeader()).toBe(false);

    tabA.dispose();
  });

  it("fails over cleanly after an abandoned lease expires", () => {
    storage.set("fazer:leader:expired-test", JSON.stringify({ tabId: "dead-tab", expiresAt: Date.now() + 5_000 }));
    const tabA = createTabLeader("expired-test", { leaseMs: 10_000, heartbeatMs: 3_000 });
    expect(tabA.isLeader()).toBe(false);

    vi.advanceTimersByTime(6_000);
    expect(tabA.isLeader()).toBe(true);
    tabA.dispose();
  });
});
