// Usage: node scripts/router-check.mjs balance|verify
// Reads RPC URLs + key from .env.local via process env (loaded by the caller shell).
import { createPublicClient, http } from "viem";

const RELAYER = "0xe2ED006Dbb1726e0f577733F65d30a94D34bDD77";
const TM = "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA";

const CHAINS = {
  arc: { rpc: process.env.ARC_RPC_URL, usdc: "0x3600000000000000000000000000000000000000" },
  base: { rpc: process.env.BASE_SEPOLIA_RPC_URL, usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" },
  arbitrum: { rpc: process.env.ARB_SEPOLIA_RPC_URL, usdc: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d" },
  optimism: { rpc: process.env.OP_SEPOLIA_RPC_URL, usdc: "0x5fd84259d66Cd46123540766Be93DFE6D43130D7" },
  avalanche: { rpc: process.env.AVAX_FUJI_RPC_URL, usdc: "0x5425890298aed601595a70AB815c96711a31Bc65" },
  polygon: { rpc: process.env.POLYGON_AMOY_RPC_URL, usdc: "0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582" },
  unichain: { rpc: process.env.UNICHAIN_SEPOLIA_RPC_URL ?? "https://sepolia.unichain.org", usdc: "0x31d0220469e10c4E71834a79b1f276d740d3768F" },
  monad: { rpc: process.env.MONAD_TESTNET_RPC_URL ?? "https://testnet-rpc.monad.xyz", usdc: "0x534b2f3A21130d7a60830c2Df862319e593943A3" },
};

const ROUTER_ABI = [
  { name: "owner", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "treasury", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "usdc", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "tokenMessenger", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "feeBps", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "flatFeeCap", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "paused", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
];

const mode = process.argv[2];
const addrs = process.argv[3] ? JSON.parse(process.argv[3]) : {};

for (const [name, cfg] of Object.entries(CHAINS)) {
  const client = createPublicClient({ transport: http(cfg.rpc, { timeout: 15_000 }) });
  try {
    if (mode === "balance") {
      const bal = await client.getBalance({ address: RELAYER });
      console.log(`${name} ${bal}`);
    } else if (mode === "verify") {
      const router = addrs[name];
      if (!router) { console.log(`${name} SKIP`); continue; }
      const [owner, treasury, usdc, tm, feeBps, flatFeeCap, paused] = await Promise.all(
        ROUTER_ABI.map((f) => client.readContract({ address: router, abi: [f], functionName: f.name })),
      );
      const ok =
        owner.toLowerCase() === RELAYER.toLowerCase() &&
        treasury.toLowerCase() === RELAYER.toLowerCase() &&
        usdc.toLowerCase() === cfg.usdc.toLowerCase() &&
        tm.toLowerCase() === TM.toLowerCase() &&
        feeBps === 5n && flatFeeCap === 1_000_000n && paused === false;
      console.log(`${name} ${ok ? "OK" : "MISMATCH"} owner=${owner} treasury=${treasury} usdc=${usdc} tm=${tm} feeBps=${feeBps} flatFeeCap=${flatFeeCap} paused=${paused}`);
    }
  } catch (e) {
    console.log(`${name} ERROR ${e.shortMessage ?? e.message}`);
  }
}
