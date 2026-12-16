"use client";

import { Waypoints } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { BetaAccessWizard } from "@/components/beta-access-wizard";
import { toast } from "@/components/dynamic-island-toast";
import { useSession } from "@/components/session";
import { Switch } from "@/components/ui/switch";
import { ApiError, apiRequest } from "@/lib/api/client";
import { networkModeRequest, networkModeResponse } from "@/lib/api/contract";
import type { NetworkMode } from "@/lib/network-mode";
import {
  beginNetworkModeMutation,
  endNetworkModeMutation,
  extensionWorkerBridgesMode,
  lastNetworkModeLocalWriteAt,
  useNetworkMode,
  writeNetworkMode,
} from "@/lib/network-mode-client";
import { Group, Row, RowIcon } from "./rows";

const subscribe = () => () => {};

/** Dedicated Settings section with a clean Mainnet Mode switch above Delete Account. */
export function NetworkModeSection() {
  const mounted = useSyncExternalStore(subscribe, () => true, () => false);
  const [networkMode] = useNetworkMode();
  const [saving, setSaving] = useState(false);
  const [betaWizardOpen, setBetaWizardOpen] = useState(false);
  const { session, refresh } = useSession();
  // Testnet is open to everyone; the private beta gate holds only the mainnet switch. The
  // session's betaRequired flag is the client hint for opening the invite-code wizard before
  // the toggle even attempts the switch - the server's 403 remains the hard truth either way.
  const mainnetGated = session.status === "signed-in" && session.betaRequired === true;

  useEffect(() => {
    let cancelled = false;
    const fetchStartedAt = Date.now();
    apiRequest("/api/settings/network-mode", networkModeResponse, { cache: "no-store" })
      .then((body) => {
        // A preference read started before the user's newest local write must never clobber it.
        // When the extension bridges this browser the worker is the fresher authority - applying
        // the persisted preference here would flip the user's fresh toggle back mid-save.
        if (
          !cancelled &&
          body.networkMode !== networkMode &&
          lastNetworkModeLocalWriteAt() <= fetchStartedAt &&
          !extensionWorkerBridgesMode()
        ) {
          writeNetworkMode(body.networkMode, { remote: true });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // Server preference is read once on mount; local BroadcastChannel owns subsequent updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function performSwitch(next: NetworkMode) {
    if (next === networkMode || saving) return;
    const previous = networkMode;
    setSaving(true);
    toast.loading(next === "mainnet" ? "Switching to Mainnet..." : "Switching to Testnet...", {
      id: "network-mode-switch",
      duration: 15_000,
    });
    // Lock out every remote mode application while the persist is in flight: worker pushes and
    // hydration reads carrying the pre-toggle preference are in flight right now by construction,
    // and any one of them landing would revert the optimistic write and re-fire the sync effects
    // downstream - exactly the ping-pong seed. The settle window lets those echoes drain before
    // remote convergence resumes.
    beginNetworkModeMutation();
    writeNetworkMode(next);
    try {
      await apiRequest("/api/settings/network-mode", networkModeResponse, {
        method: "PUT",
        body: JSON.stringify(networkModeRequest.parse({ networkMode: next })),
      });
      toast.success(next === "mainnet" ? "Mainnet on" : "Testnet on", { id: "network-mode-switch" });
    } catch (error) {
      // The revert is a genuine local write, so it moves the intent clock and reports like one:
      // every other surface must follow the rollback instead of fighting it with the stale echo.
      writeNetworkMode(previous);
      if (
        next === "mainnet" &&
        error instanceof ApiError &&
        error.status === 403 &&
        error.code === "MAINNET_BETA_ACCESS_REQUIRED"
      ) {
        // The beta gate refused the switch: the optimistic write is already reverted above, so
        // the toggle is cleanly back on testnet while the invite-code wizard opens over it.
        toast.dismiss("network-mode-switch");
        setBetaWizardOpen(true);
      } else {
        toast.error(error instanceof ApiError ? error.message : "Network mode was not saved", {
          id: "network-mode-switch",
        });
      }
    } finally {
      endNetworkModeMutation();
      setSaving(false);
    }
  }

  function toggleNetworkMode(next: NetworkMode) {
    if (next === "mainnet" && mainnetGated) {
      // Known-gated users skip the doomed roundtrip entirely: the switch never leaves testnet
      // and the wizard opens directly. A stale hint self-heals - redeeming inside the wizard is
      // idempotent for users who already hold a grant.
      setBetaWizardOpen(true);
      return;
    }
    void performSwitch(next);
  }

  async function handleBetaUnlocked() {
    // The grant is already persisted server-side; refresh first so the session hint clears,
    // then complete the switch the user originally asked for.
    await refresh().catch(() => {});
    setBetaWizardOpen(false);
    await performSwitch("mainnet");
  }

  return (
    <>
      <Group id="network" title="Network">
        <Row
          icon={<RowIcon icon={Waypoints} />}
          label="Mainnet Mode"
          end={
            mounted ? (
              <Switch
                checked={networkMode === "mainnet"}
                disabled={saving}
                onCheckedChange={(checked) => toggleNetworkMode(checked ? "mainnet" : "testnet")}
                aria-label="Toggle Mainnet Mode"
              />
            ) : (
              <div className="h-7 w-12 rounded-full bg-input" />
            )
          }
        />
      </Group>
      <BetaAccessWizard
        isOpen={betaWizardOpen}
        onClose={() => setBetaWizardOpen(false)}
        onUnlocked={handleBetaUnlocked}
      />
    </>
  );
}
