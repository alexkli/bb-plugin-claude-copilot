import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { JsonValue } from "@get-bb/plugin-sdk/provider-bridge";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";

// "Prompt on sandbox escape" (patches/provider-claude-code.patch) adds
// permissions.ask: ["Bash(dangerouslyDisableSandbox:true)"] to the Claude Code
// flag settings while bb's sandbox is on. The rule must survive mid-thread
// permission changes, both in the live applyFlagSettings payload (which replaces
// the whole permissions object) and in the settings a restarted Claude process
// starts with. vendor-patch.test.ts only checks that the patch hunks are
// present; this checks the behavior, so an upstream rewrite around a hunk that
// still applies cannot drop the rule silently (the desktop-v0.51.0 sync dropped
// the whole option, before this plugin kept its edits in a patch).

const ESCAPE_ASK = "Bash(dangerouslyDisableSandbox:true)";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: (args: unknown) => queryMock(args),
  createSdkMcpServer: vi.fn(() => ({})),
  tool: vi.fn((_name, _desc, _schema, handler) => handler),
}));

// vi.mock is hoisted above this import
import { handleLine } from "../vendor/provider-claude-code/src/bridge/bridge.js";

interface FakeQuery {
  applyFlagSettings: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  emit(message: SDKMessage): void;
  finish(): void;
  [key: string]: unknown;
  [Symbol.asyncIterator](): AsyncIterator<SDKMessage>;
}

interface QueryCall {
  options: {
    settings?: { permissions?: { ask?: string[] } };
    sandbox?: unknown;
    resume?: string;
  };
  prompt: AsyncIterable<SDKUserMessage>;
}

/** A Claude SDK query the test drives: emit() yields messages, close()/finish() ends it. */
function fakeQuery(): FakeQuery {
  const pending: IteratorResult<SDKMessage>[] = [];
  let wake: ((result: IteratorResult<SDKMessage>) => void) | undefined;
  const push = (result: IteratorResult<SDKMessage>) => {
    if (wake) {
      const resolve = wake;
      wake = undefined;
      resolve(result);
    } else {
      pending.push(result);
    }
  };
  const iterator: AsyncIterator<SDKMessage> = {
    next: () => {
      const next = pending.shift();
      return next ? Promise.resolve(next) : new Promise((resolve) => (wake = resolve));
    },
    return: async () => ({ value: undefined, done: true }),
  };
  return {
    applyFlagSettings: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(() => push({ value: undefined, done: true })),
    emit: (message) => push({ value: message, done: false }),
    finish: () => push({ value: undefined, done: true }),
    mcpServerStatus: vi.fn().mockResolvedValue([{ name: "bb-bridge", status: "connected" }]),
    getContextUsage: vi.fn().mockResolvedValue(null),
    initializationResult: vi.fn(),
    interrupt: vi.fn().mockResolvedValue(undefined),
    setModel: vi.fn().mockResolvedValue(undefined),
    setPermissionMode: vi.fn().mockResolvedValue(undefined),
    stopTask: vi.fn().mockResolvedValue(undefined),
    supportedCommands: vi.fn().mockResolvedValue([]),
    [Symbol.asyncIterator]: () => iterator,
  };
}

function resultMessage(sessionId: string): SDKMessage {
  return {
    type: "result",
    subtype: "success",
    duration_ms: 1,
    duration_api_ms: 1,
    is_error: false,
    num_turns: 1,
    result: "ok",
    stop_reason: "end_turn",
    total_cost_usd: 0,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
      service_tier: "standard",
      cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
    },
    modelUsage: {},
    permission_denials: [],
    uuid: "00000000-0000-4000-8000-000000000004",
    session_id: sessionId,
  } as unknown as SDKMessage;
}

function options(providerOptions: Record<string, JsonValue>): Record<string, JsonValue> {
  return {
    permissionMode: "accept-edits",
    permissionScope: "workspace",
    approvalReviewer: "user",
    permissionEscalation: "ask",
    instructions: "test",
    providerOptions: { workflowsEnabled: false, ...providerOptions },
  };
}

function turn(threadId: string, providerThreadId: string, text: string, providerOptions: Record<string, JsonValue>) {
  return {
    threadId,
    providerThreadId,
    clientRequestId: "creq_abcdefghjk",
    input: [{ type: "text", text }],
    options: options(providerOptions),
  };
}

function latestCall(): QueryCall {
  return queryMock.mock.calls.at(-1)?.[0] as QueryCall;
}

async function nextPrompt(call: QueryCall): Promise<void> {
  await call.prompt[Symbol.asyncIterator]().next();
}

describe("prompt on sandbox escape", () => {
  let rootsDir: string;
  let queries: FakeQuery[];

  beforeEach(() => {
    vi.clearAllMocks();
    rootsDir = mkdtempSync(join(tmpdir(), "bb-copilot-escape-"));
    queries = [];
    queryMock.mockImplementation(() => {
      const query = fakeQuery();
      queries.push(query);
      return query;
    });
  });

  afterEach(() => {
    queries.forEach((query) => query.finish());
    rmSync(rootsDir, { recursive: true, force: true });
  });

  /** Starts a thread, runs one turn, then a turn that removes a writable folder (a live permission change plus a restart). */
  async function runThread(promptOnSandboxEscape: boolean) {
    const bridge = createBridgeJsonRpcTestHarness(handleLine);
    const api = join(rootsDir, "api");
    const storage = join(rootsDir, "storage");
    mkdirSync(api);
    mkdirSync(storage);
    const threadId = `thread-escape-${promptOnSandboxEscape}`;
    const both = { additionalWorkspaceWriteRoots: [api, storage], promptOnSandboxEscape };
    const startAsk: (string[] | undefined)[] = [];
    try {
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: options(both),
      });
      const started = (await bridge.waitForResponse(1)) as unknown as { result: { providerThreadId: string } };
      const providerThreadId = started.result.providerThreadId;
      startAsk.push(latestCall().options.settings?.permissions?.ask);

      bridge.sendRequest(2, "turn/start", turn(threadId, providerThreadId, "use both folders", both));
      await nextPrompt(latestCall());
      await bridge.waitForResponse(2);
      queries[0]?.emit(resultMessage(providerThreadId));
      await bridge.flushWork();

      bridge.sendRequest(
        3,
        "turn/start",
        turn(threadId, providerThreadId, "without the api folder", {
          additionalWorkspaceWriteRoots: [storage],
          promptOnSandboxEscape,
        }),
      );
      await bridge.flushWork();
      const live = queries[0]?.applyFlagSettings.mock.calls.at(-1)?.[0] as
        | { permissions?: { ask?: string[] } }
        | undefined;
      const restarted = latestCall().options;
      await nextPrompt(latestCall());
      await bridge.waitForResponse(3);

      bridge.sendRequest(4, "thread/stop", {
        threadId,
        providerThreadId,
        intent: "interrupt",
        activeTurnId: null,
      });
      await bridge.flushWork();
      queries.at(-1)?.finish();
      await bridge.waitForResponse(4);
      return { startAsk: startAsk[0], live, restarted, queryCount: queries.length };
    } finally {
      bridge.restore();
    }
  }

  it("keeps the ask rule through a live permission change and the restart after it", async () => {
    const { startAsk, live, restarted, queryCount } = await runThread(true);
    expect(startAsk).toEqual([ESCAPE_ASK]);
    expect(live?.permissions?.ask).toEqual([ESCAPE_ASK]);
    expect(queryCount).toBe(2);
    expect(restarted.sandbox).toBeDefined();
    expect(restarted.settings?.permissions?.ask).toEqual([ESCAPE_ASK]);
  });

  it("adds no ask rule when the option is off", async () => {
    const { startAsk, live, restarted } = await runThread(false);
    expect(startAsk).toBeUndefined();
    expect(live?.permissions).not.toHaveProperty("ask");
    expect(restarted.settings?.permissions).not.toHaveProperty("ask");
  });
});
