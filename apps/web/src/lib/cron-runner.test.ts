import { spawn, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const RUN_SH = fileURLToPath(new URL("../../../../infra/railway-cron/run.sh", import.meta.url));
const hasShAndCurl = ["sh", "curl"].every((bin) => spawnSync("which", [bin]).status === 0);

const run = () =>
  new Promise<number>((resolve, reject) => {
    const child = spawn("sh", [RUN_SH], {
      env: { ...process.env, CRON_URL: url, CRON_SECRET: "test-secret" },
      stdio: "ignore",
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });

let url = "";

describe.skipIf(!hasShAndCurl)("railway cron runner", () => {
  let server: Server;
  let body = "{}";
  let status = 200;

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("exits 0 on an ok report", async () => {
    status = 200;
    body = '{"ok":true}';
    expect(await run()).toBe(0);
  });

  it("exits non-zero when the report body says ok:false", async () => {
    status = 200;
    body = '{"ok":false,"modes":{}}';
    expect(await run()).not.toBe(0);
  });

  it("exits non-zero on an HTTP error", async () => {
    status = 500;
    body = "boom";
    expect(await run()).not.toBe(0);
  });
});
