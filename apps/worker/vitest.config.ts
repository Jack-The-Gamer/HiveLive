import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["../../packages/db/test/migrate-test-db.ts"],
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
