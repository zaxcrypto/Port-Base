export function isConfirming(httpStatus: number, body: unknown): boolean {
  if (httpStatus === 202) return true;
  if (!body || typeof body !== "object") return false;
  return ("pending" in body && body.pending === true) ||
    ("status" in body && body.status === "pending_confirmation");
}

export function pendingSubmission(userOpHash: string) {
  return { status: "pending_confirmation", pending: true, userOpHash, txHash: null } as const;
}

export type PendingStage = "vault" | "approval" | "swap" | "leg1" | "leg2";

// Only tag a gate once the executor has stopped waiting. A status check must
// never reconcile an intermediate approval or leg while execution continues.
export function pendingFingerprint(base: string, stage: PendingStage, spend: { reserved: boolean; dayUtc: string }, amount: bigint) {
  return `${base}:confirm:${stage}:${spend.dayUtc}:${spend.reserved ? amount : 0n}`;
}

export function settlement(fingerprint: string, hash: string, result: {
  userOpHash: string; network: string; status: string; transactionHash?: string;
}) {
  const match = /^(.*):confirm:(leg1|leg2|swap|approval|vault):(\d{4}-\d{2}-\d{2}):(\d+)$/.exec(fingerprint);
  if (!match || result.userOpHash !== hash || result.network !== "base") return null;
  const [, original, stage, day, units] = match;
  const failed = result.status === "failed";
  if (!failed && (result.status !== "complete" || !/^0x[0-9a-f]{64}$/i.test(result.transactionHash ?? ""))) return null;
  const partial = (stage === "leg1" && !failed) || (stage === "leg2" && failed);
  const approval = stage === "approval" && !failed;
  return {
    original, day, release: !partial && (failed || approval) ? BigInt(units) : 0n,
    txHash: failed ? null : result.transactionHash!,
    outcome: partial ? "partial" : approval ? "approval_only" : failed ? "failed" : "confirmed",
  };
}
