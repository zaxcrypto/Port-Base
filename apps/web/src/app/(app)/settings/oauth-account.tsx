"use client";

import { RotateCw } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { FloatingApprovalSheet } from "@/components/floating-approval-sheet";
import { PlatformAvatar } from "@/components/platform-avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest } from "@/lib/api/client";
import { linkedAccountResponse } from "@/lib/api/contract";
import { invalidateApiCache } from "@/lib/api/use-api";
import { errorMessage } from "@/lib/api/messages";
import { ApprovalStopped, useApproval } from "@/lib/use-approval";
import { useApi } from "@/lib/api/use-api";
import { linkErrorMessage } from "@/lib/oauth-messages";
import { linkStartPath } from "@/lib/oauth-paths";
import { atHandle, PLATFORM_INFO, type Platform } from "@/lib/platforms";
import { Row } from "./rows";

/**
 * How linking went, when the platform's callback brings people back with `?<platform>=linked` or
 * `?<platform>_error=`. Success is a toast; a failure stays in the row until dismissed. The query is then
 * dropped, so a reload is quiet.
 */
function useLinkResult(platform: Platform) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  // Read once: the query is cleared right after.
  const [result] = useState(() => ({ linked: params.get(platform) === "linked", error: params.get(`${platform}_error`) }));
  const [error, setError] = useState(result.error === null ? null : linkErrorMessage(platform, result.error));

  useEffect(() => {
    if (!result.linked && result.error === null) return;
    router.replace(pathname, { scroll: false });
    if (!result.linked) return;
    // A link just landed: the batched accounts read (and this row's) cached `null` must go.
    invalidateApiCache("/api/accounts");
    const { name, handleWord } = PLATFORM_INFO[platform];
    // After this commit's effects, so the toaster is listening; the fixed id keeps a repeated effect to one toast.
    const timer = window.setTimeout(
      () => toast.success(`${name} linked. Payments to your ${handleWord} now land in your wallet.`, { id: `${platform}-link` }),
      0,
    );
    return () => window.clearTimeout(timer);
  }, [result, pathname, router, platform]);

  return { error, dismiss: () => setError(null) };
}

/**
 * An OAuth platform's row in Settings (X, and those after it): link an account, see which one is linked,
 * or unlink it. Linking is a full-page trip to the platform and back. In the extension's side panel
 * (`newTab`) it happens in a new tab, since the platform won't load inside the panel, and the row checks
 * again when the panel gets focus back.
 */
export function OAuthAccountRow({ platform, newTab = false }: { platform: Exclude<Platform, "google">; newTab?: boolean }) {
  const { name, handleWord } = PLATFORM_INFO[platform];
  const { remote, reload, set } = useApi(`/api/accounts/${platform}`, linkedAccountResponse, { ttlMs: Infinity });
  const [confirming, setConfirming] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const linkResult = useLinkResult(platform);
  const approver = useApproval();

  useEffect(() => {
    if (!newTab) return;
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [newTab, reload]);

  // Unlinking cuts the identity payments route through, so it is approval-gated exactly like the
  // privacy toggles: a passkey assertion or the Payment PIN, bound to this exact platform.
  function unlink() {
    setUnlinking(true);
    void approver
      .run({ type: "account_unlink", platform }, async (approval) => {
        return await apiRequest(`/api/accounts/${platform}`, linkedAccountResponse, {
          method: "DELETE",
          body: JSON.stringify(approval ?? {}),
        });
      })
      .then((next) => {
        // The batched accounts read shares this key prefix, so invalidate first, then re-seed.
        invalidateApiCache("/api/accounts");
        set(next);
        setConfirming(false);
        toast.success(`${name} unlinked.`);
      })
      .catch((error: unknown) => {
        if (!(error instanceof ApprovalStopped)) {
          toast.error(errorMessage(error, `Couldn't unlink ${name}. Try again.`));
        }
      })
      .finally(() => {
        setUnlinking(false);
      });
  }

  const account = remote.status === "ready" ? remote.data.account : null;

  const label = (
    <span className="font-semibold text-[15px] text-foreground">
      {account?.username ? atHandle(platform, account.username) : name}
    </span>
  );

  let hint: React.ReactNode = null;
  let end: React.ReactNode = <Skeleton className="h-8 w-16 rounded-full bg-muted" />;
  if (remote.status === "failed") {
    hint = errorMessage(remote.error, `Couldn't check your ${name} account.`);
    end = (
      <Button variant="secondary" size="sm" onClick={reload}>
        <RotateCw aria-hidden="true" />
        Retry
      </Button>
    );
  } else if (remote.status === "ready" && account) {
    end = confirming ? null : (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={() => setConfirming(true)}
        className="h-8 rounded-full px-3.5 text-[13px] font-semibold text-destructive hover:bg-destructive/10 border border-destructive/25 hover:text-destructive cursor-pointer transition-colors"
      >
        Unlink
      </Button>
    );
  } else if (remote.status === "ready") {
    end = (
      <Button
        asChild
        variant="secondary"
        size="sm"
        className="h-8 rounded-full px-3.5 text-[13px] font-semibold cursor-pointer transition-colors"
      >
        <a href={linkStartPath(platform)} {...(newTab ? { target: "_blank", rel: "noopener" } : {})}>
          Link
        </a>
      </Button>
    );
  }

  return (
    <>
    <Row plainIcon icon={<PlatformAvatar platform={platform} size={32} />} label={label} hint={hint} end={end}>
      {linkResult.error ? (
        <div role="alert" className="mt-3 flex items-start gap-2.5 text-sm text-destructive sm:ml-13">
          <p className="flex-1 text-sm text-pretty">{linkResult.error}</p>
          <Button variant="ghost" size="sm" className="-my-1.5 -mr-2" onClick={linkResult.dismiss}>
            Dismiss
          </Button>
        </div>
      ) : null}
      {account && confirming ? (
        <div role="group" aria-label={`Unlink ${name}`} className="mt-4 rounded-2xl bg-muted/70 p-4 sm:ml-13">
          <p className="text-sm text-pretty">
            Unlink <span className="font-semibold">{atHandle(platform, account.username)}</span>? Payments to that {handleWord} will wait
            until you claim them with {name}.
          </p>
          <div className="mt-3 flex gap-2">
            <Button variant="destructive" size="sm" onClick={unlink} disabled={unlinking} className="rounded-full">
              {unlinking ? "Unlinking…" : "Unlink"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)} disabled={unlinking} className="rounded-full">
              Keep it linked
            </Button>
          </div>
        </div>
      ) : null}
    </Row>
    <FloatingApprovalSheet approver={approver} />
    </>
  );
}
