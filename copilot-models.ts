// Model list and catalog entries for the claude-copilot provider: Copilot and
// copilot-api third-party provider chat models from copilot-api's /v1/models,
// in Claude Code's id convention, and their entries in bb's model catalog.
// No I/O, so host.ts and tests share it.

import {
  copilotModelSchema,
  REASONING_LEVELS,
  type CatalogFile,
  type CopilotModel,
  type ReasoningLevel,
} from "./contract.js";

const EFFORT_DESCRIPTIONS: Record<ReasoningLevel, string> = {
  low: "Low reasoning effort",
  medium: "Medium reasoning effort",
  high: "High reasoning effort",
  xhigh: "Extra high reasoning effort",
  max: "Maximum reasoning effort",
};

function formatTokens(tokens: number): string {
  return tokens >= 1_000_000 ? `${Math.round(tokens / 100_000) / 10}M` : `${Math.round(tokens / 1000)}K`;
}

export function catalogEntry(model: CopilotModel, catalog: CatalogFile): Record<string, unknown> {
  const efforts = model.reasoningEfforts;
  const defaultEffort = efforts.includes(catalog.defaultReasoning)
    ? catalog.defaultReasoning
    : efforts.includes("medium")
      ? "medium"
      : (efforts[0] ?? "low"); // bb requires a value; upstream uses "low" for models without efforts
  const description = [
    model.displayName,
    model.provider ? null : model.vendor,
    model.contextWindow ? `${formatTokens(model.contextWindow)} context` : null,
    model.provider ? `via ${model.provider}` : "via GitHub Copilot",
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    id: model.id,
    model: model.id,
    displayName: model.displayName,
    description,
    reasoningDiscovery: "known",
    supportedReasoningEfforts: efforts.map((effort) => ({ reasoningEffort: effort, description: EFFORT_DESCRIPTIONS[effort] })),
    defaultReasoningEffort: defaultEffort,
    isDefault: false,
  };
}

export function isCatalogEntry(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && "isDefault" in value && "supportedReasoningEfforts" in value;
}

/** Strip copilot-api's Claude compatibility prefix/suffix to compare model ids. */
export function baseModelId(id: string): string {
  return id.replace(/\[1m\]$/i, "").replace(/(^|\/)my-claude-/, "$1");
}

export function adjustCatalog(value: unknown, catalog: CatalogFile, key: string | null): void {
  if (Array.isArray(value)) {
    if (key === "models" && value.some(isCatalogEntry)) {
      const known = new Set(value.filter(isCatalogEntry).map((m) => baseModelId(String(m.id))));
      for (const model of catalog.models) {
        if (!known.has(baseModelId(model.id))) value.push(catalogEntry(model, catalog));
      }
      if (value.some((m) => isCatalogEntry(m) && m.id === catalog.defaultModel)) {
        for (const m of value) if (isCatalogEntry(m)) m.isDefault = m.id === catalog.defaultModel;
      }
    }
    for (const item of value) adjustCatalog(item, catalog, null);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  const supported = record.supportedReasoningEfforts;
  if (
    typeof record.defaultReasoningEffort === "string" &&
    Array.isArray(supported) &&
    supported.some((s) => (s as { reasoningEffort?: unknown })?.reasoningEffort === catalog.defaultReasoning)
  ) {
    record.defaultReasoningEffort = catalog.defaultReasoning;
  }
  for (const [childKey, child] of Object.entries(record)) adjustCatalog(child, catalog, childKey);
}

/** copilot-api's third-party providers (config.json `providers`) with the model ids each lists, if any. */
export type ProviderModels = Map<string, Set<string> | null>;

/** Providers and their listed model ids from copilot-api's parsed config.json. */
export function providerModelsFromConfig(config: Record<string, unknown> | null): ProviderModels {
  const providers = (config?.providers ?? {}) as Record<string, unknown>;
  const result: ProviderModels = new Map();
  for (const [name, raw] of Object.entries(providers)) {
    if (!raw || typeof raw !== "object") continue;
    const models = (raw as Record<string, unknown>).models;
    const ids = models && typeof models === "object" ? Object.keys(models) : [];
    result.set(name, ids.length > 0 ? new Set(ids) : null);
  }
  return result;
}

function stripSuffix(text: string, suffix: string): string {
  return text.endsWith(suffix) && text.length > suffix.length ? text.slice(0, -suffix.length) : text;
}

/** A model copilot-api lists for a third-party provider: `<provider>/<model>`. */
function providerModel(m: Record<string, unknown>, id: string, providers: ProviderModels): { provider: string; model: string } | null {
  const slash = id.indexOf("/");
  const provider = id.slice(0, slash);
  const model = id.slice(slash + 1);
  if (!providers.has(provider) || !model) return null;
  if (m.type === "image" || (Array.isArray(m.output_modalities) && !m.output_modalities.includes("text"))) return null;
  if (typeof m.mode === "string" && m.mode !== "chat") return null; // LiteLLM: embedding, image_generation, ...
  const allowed = providers.get(provider);
  // A provider with `models` in config.json shows only those; its /models may list more than the key may use.
  if (allowed && !allowed.has(model)) return null;
  return { provider, model };
}

/** Copilot and third-party provider chat models from copilot-api's /v1/models, in Claude Code's id convention. */
export function toCopilotModels(body: unknown, providers: ProviderModels): CopilotModel[] {
  const data = (body as { data?: unknown[] } | null)?.data;
  if (!Array.isArray(data)) return [];
  const models: CopilotModel[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Record<string, unknown>;
    const caps = (m.capabilities ?? {}) as Record<string, unknown>;
    const upstreamId = typeof m.id === "string" ? m.id : null;
    if (!upstreamId) continue;
    if (upstreamId.includes("/")) {
      const parsed = providerModel(m, upstreamId, providers);
      if (!parsed) continue; // Copilot image models, unknown providers
      // LiteLLM-style providers report max_input_tokens instead of context_window / input_limit.
      const inputLimit = typeof m.input_limit === "number" ? m.input_limit : typeof m.max_input_tokens === "number" ? m.max_input_tokens : null;
      const contextWindow = typeof m.context_window === "number" ? m.context_window : inputLimit;
      const name = typeof m.display_name === "string" ? m.display_name : typeof m.name === "string" ? m.name : parsed.model;
      const efforts = Array.isArray(m.reasoning_efforts) ? m.reasoning_efforts : [];
      const entry = copilotModelSchema.safeParse({
        // copilot-api's Claude Code convention keeps the provider namespace: <provider>/my-claude-<model>
        id: `${parsed.provider}/my-claude-${parsed.model}${contextWindow !== null && contextWindow >= 1_000_000 ? "[1m]" : ""}`,
        upstreamId,
        provider: parsed.provider,
        displayName: stripSuffix(name, ` (${parsed.provider})`),
        vendor: parsed.provider,
        contextWindow,
        inputLimit,
        reasoningEfforts: REASONING_LEVELS.filter((level) => efforts.includes(level)),
      });
      if (entry.success) models.push(entry.data);
      continue;
    }
    if ((caps.type ?? m.type) !== "chat" && caps.type !== "chat") continue;
    if (m.model_picker_enabled === false) continue;
    if (!Array.isArray(m.supported_endpoints) || m.supported_endpoints.length === 0) continue;
    const contextWindow = typeof m.context_window === "number" ? m.context_window : null;
    const inputLimit = typeof m.input_limit === "number" ? m.input_limit : null;
    const vendor = typeof m.vendor === "string" ? m.vendor : null;
    const anthropic = vendor === "Anthropic" || upstreamId.startsWith("claude-");
    // copilot-api's Claude Code convention: non-Claude names get a my-claude-
    // prefix (copilot-api strips it again) and [1m] tells Claude Code the
    // window is 1M; we add it only when the model really has 1M. Claude models
    // keep their plain ids, like the entries Claude Code lists itself.
    const id = anthropic
      ? upstreamId
      : `my-claude-${upstreamId}${contextWindow !== null && contextWindow >= 1_000_000 ? "[1m]" : ""}`;
    const name = typeof m.display_name === "string" ? m.display_name : typeof m.name === "string" ? m.name : upstreamId;
    const efforts = Array.isArray(m.reasoning_efforts) ? m.reasoning_efforts : [];
    const parsed = copilotModelSchema.safeParse({
      id,
      upstreamId,
      displayName: name.replace(/\s*\(github-copilot\)$/i, ""),
      vendor,
      contextWindow,
      inputLimit,
      reasoningEfforts: REASONING_LEVELS.filter((level) => efforts.includes(level)),
    });
    if (parsed.success) models.push(parsed.data);
  }
  return models;
}
