/** The Postgres error code behind a failed query (23505 unique, 23514 check, 23503 foreign key). */
export function pgCode(error: unknown): string | undefined {
  let e: unknown = error;
  while (e && typeof e === "object") {
    if ("code" in e && typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) return e.code;
    e = "cause" in e ? e.cause : undefined;
  }
  return undefined;
}

/** The constraint a failed query violated, when Postgres reports one. */
export function pgConstraint(error: unknown): string | undefined {
  let e: unknown = error;
  while (e && typeof e === "object") {
    if ("constraint" in e && typeof e.constraint === "string") return e.constraint;
    e = "cause" in e ? e.cause : undefined;
  }
  return undefined;
}
