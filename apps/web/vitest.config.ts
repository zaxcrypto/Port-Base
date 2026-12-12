import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    setupFiles: ["./vitest.setup.ts"],
    // Security-proof suites exercise real scrypt PIN hashing and 16-way concurrency races;
    // under full-suite parallel load they need headroom beyond the 5s default.
    testTimeout: 15000,
  },
});
