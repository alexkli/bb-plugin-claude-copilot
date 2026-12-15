import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// vendor/ must contain this plugin's edits (patches/provider-claude-code.patch):
// fails when a sync dropped them, or when vendor/ was edited without
// `scripts/sync-upstream.sh --save-patch` in a way that changes patched lines.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const patch = join(root, "patches", "provider-claude-code.patch");

describe("vendor patch", () => {
  it("is applied to vendor/provider-claude-code", () => {
    expect(existsSync(patch)).toBe(true);
    // a reverse apply that would succeed means every hunk is present
    expect(() =>
      execFileSync("git", ["apply", "--reverse", "--check", patch], { cwd: root, stdio: "pipe" }),
    ).not.toThrow();
  });
});
