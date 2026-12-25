# Operator Runbook: Manual Overdue Escrow Refunds

When the Fazer backend or relayer is down, any expired escrow deposit on `FazerMultiEscrow` (Base Mainnet) or `DotsPayEscrow` (Arc Testnet) can be refunded directly on-chain by **anyone** - the contract always sends funds exclusively back to the original depositor, and refunds remain enabled even while the escrow is paused.

## 1. Identify Overdue Deposits

Run this read-only SQL query against the production Postgres database to list held deposits past expiry:

```sql
SELECT
  id,
  network_mode,
  escrow_address,
  escrow_deposit_id,
  token_symbol,
  amount_units,
  expires_at
FROM payments
WHERE status = 'held'
  AND escrow_deposit_id IS NOT NULL
  AND expires_at < NOW()
ORDER BY expires_at ASC
LIMIT 100;
```

## 2. Verify On-Chain State Before Sending

Check that the deposit is still active (`status == 1` / `Held`) and expired (`block.timestamp >= expiresAt`):

```bash
cast call "$ESCROW_ADDRESS" \
  "deposits(uint256)" "$DEPOSIT_ID" \
  --rpc-url "$RPC_URL"
```

## 3. Refund a Single Expired Deposit

Anyone can execute `refund(uint256)` using Foundry `cast` with any funded EOA (no admin/relayer role is required):

```bash
cast send "$ESCROW_ADDRESS" \
  "refund(uint256)" "$DEPOSIT_ID" \
  --rpc-url "$RPC_URL" \
  --private-key "$OPERATOR_GAS_KEY"
```

Note for Arc Testnet (chain ID `5042002`): gas is paid in USDC and transactions priced below 20 gwei are dropped silently; pass `--gas-price 25gwei` if needed.

## 4. Batch Sweep Multiple Overdue Deposits

Given a newline-separated list of numeric deposit IDs in `deposit_ids.txt`:

```bash
while IFS= read -r id; do
  [ -z "$id" ] && continue
  echo "Refunding deposit #$id..."
  cast send "$ESCROW_ADDRESS" "refund(uint256)" "$id" \
    --rpc-url "$RPC_URL" \
    --private-key "$OPERATOR_GAS_KEY"
done < deposit_ids.txt
```

## 5. Post-Recovery Reconciliation

Once the backend is back online:
1. Trigger `/api/cron/payments` (with the `CRON_SECRET` bearer token) so the indexer observes the `Refunded` events and marks the DB rows `refunded`.
2. Verify the `overdue-refunds:<mode>` alert clears on the next cron pass.
