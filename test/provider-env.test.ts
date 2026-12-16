import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROVIDER_ENV_FILE, STATIC_ENV, providerEnvEntries, readFallbackEnv, withProviderEnv } from "../provider-env";

const gateway = { url: "http://127.0.0.1:4567", apiKey: "bbcc-key" };
const settings = { defaultModel: "claude-opus-5-5", opusModel: "claude-opus-5-5", sonnetModel: "claude-sonnet-5-5", haikuModel: "claude-haiku-5-5" };

describe("provider environment", () => {
  it("points Claude Code at copilot-api, with the 1M compact window and the plain claude path", () => {
    const models = [
      { id: "claude-opus-5.5[1m]", inputLimit: 900_000 },
      { id: "claude-sonnet-5[1m]", inputLimit: 700_000 },
      { id: "gpt-5.5", inputLimit: 200_000 },
    ] as never;
    const env = Object.fromEntries(providerEnvEntries({ port: 4567, claudePath: "/bin/claude", models, settings }).map((e) => [e.name, e.value]));
    expect(env.ANTHROPIC_BASE_URL).toBe(gateway.url);
    expect(env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe("claude-sonnet-5-5");
    expect(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("700000");
    expect(env.BB_CLAUDE_CODE_EXECUTABLE).toBe("/bin/claude");
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  it("falls back to the saved entries, with the base URL from proxy.json; static entries before anything was saved", () => {
    const dir = mkdtempSync(join(tmpdir(), "provider-env-"));
    expect(readFallbackEnv(dir, null)).toBeNull();
    const bare = readFallbackEnv(dir, gateway)!;
    expect(bare.ANTHROPIC_BASE_URL).toBe(gateway.url);
    expect(bare.CLAUDE_COPILOT_SESSION).toBe("1");
    expect(Object.keys(bare)).toHaveLength(STATIC_ENV.length + 1);
    const entries = providerEnvEntries({ port: 1111, claudePath: null, models: [], settings });
    writeFileSync(join(dir, PROVIDER_ENV_FILE), JSON.stringify({ entries }));
    const saved = readFallbackEnv(dir, gateway)!;
    expect(saved.ANTHROPIC_MODEL).toBe("claude-opus-5-5");
    expect(saved.ANTHROPIC_BASE_URL).toBe(gateway.url);
  });

  it("fills commands that arrive without the provider environment; leaves complete ones alone", () => {
    const fallback = { ANTHROPIC_BASE_URL: gateway.url, ANTHROPIC_MODEL: "m", PATH: "/fallback" };
    const start = { jsonrpc: "2.0", id: 1, method: "thread/start", params: { config: { envVars: { PATH: "/bin", BB_THREAD_ID: "thr_1" } } } };
    const out = withProviderEnv(JSON.stringify(start), fallback);
    expect(out.filled).toBe(true);
    expect(JSON.parse(out.line).params.config.envVars).toEqual({ ANTHROPIC_BASE_URL: gateway.url, ANTHROPIC_MODEL: "m", PATH: "/bin", BB_THREAD_ID: "thr_1" });
    const turn = { jsonrpc: "2.0", id: 2, method: "turn/start", params: { options: { envVars: {} } } };
    expect(JSON.parse(withProviderEnv(JSON.stringify(turn), fallback).line).params.options.envVars.ANTHROPIC_BASE_URL).toBe(gateway.url);
    const list = { jsonrpc: "2.0", id: 3, method: "model/list", params: { envVars: {} } };
    expect(withProviderEnv(JSON.stringify(list), fallback).filled).toBe(true);

    const complete = JSON.stringify({ id: 4, params: { config: { envVars: { ANTHROPIC_BASE_URL: "http://elsewhere" } } } });
    expect(withProviderEnv(complete, fallback)).toEqual({ line: complete, filled: false });
    const noEnv = JSON.stringify({ id: 5, params: { input: [] } });
    expect(withProviderEnv(noEnv, fallback)).toEqual({ line: noEnv, filled: false });
    expect(withProviderEnv(JSON.stringify(start), null).filled).toBe(false);
  });
});
