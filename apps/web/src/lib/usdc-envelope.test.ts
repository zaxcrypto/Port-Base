import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { USDC_ADDRESS, usdcAddressForMode } from "./chain";
import { isUsdcPaymentSql } from "./usdc-envelope";

const dialect = new PgDialect();

describe("isUsdcPaymentSql", () => {
  it("matches payments.token_address against the lowercased USDC of the mode", () => {
    for (const mode of ["mainnet", "testnet"] as const) {
      const q = dialect.sqlToQuery(isUsdcPaymentSql(mode));
      expect(q.sql).toBe('"payments"."token_address" = $1');
      expect(q.params).toEqual([usdcAddressForMode(mode).toLowerCase()]);
    }
  });

  it("uses different contracts per mode", () => {
    const main = dialect.sqlToQuery(isUsdcPaymentSql("mainnet")).params[0];
    const test = dialect.sqlToQuery(isUsdcPaymentSql("testnet")).params[0];
    expect(main).not.toBe(test);
    expect(test).toBe(USDC_ADDRESS.toLowerCase());
  });
});
