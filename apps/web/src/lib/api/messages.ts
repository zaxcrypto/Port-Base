import { ApiError } from "./client";

/**
 * What to tell people when a call fails. The API's own messages are written for users, so they are
 * shown as they are; anything unexpected (a crash, or a body that isn't the contract's) gets `fallback`.
 */
export function errorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback;
  if (error.status === 0) return error.message;
  if (error.code === "INTERNAL") return fallback;
  return error.message;
}
