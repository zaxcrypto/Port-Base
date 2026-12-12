"use client";

import { ArrowUpRight, KeySquare, RotateCw, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { z } from "zod";
import { ApprovalPrompt } from "@/components/approval-prompt";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest } from "@/lib/api/client";
import { passkeyGrantResponse } from "@/lib/api/contract";
import { errorMessage } from "@/lib/api/messages";
import { useApi } from "@/lib/api/use-api";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { addPasskey, PasskeyError } from "@/lib/passkey";
import { ApprovalStopped, useApproval, type Approval } from "@/lib/use-approval";
import { Row } from "./rows";

/** Better Auth's passkey list. */
const passkeyList = z.array(
  z.looseObject({
    id: z.string(),
    name: z.string().nullish(),
    createdAt: z.coerce.date().nullish(),
  }),
);

/** Asks Fazer to allow a passkey change for the next few minutes, with this approval. */
export function grantPasskeyChange(approval: Approval | null) {
  return apiRequest("/api/passkey/grant", passkeyGrantResponse, { method: "POST", body: JSON.stringify(approval ?? {}) });
}

/**
 * Passkeys on the account, which approve every payment, with buttons to add and remove them. A passkey
 * approves money as the password does, so adding or removing one needs the password, or a passkey already there.
 */
export function PasskeysRow() {
  const { remote, reload } = useApi("/api/auth/passkey/list-user-passkeys", passkeyList);
  const [adding, setAdding] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const addingRef = useRef(false);
  const removingRef = useRef(false);
  const approver = useApproval();
  // A frame inside another site may not make passkeys, and the password is typed only on Fazer.
  const onAnotherSite = useOnAnotherSite();

  async function add() {
    if (addingRef.current) return;
    addingRef.current = true;
    setAdding(true);
    try {
      await approver.run({ type: "passkeys" }, grantPasskeyChange);
      await addPasskey();
      toast.success("Passkey added. Use it to approve bigger payments.");
      reload();
    } catch (error) {
      if (error instanceof ApprovalStopped && error.reason === "cancelled") return;
      if (error instanceof PasskeyError && error.reason === "cancelled") {
        toast.info("Passkey setup cancelled.");
        return;
      }
      toast.error(error instanceof PasskeyError || error instanceof ApprovalStopped ? error.message : errorMessage(error, "Couldn't add a passkey. Try again."));
    } finally {
      addingRef.current = false;
      setAdding(false);
    }
  }

  async function remove(id: string) {
    if (removingRef.current) return;
    removingRef.current = true;
    setRemovingId(id);
    try {
      await approver.run({ type: "passkeys" }, grantPasskeyChange);
      const res = await fetch("/api/auth/passkey/delete-passkey", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
        throw new Error(typeof body?.message === "string" && body.message ? body.message : "Couldn't remove the passkey. Try again.");
      }
      toast.success("Passkey removed.");
      reload();
    } catch (error) {
      if (error instanceof ApprovalStopped && error.reason === "cancelled") return;
      if (error instanceof PasskeyError && error.reason === "cancelled") return;
      toast.error(error instanceof ApprovalStopped ? error.message : errorMessage(error, "Couldn't remove the passkey. Try again."));
    } finally {
      removingRef.current = false;
      setRemovingId(null);
    }
  }

  const passkeys = remote.status === "ready" ? remote.data : [];
  const count = passkeys.length;
  let hint: React.ReactNode = null;
  let end: React.ReactNode = <Skeleton className="h-8 w-24 rounded-full bg-muted" />;
  if (remote.status === "failed") {
    hint = "Couldn't check your passkeys.";
    end = (
      <Button variant="secondary" size="sm" onClick={reload}>
        <RotateCw aria-hidden="true" />
        Retry
      </Button>
    );
  } else if (remote.status === "ready") {
    end = onAnotherSite ? (
      <Button asChild variant="secondary" size="sm">
        <a href="/settings#passkeys" target="_blank" rel="noopener">
          Add on Fazer
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </a>
      </Button>
    ) : (
      <Button variant="secondary" size="sm" onClick={add} disabled={adding}>
        {adding ? "Adding…" : count > 0 ? "Add another" : "Add a passkey"}
      </Button>
    );
  }

  return (
    <Row
      id="passkeys"
      icon={<KeySquare className="size-[18px]" strokeWidth={2} />}
      label="Passkeys"
      expandable={count > 0}
      expanded={expanded || Boolean(approver.ask)}
      onExpandChange={setExpanded}
      hint={hint}
      end={end}
    >
      {count > 0 ? (
        <ul className="mt-3 sm:ml-13 space-y-2">
          {passkeys.map((passkey, index) => (
            <li
              key={passkey.id}
              className="flex items-center gap-3 rounded-2xl border border-border/60 bg-muted/30 px-3.5 py-2.5"
            >
              <KeySquare className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">
                {passkey.name?.trim() || `Passkey ${index + 1}`}
                {passkey.createdAt ? (
                  <span className="ml-2 text-[12px] font-normal text-muted-foreground">
                    {passkey.createdAt.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                  </span>
                ) : null}
              </span>
              {!onAnotherSite ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 px-2.5 text-muted-foreground hover:text-destructive"
                  onClick={() => remove(passkey.id)}
                  disabled={removingId !== null || adding}
                  aria-label={`Remove ${passkey.name?.trim() || `passkey ${index + 1}`}`}
                >
                  {removingId === passkey.id ? "Removing…" : <Trash2 className="size-4" aria-hidden="true" />}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <ApprovalPrompt approver={approver} className="mt-4 sm:ml-13" />
    </Row>
  );
}
