import { defineConfig } from "vitest/config";

// Runs the vendored upstream tests unchanged, plus this plugin's own.
export default defineConfig({
  test: {
    // as upstream: per-run temp dir and empty global git config for the vendored tests
    globalSetup: ["@get-bb/plugin-sdk/testing/vitest-global-setup"],
    silent: "passed-only",
    include: ["vendor/provider-claude-code/src/**/*.test.ts", "test/**/*.test.ts"],
    exclude: ["node_modules/**"],
  },
});
