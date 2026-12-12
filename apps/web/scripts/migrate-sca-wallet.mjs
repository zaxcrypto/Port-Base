// Legacy SCA wallet repair: Fazer refuses SCA wallets (EOA-only signing), so an account created
// while wallets were SCA can never send again - every path that touches its wallet throws
// LEGACY_SCA_UNSUPPORTED. This migrates one user in place, keeping their account, username and
// funds:
//
//   1. renames the old SCA wallet's refId to "<userId>:legacy-sca" so refId lookups stop finding it
//   2. provisions a fresh EOA wallet (all EVM chains, one 0x address) under the user's refId
//   3. moves the full USDC balance SCA -> new EOA via a contract-execution transfer
//   4. points the wallets row at the new wallet
//
//   node --env-file=.env.local scripts/migrate-sca-wallet.mjs --for <user-id|email>          dry-run
//   node --env-file=.env.local scripts/migrate-sca-wallet.mjs --for <user-id|email> --yes    execute
//
// Re-runnable: every Circle call uses a deterministic idempotency key, so a retry after a crash
// picks up where it left off instead of duplicating wallets or transfers.
import { createHash } from "node:crypto";
import pg from "pg";

const args = process.argv.slice(2);
const forIndex = args.indexOf("--for");
const target = forIndex >= 0 ? args[forIndex + 1] : null;
const yes = args.includes("--yes");
if (!target) {
  console.error("Usage: --for <user-id|email> [--yes]");
  process.exit(1);
}

const { CIRCLE_API_KEY, CIRCLE_ENTITY_SECRET, CIRCLE_WALLET_SET_ID, DATABASE_URL, ARC_RPC_URL } = process.env;
for (const [k, v] of Object.entries({ CIRCLE_API_KEY, CIRCLE_ENTITY_SECRET, CIRCLE_WALLET_SET_ID, DATABASE_URL, ARC_RPC_URL })) {
  if (!v) {
    console.error(`${k} is not set`);
    process.exit(1);
  }
}

// Mirror of lib/ids.ts deterministicUuid - same name, same UUID, so retries hit Circle idempotently.
const deterministicUuid = (name) => {
  const b = createHash("sha256").update(name).digest();
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.subarray(0, 16).toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

// Mirror of CIRCLE_EVM_BLOCKCHAINS in lib/circle.ts - one 0x address across every EVM chain.
const EVM_BLOCKCHAINS = [
  "ARC-TESTNET",
  "BASE-SEPOLIA",
  "ARB-SEPOLIA",
  "OP-SEPOLIA",
  "AVAX-FUJI",
  "MATIC-AMOY",
  "UNI-SEPOLIA",
  "MONAD-TESTNET",
];
const USDC_ADDRESS = "0x3600000000000000000000000000000000000000";
const FEE = { type: "level", config: { feeLevel: "MEDIUM" } };

const { initiateDeveloperControlledWalletsClient } = await import("@circle-fin/developer-controlled-wallets");
const circle = initiateDeveloperControlledWalletsClient({ apiKey: CIRCLE_API_KEY, entitySecret: CIRCLE_ENTITY_SECRET });
const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 1 });

async function rpcBalanceOf(address) {
  const res = await fetch(ARC_RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_call",
      params: [{ to: USDC_ADDRESS, data: `0x70a08231000000000000000000000000${address.slice(2)}` }, "latest"],
    }),
  });
  const json = await res.json();
  if (!json.result) throw new Error(`balanceOf RPC failed: ${JSON.stringify(json)}`);
  return BigInt(json.result);
}

async function waitForTransaction(id) {
  for (let i = 0; i < 60; i++) {
    const res = await circle.getTransaction({ id });
    const state = res.data?.transaction?.state;
    const txHash = res.data?.transaction?.txHash;
    if (state === "COMPLETE" || state === "CONFIRMED") return { state, txHash };
    if (state === "FAILED" || state === "DENIED" || state === "CANCELLED") {
      throw new Error(`Circle transaction ${id} ${state}: ${res.data?.transaction?.errorReason ?? "no reason"}`);
    }
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error(`Circle transaction ${id} still not final after 2 minutes`);
}

const { rows: users } = await pool.query(
  `SELECT u.id, u.email, w.circle_wallet_id, w.address, w.circle_idempotency_key
   FROM users u JOIN wallets w ON w.user_id = u.id
   WHERE u.id = $1 OR u.email = $1`,
  [target],
);
const user = users[0];
if (!user) {
  console.error(`No user+wallet found for ${target}`);
  process.exit(1);
}
console.log(`user ${user.email} (${user.id})`);
console.log(`stored wallet ${user.circle_wallet_id} @ ${user.address}`);

const walletRes = await circle.getWallet({ id: user.circle_wallet_id });
const liveType = walletRes.data?.wallet?.accountType;
console.log(`Circle accountType: ${liveType}`);
if (liveType === "EOA") {
  console.log("Already an EOA wallet - nothing to migrate.");
  process.exit(0);
}
if (liveType !== "SCA") {
  console.error(`Unexpected accountType ${liveType} - aborting`);
  process.exit(1);
}

const scaUnits = await rpcBalanceOf(user.address);
console.log(`SCA USDC balance: ${Number(scaUnits) / 1e6} (${scaUnits} units)`);

if (!yes) {
  console.log("\nDRY-RUN - would now:");
  console.log(`  1. set SCA wallet refId to ${user.id}:legacy-sca`);
  console.log("  2. create a fresh EOA wallet under the user's refId (all EVM chains)");
  console.log(`  3. transfer ${Number(scaUnits) / 1e6} USDC SCA -> new EOA`);
  console.log("  4. update the wallets row to the new wallet id/address");
  console.log("re-run with --yes to execute");
  process.exit(0);
}

console.log("\n1/4 renaming SCA wallet refId ...");
await circle.updateWallet({ id: user.circle_wallet_id, refId: `${user.id}:legacy-sca` });

console.log("2/4 creating EOA wallet ...");
const createRes = await circle.createWallets({
  walletSetId: CIRCLE_WALLET_SET_ID,
  blockchains: EVM_BLOCKCHAINS,
  count: 1,
  accountType: "EOA",
  metadata: [{ name: "dots-user", refId: user.id }],
  idempotencyKey: deterministicUuid(`dots-pay:wallet:v2:${user.id}`),
});
const newWallet =
  createRes.data?.wallets?.find((w) => w.blockchain === "ARC-TESTNET") ?? createRes.data?.wallets?.[0];
if (!newWallet?.id || !newWallet.address || newWallet.accountType !== "EOA") {
  throw new Error(`Circle returned no EOA wallet: ${JSON.stringify(createRes.data)}`);
}
console.log(`   new wallet ${newWallet.id} @ ${newWallet.address}`);

if (scaUnits > 0n) {
  console.log(`3/4 transferring ${Number(scaUnits) / 1e6} USDC ...`);
  const txRes = await circle.createContractExecutionTransaction({
    walletId: user.circle_wallet_id,
    contractAddress: USDC_ADDRESS,
    abiFunctionSignature: "transfer(address,uint256)",
    abiParameters: [newWallet.address, scaUnits.toString()],
    fee: FEE,
    idempotencyKey: deterministicUuid(`dots-pay:sca-migrate:${user.id}:v1`),
  });
  const txId = txRes.data?.id;
  if (!txId) throw new Error("Circle returned no transaction id");
  const final = await waitForTransaction(txId);
  console.log(`   tx ${final.txHash ?? txId} ${final.state}`);
} else {
  console.log("3/4 SCA balance is zero - skipping transfer");
}

console.log("4/4 updating wallets row ...");
await pool.query(
  `UPDATE wallets SET circle_wallet_id = $2, address = $3, circle_idempotency_key = $4 WHERE user_id = $1`,
  [user.id, newWallet.id, newWallet.address.toLowerCase(), deterministicUuid(`dots-pay:wallet:v2:${user.id}`)],
);

const verify = await circle.getWallet({ id: newWallet.id });
const newUnits = await rpcBalanceOf(newWallet.address);
console.log(`\nDONE: ${user.email} now on EOA ${newWallet.address} (${verify.data?.wallet?.accountType})`);
console.log(`new wallet USDC balance: ${Number(newUnits) / 1e6}`);
console.log(`old SCA ${user.circle_wallet_id} -> refId ${user.id}:legacy-sca`);
await pool.end();
