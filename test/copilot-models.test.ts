import { describe, expect, it } from "vitest";
import { copilotModelSchema, type CatalogFile } from "../contract";
import {
  adjustCatalog,
  baseModelId,
  catalogEntry,
  providerModelsFromConfig,
  toCopilotModels,
  type ProviderModels,
} from "../copilot-models";

// Shapes as copilot-api 2.9.3 serves them on /v1/models.
const copilotChat = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  display_name: `${id} (github-copilot)`,
  object: "model",
  capabilities: { type: "chat" },
  supported_endpoints: ["/v1/messages"],
  ...extra,
});
const copilotImage = {
  id: "github-copilot/gpt-image-2.5-flare",
  type: "image",
  output_modalities: ["image"],
  display_name: "GPT Image 2.5 Flare (github-copilot)",
};
// A LiteLLM gateway (Gateway) behind copilot-api's `providers` config.
const litellm = [
  { id: "gateway/BAAI/bge-small-en-v1.5", owned_by: "openai", mode: "embedding", display_name: "BAAI/bge-small-en-v1.5 (gateway)", type: "model" },
  {
    id: "gateway/team/Qwen/Qwen-latest",
    owned_by: "openai",
    mode: "chat",
    max_input_tokens: 262144,
    max_output_tokens: 262144,
    display_name: "team/Qwen/Qwen-latest (gateway)",
    type: "model",
  },
  { id: "gateway/team/auto", owned_by: "Team", display_name: "team/auto (gateway)", type: "model" },
];

const providers = (entries: Record<string, string[] | null>): ProviderModels =>
  new Map(Object.entries(entries).map(([name, ids]) => [name, ids ? new Set(ids) : null]));
const list = (...data: unknown[]) => ({ object: "list", data });
const ids = (body: unknown, p: ProviderModels = new Map()) => toCopilotModels(body, p).map((m) => m.id);

describe("Copilot models", () => {
  it("keeps Claude ids, prefixes other vendors with my-claude-, and adds [1m] only for a real 1M window", () => {
    const body = list(
      copilotChat("claude-sonnet-5-5", { vendor: "Anthropic", context_window: 1_000_000 }),
      copilotChat("gpt-5.3-codex", { vendor: "OpenAI", context_window: 400_000, input_limit: 272_000 }),
      copilotChat("gemini-4-neon", { vendor: "Google", context_window: 1_048_576 }),
    );
    expect(ids(body)).toEqual(["claude-sonnet-5-5", "my-claude-gpt-5.3-codex", "my-claude-gemini-4-neon[1m]"]);
    const [, codex] = toCopilotModels(body, new Map());
    expect(codex).toMatchObject({ displayName: "gpt-5.3-codex", provider: null, inputLimit: 272_000 });
  });

  it("skips Copilot image models, models hidden from the picker and models without endpoints", () => {
    const body = list(
      copilotImage,
      copilotChat("hidden", { model_picker_enabled: false }),
      copilotChat("no-endpoints", { supported_endpoints: [] }),
      { ...copilotChat("embedding"), capabilities: { type: "embeddings" } },
    );
    expect(ids(body)).toEqual([]);
  });

  it("returns nothing for a body without a data list", () => {
    expect(ids(null)).toEqual([]);
    expect(ids({ error: "x" })).toEqual([]);
  });
});

describe("third-party provider models", () => {
  it("lists a provider's chat models as <provider>/my-claude-<model>", () => {
    const [qwen] = toCopilotModels(list(...litellm), providers({ gateway: ["team/Qwen/Qwen-latest"] }));
    expect(qwen).toEqual({
      id: "gateway/my-claude-team/Qwen/Qwen-latest",
      upstreamId: "gateway/team/Qwen/Qwen-latest",
      provider: "gateway",
      displayName: "team/Qwen/Qwen-latest",
      vendor: "gateway",
      contextWindow: 262_144,
      inputLimit: 262_144,
      reasoningEfforts: [],
    });
  });

  it("shows only the models config.json lists when the provider has a models map", () => {
    expect(ids(list(...litellm), providers({ gateway: ["team/Qwen/Qwen-latest"] }))).toEqual([
      "gateway/my-claude-team/Qwen/Qwen-latest",
    ]);
  });

  it("shows every chat model of a provider without a models map, but no embedding models", () => {
    expect(ids(list(...litellm), providers({ gateway: null }))).toEqual([
      "gateway/my-claude-team/Qwen/Qwen-latest",
      "gateway/my-claude-team/auto",
    ]);
  });

  it("ignores models of providers that are not in config.json, and Copilot's own image models", () => {
    expect(ids(list(...litellm, copilotImage), providers({ other: null }))).toEqual([]);
    expect(ids(list(copilotImage), providers({ "github-copilot": null }))).toEqual([]);
  });

  it("prefers context_window / input_limit and marks 1M models with [1m]", () => {
    const big = { id: "kimi/k3", context_window: 1_048_576, input_limit: 917_504, display_name: "Kimi K3", reasoning_efforts: ["low", "high", "bogus"] };
    const [model] = toCopilotModels(list(big), providers({ kimi: null }));
    expect(model).toMatchObject({
      id: "kimi/my-claude-k3[1m]",
      displayName: "Kimi K3",
      contextWindow: 1_048_576,
      inputLimit: 917_504,
      reasoningEfforts: ["low", "high"],
    });
  });

  it("falls back to the model id for the name and leaves unknown limits null", () => {
    const [model] = toCopilotModels(list({ id: "p/m" }), providers({ p: null }));
    expect(model).toMatchObject({ id: "p/my-claude-m", displayName: "m", contextWindow: null, inputLimit: null });
  });
});

describe("providerModelsFromConfig", () => {
  it("maps each provider to its listed model ids, or null when it lists none", () => {
    const result = providerModelsFromConfig({
      providers: {
        gateway: { type: "anthropic", models: { "team/Qwen/Qwen-latest": {} } },
        open: { type: "openai-compatible" },
        empty: { models: {} },
        broken: "not an object",
      },
    });
    expect([...result.keys()]).toEqual(["gateway", "open", "empty"]);
    expect([...(result.get("gateway") ?? [])]).toEqual(["team/Qwen/Qwen-latest"]);
    expect(result.get("open")).toBeNull();
    expect(result.get("empty")).toBeNull();
  });

  it("is empty without a config file or providers", () => {
    expect(providerModelsFromConfig(null).size).toBe(0);
    expect(providerModelsFromConfig({ auth: {} }).size).toBe(0);
  });
});

describe("catalog entries", () => {
  const qwen = toCopilotModels(list(...litellm), providers({ gateway: ["team/Qwen/Qwen-latest"] }))[0]!;
  const codex = toCopilotModels(list(copilotChat("gpt-5.3-codex", { vendor: "OpenAI", context_window: 400_000 })), new Map())[0]!;
  const catalog: CatalogFile = { defaultModel: "claude-opus-5-5", defaultReasoning: "medium", models: [qwen, codex] };

  it("names the provider instead of GitHub Copilot", () => {
    expect(catalogEntry(qwen, catalog).description).toBe("team/Qwen/Qwen-latest · 262K context · via gateway");
    expect(catalogEntry(codex, catalog).description).toBe("gpt-5.3-codex · OpenAI · 400K context · via GitHub Copilot");
  });

  it("compares provider ids without copilot-api's Claude prefix and suffix", () => {
    expect(baseModelId("gateway/my-claude-team/Qwen/Qwen-latest")).toBe("gateway/team/Qwen/Qwen-latest");
    expect(baseModelId("my-claude-gemini-4-neon[1m]")).toBe("gemini-4-neon");
  });

  it("adds provider models to the bridge's catalog once", () => {
    const existing = { id: "claude-opus-5-5", isDefault: true, supportedReasoningEfforts: [], defaultReasoningEffort: "high" };
    const message = { models: [existing] };
    adjustCatalog(message, catalog, null);
    adjustCatalog(message, catalog, null);
    expect(message.models.map((m) => m.id)).toEqual(["claude-opus-5-5", qwen.id, codex.id]);
  });
});

describe("model cache", () => {
  it("reads entries cached before provider models existed as Copilot models", () => {
    const cached = { id: "my-claude-x", upstreamId: "x", displayName: "X", vendor: null, contextWindow: null, inputLimit: null, reasoningEfforts: [] };
    expect(copilotModelSchema.parse(cached).provider).toBeNull();
  });
});
