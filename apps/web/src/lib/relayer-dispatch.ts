import { randomUUID } from "node:crypto";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { keccak256, parseTransaction, recoverTransactionAddress, type Address, type Hex } from "viem";
import type { Database } from "@/db/client";
import { relayerDispatches as slots } from "@/db/schema";

export async function boundedRpc<T>(work: Promise<T>, timeout = 8000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("Relayer RPC deadline exceeded")), timeout);
    })]);
  } finally { clearTimeout(timer); }
}

type Dispatch = {
  database: Database;
  chainId: number;
  address: Address;
  pendingNonce: () => Promise<number>;
  minedNonce: () => Promise<number>;
  sign: (nonce: number) => Promise<Hex>;
  send: (raw: Hex) => Promise<Hex>;
  reserve?: (tx: Database, id: string, nonce: number, hash: Hex) => Promise<void>;
};

export async function broadcastTopUpOnce(raw: Hex, send: Dispatch["send"]): Promise<Hex> {
  const hash = keccak256(raw);
  // A timeout, mismatched response or nonce error is never authority to sign again.
  await boundedRpc(send(raw)).catch(() => undefined);
  return hash;
}

// A crashed sender leaves a committed, signed operation. Only replay those exact bytes
// when the RPC still reports that nonce. A stale RPC can never move the cursor backwards.
export async function recoverDispatch(p: Pick<Dispatch,"database"|"address"|"chainId"|"send">, expected: Hex) {
  const signer = p.chainId + ":" + p.address.toLowerCase();
  const [row] = await p.database.select().from(slots).where(and(eq(slots.signer, signer),eq(slots.txHash, expected)));
  if (!row?.signedTx || Date.now() - row.updatedAt.getTime() < 30000) return;
  const raw = row.signedTx as Hex;
  const parsed = parseTransaction(raw);
  if (parsed.chainId !== p.chainId || parsed.nonce !== row.nonce || keccak256(raw) !== expected ||
      (await recoverTransactionAddress({serializedTransaction: raw as Parameters<typeof recoverTransactionAddress>[0]["serializedTransaction"]})).toLowerCase() !== p.address.toLowerCase()) return;
  const [claimed] = await p.database.update(slots).set({updatedAt:new Date()})
    .where(and(eq(slots.signer,signer),eq(slots.operationId,row.operationId),lt(slots.updatedAt,sql`now() - interval '30 seconds'`)))
    .returning({id:slots.operationId});
  if (claimed) await broadcastTopUpOnce(raw,p.send);
}

export async function dispatchRelayer(p: Dispatch): Promise<Hex> {
  const signer = p.chainId + ":" + p.address.toLowerCase();
  const operationId = randomUUID();
  const deadline = Date.now() + 12000;
  for (let attempt = 0; attempt < 6 && Date.now() < deadline; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 60 * attempt));
    const nonce = await boundedRpc(p.pendingNonce(), Math.min(4000, Math.max(1,deadline-Date.now())));
    if (!Number.isSafeInteger(nonce) || nonce < 0) throw Error("Invalid relayer nonce");
    const [last] = await p.database.select().from(slots).where(and(eq(slots.signer,signer),gte(slots.nonce,nonce))).orderBy(slots.nonce).limit(1);
    if (last) {
      if (last.nonce === nonce && attempt === 0) await recoverDispatch(p,last.txHash as Hex);
      continue;
    }
    const signedTx = await boundedRpc(p.sign(nonce), Math.max(1,deadline-Date.now()));
    const txHash = keccak256(signedTx);
    const won = await p.database.transaction(async tx => {
      await tx.execute(sql`set local lock_timeout = '500ms'`);
      await tx.execute(sql`set local statement_timeout = '2s'`);
      const [slot] = await tx.insert(slots).values({signer, operationId, nonce, signedTx, txHash})
        .onConflictDoNothing({target:[slots.signer,slots.nonce]}).returning({id:slots.operationId});
      if (!slot) return false;
      await p.reserve?.(tx, operationId, nonce, txHash);
      return true;
    });
    if (won) {
      const hash = await broadcastTopUpOnce(signedTx,p.send);
      // Keep every pending nonce recoverable, even if a later pending transaction is dropped.
      // Once mined, forget old payloads while retaining a short reorg safety margin.
      if (nonce % 16 === 0) {
        const mined = await boundedRpc(p.minedNonce(),1500).catch(() => 0);
        if (mined > 16) await p.database.delete(slots)
          .where(and(eq(slots.signer,signer),lt(slots.nonce,Math.min(mined,nonce)-16))).catch(() => {});
      }
      return hash;
    }
  }
  throw Error("Relayer busy. Retry shortly.");
}
