import { apiError } from "./http";

export async function acquireVaultGate(
  key: string,
  insert: (idempotencyKey: string) => Promise<{ id: string }[]>,
  release: () => Promise<void>,
): Promise<string | Response> {
  try {
    const [gate] = await insert(key);
    if (gate) return gate.id;
  } catch {
    await release().catch(() => console.error("Vault reservation release failed"));
    return apiError(503, "SERVICE_UNAVAILABLE", "Vault submission unavailable. No transaction sent.");
  }
  await release();
  return apiError(409, "CONFLICT", "This vault action was already submitted.");
}
