import test from "node:test";
import assert from "node:assert/strict";
import { check } from "./check-base-custody.mjs";

const addr = n => "0x" + n.toString(16).padStart(40, "0");
const inventory = {
  chainId: 8453, threshold: 2, owners: [1, 2, 3].map(addr),
  escrow: addr(4), safe: addr(5), owner: addr(5), pendingOwner: addr(0),
  deployer: addr(6), claimSigner: addr(10), relayer: addr(8),
  bridgeRelayer: addr(9), testnetOperators: [addr(11)],
};

test("distinct operators and accepted ownership", () => assert.deepEqual(check(inventory), []));
for (const [field, value] of Object.entries({
  chainId: 5042002, threshold: 1, owners: [1, 1, 3].map(addr),
  owner: addr(6), pendingOwner: addr(7), deployer: addr(1),
  claimSigner: addr(0), relayer: addr(10).toUpperCase(),
  bridgeRelayer: undefined, testnetOperators: [addr(8)],
})) {
  test("reject invalid " + field, () => assert.ok(check({ ...inventory, [field]: value }).length));
}
test("never echo invalid input", () => {
  const issues = check({ ...inventory, claimSigner: "sensitive" });
  assert.ok(issues.length && !issues.join("").includes("sensitive"));
});
