import { createHash } from "node:crypto";

/** SHA-256 as lowercase hex: how Fazer stores tokens (cookies, flows, claim links), never the token itself. */
export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
