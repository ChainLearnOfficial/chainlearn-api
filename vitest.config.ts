import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    // Test files share one Postgres database and one Redis instance; running
    // files sequentially prevents cross-file state clobbering (flushdb, etc.).
    fileParallelism: false,
    include: ["tests/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: [
        "src/server.ts",
        "src/tracing.ts",
        "src/database/seed.ts",
        "**/*.types.ts",
        "**/*.d.ts",
      ],
      thresholds: {
        lines: 70,
        branches: 60,
        functions: 70,
        statements: 70,
      },
      reporter: ["text", "lcov", "html"],
    },
  },
});
