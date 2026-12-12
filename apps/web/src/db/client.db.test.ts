import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPool } from "./client";
import { describeDb, freshDatabase } from "./testing";

describeDb("database pool", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("survives Postgres killing an idle connection, instead of crashing the process", async () => {
    const pool = createPool(t.url);
    const client = await pool.connect();
    const { rows } = await client.query<{ pid: number }>("select pg_backend_pid() as pid");
    client.release(); // now idle in the pool

    // What a Postgres restart, failover or admin kill does to idle connections.
    await t.pool.query("select pg_terminate_backend($1)", [rows[0].pid]);
    await sleep(200);

    // The pool drops the dead connection and keeps serving queries.
    await expect(pool.query("select 1 as ok")).resolves.toMatchObject({ rows: [{ ok: 1 }] });
    await pool.end();
  });
});
