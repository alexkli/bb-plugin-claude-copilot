// The provider environment that points Claude Code at the embedded copilot-api.
//
// The server contributes it through bb.providers.experimental_contributeEnv.
// When that resolver misses bb's time limit (5 s), bb drops every entry and
// still starts Claude Code, which would then run on its own Anthropic login
// instead of Copilot. So the server also saves the entries on the host
// (host-data/provider-env.json), and the provider bridge fills them into any
// command that arrives without ANTHROPIC_BASE_URL. No secrets here: the gateway
// key is added separately on the host (gateway-key.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CopilotModel } from "./contract.js";
import type { Gateway } from "./gateway-key.js";

export type EnvEntry = { name: string; value: string; reason: string };

export const PROVIDER_ENV_FILE = "provider-env.json";

/** Entries that don't depend on settings or the machine. */
export const STATIC_ENV: readonly EnvEntry[] = [
  { name: "CLAUDE_CODE_USE_BEDROCK", value: "0", reason: "Use the Anthropic API shape" },
  { name: "CLAUDE_CODE_AUTO_MODE_SERVER", value: "0", reason: "copilot-api has no auto-mode endpoint" },
  { name: "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", value: "1", reason: "No Anthropic endpoints besides the model (copilot-api)" },
  { name: "DISABLE_NON_ESSENTIAL_MODEL_CALLS", value: "1", reason: "Save Copilot requests" },
  { name: "DISABLE_TELEMETRY", value: "1", reason: "No Anthropic telemetry for Copilot sessions" },
  { name: "DISABLE_ERROR_REPORTING", value: "1", reason: "No Anthropic error reporting for Copilot sessions" },
  { name: "DISABLE_FEEDBACK_COMMAND", value: "1", reason: "Feedback goes to Anthropic" },
  { name: "CLAUDE_CODE_ATTRIBUTION_HEADER", value: "0", reason: "Keeps the system prompt stable for prompt caching (copilot-api guide)" },
  { name: "CLAUDE_COPILOT_SESSION", value: "1", reason: "Lets the statusline detect Copilot mode" },
];

export type ProviderEnvInput = {
  port: number;
  claudePath: string | null;
  models: readonly CopilotModel[];
  settings: { defaultModel: string; opusModel: string; sonnetModel: string; haikuModel: string };
};

export function providerEnvEntries({ port, claudePath, models, settings: s }: ProviderEnvInput): EnvEntry[] {
  const entries: EnvEntry[] = [
    { name: "ANTHROPIC_BASE_URL", value: `http://127.0.0.1:${port}`, reason: "Route Claude Code through the plugin's copilot-api" },
    // no ANTHROPIC_AUTH_TOKEN: bb records contributed values in each thread's
    // events, so the provider bridge adds the gateway key on the host
    // (gateway-key.ts)
    { name: "ANTHROPIC_MODEL", value: s.defaultModel, reason: "Default model (plugin setting)" },
    { name: "ANTHROPIC_DEFAULT_OPUS_MODEL", value: s.opusModel, reason: "Copilot model for Opus (plugin setting)" },
    { name: "ANTHROPIC_DEFAULT_SONNET_MODEL", value: s.sonnetModel, reason: "Copilot model for Sonnet (plugin setting)" },
    { name: "ANTHROPIC_DEFAULT_HAIKU_MODEL", value: s.haikuModel, reason: "Copilot model for Haiku and background tasks (plugin setting)" },
    ...STATIC_ENV,
  ];
  // [1m] models: compact before the smallest real input limit among them.
  // Claude Code caps this at each model's own window, so 200K models keep theirs.
  const oneM = models.filter((m) => m.id.endsWith("[1m]") && m.inputLimit !== null).map((m) => m.inputLimit as number);
  if (oneM.length > 0) {
    entries.push({
      name: "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
      value: String(Math.min(...oneM)),
      reason: "Compact 1M Copilot models before their real input limit",
    });
  }
  if (claudePath) {
    entries.push({ name: "BB_CLAUDE_CODE_EXECUTABLE", value: claudePath, reason: "Plain claude, not a machine-wide wrapper" });
  }
  return entries;
}

/**
 * The environment the bridge falls back to: the server's last saved entries,
 * with the base URL always taken from proxy.json; without a saved file, the
 * base URL and the static entries (Claude Code then uses its own model names).
 */
export function readFallbackEnv(hostDataDir: string, gateway: Gateway | null): Record<string, string> | null {
  if (gateway === null) return null;
  const env: Record<string, string> = {};
  try {
    const saved = JSON.parse(readFileSync(join(hostDataDir, PROVIDER_ENV_FILE), "utf8")) as { entries?: unknown };
    if (Array.isArray(saved.entries)) {
      for (const e of saved.entries as { name?: unknown; value?: unknown }[]) {
        if (typeof e?.name === "string" && typeof e.value === "string") env[e.name] = e.value;
      }
    }
  } catch {
    // not saved yet
  }
  if (Object.keys(env).length === 0) for (const e of STATIC_ENV) env[e.name] = e.value;
  env.ANTHROPIC_BASE_URL = gateway.url;
  return env;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Fills the fallback environment into the envVars of a bb -> bridge request
 * (`params.options`, `params.config` or `params` itself, as in gateway-key.ts)
 * that has none of this provider's environment (no ANTHROPIC_BASE_URL).
 * Variables bb did send win. Returns the line and whether it changed.
 */
export function withProviderEnv(line: string, fallback: Record<string, string> | null): { line: string; filled: boolean } {
  if (fallback === null || !line.includes('"envVars"')) return { line, filled: false };
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return { line, filled: false };
  }
  const params = isObject(message) && isObject(message.params) ? message.params : null;
  let filled = false;
  const nested = (key: string) => (params !== null && isObject(params[key]) ? (params[key] as Record<string, unknown>) : null);
  for (const holder of [params, nested("options"), nested("config")]) {
    const env = holder?.envVars;
    if (holder && isObject(env) && env.ANTHROPIC_BASE_URL === undefined) {
      holder.envVars = { ...fallback, ...env };
      filled = true;
    }
  }
  return filled ? { line: JSON.stringify(message), filled } : { line, filled };
}
