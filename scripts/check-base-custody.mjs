// Offline review of a proposed Base escrow configuration. Public addresses only.
// Run node scripts/check-base-custody.mjs < /private/path/public-roles.json
// Run node --test scripts/check-base-custody.test.mjs
// This checks supplied data only. Verify the Safe, modules, owner independence,
// chain state and provider configuration separately before enabling deposits.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function check(input) {
  const issues = [];
  if (input?.chainId !== 8453) issues.push("Expected Base mainnet");
  if (input?.threshold !== 2 || !Array.isArray(input?.owners) || input.owners.length !== 3) {
    return [...issues, "Expected a 2-of-3 Safe"];
  }
  const seen = new Map();
  function record(role, address) {
    if (typeof address !== "string" || !/^0x[0-9a-f]{40}$/i.test(address) || /^0x0+$/i.test(address)) {
      issues.push("Invalid address for " + role);
      return;
    }
    const key = address.toLowerCase();
    if (seen.has(key)) issues.push(role + " overlaps " + seen.get(key));
    seen.set(key, role);
  }
  for (const role of ["escrow", "safe", "deployer", "claimSigner", "relayer", "bridgeRelayer"]) {
    record(role, input[role]);
  }
  input.owners.forEach((owner, i) => record("owner " + i, owner));
  if (typeof input.owner !== "string" || input.owner.toLowerCase() !== String(input.safe).toLowerCase()) {
    issues.push("Escrow owner must match the Safe");
  }
  if (typeof input.pendingOwner !== "string" || !/^0x0{40}$/i.test(input.pendingOwner)) issues.push("Verify no pending transfer");
  if (!Array.isArray(input.testnetOperators) || !input.testnetOperators.length) {
    issues.push("Supply Arc operator addresses");
  } else {
    for (const address of new Set(input.testnetOperators)) record("Arc operator", address);
  }
  return issues;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const issues = check(JSON.parse(readFileSync(0, "utf8")));
    if (issues.length) {
      console.error(issues.join("\n"));
      process.exitCode = 1;
    } else console.log("Supplied addresses pass offline checks only");
  } catch {
    console.error("Invalid public role inventory");
    process.exitCode = 1;
  }
}
