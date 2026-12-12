/**
 * How long a payment waits in escrow before it can come back to the sender. The sender picks 1 to 30
 * days (MIN_REFUND_DELAY and MAX_REFUND_DELAY in DotsPayEscrow); Fazer suggests a week. Shared by the API
 * schema, the send form and the escrow call.
 */
export const MIN_REFUND_DAYS = 1;
export const MAX_REFUND_DAYS = 30;
export const DEFAULT_REFUND_DAYS = 7;
