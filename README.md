# bb-plugin-claude-copilot

**Claude Code on GitHub Copilot** as its own bb provider: Claude Code running against
GitHub Copilot through an embedded
[copilot-api](https://github.com/caozhiyuan/copilot-api). It sits next to bb's
normal Claude Code provider, which keeps using your Anthropic login.

## Screenshots

**Claude Code on GitHub Copilot** in the model picker, with GPT, Gemini and other
Copilot models next to the Claude models:

![Model picker for Claude Code on GitHub Copilot listing Gemini and GPT models](docs/models.png)

Settings: GitHub sign-in, copilot-api state and model mapping.

![Claude Code on GitHub Copilot settings with GitHub account, copilot-api status and model dropdowns](docs/settings.png)

The **Copilot usage** page: copilot-api's token usage dashboard inside bb.

![Copilot usage page with token totals, cost estimate and a usage chart](docs/usage.png)

## How it works

- **bb's Claude Code provider, vendored.** `vendor/provider-claude-code` is
  bb's built-in Claude Code provider (`plugins/provider-claude-code` in
  [get-bb/bb](https://github.com/get-bb/bb), MIT), copied at a bb
  release; `vendor/UPSTREAM` names the tag and commit. Its only local edits
  are in `patches/provider-claude-code.patch` (Prompt on sandbox escape,
  resuming a deleted session),
  which `scripts/sync-upstream.sh` re-applies on every sync. bb maintains that
  plugin as forkable, so this plugin uses only public packages and a bb
  update can't break it. `server.ts` runs the upstream plugin with a wrapped
  plugin API instead of patching it: the provider is registered as
  `claude-copilot` (own name, icon and sign-in copy; usage maintenance, fast
  mode and claude.ai guided sign-in off; `BB_CLAUDE_CODE_EXECUTABLE` /
  `CLAUDE_CODE_OAUTH_TOKEN` not passed through), its settings are kept by
  this plugin, and its claude.ai usage RPC is dropped. `host.ts` wraps
  upstream's provider bridge (model catalog, below) and serves upstream's
  host handlers next to its own.
- **Embedded copilot-api.** Pinned in this plugin's `package.json`, run with
  bb's own Node (`ELECTRON_RUN_AS_NODE=1`), with its own `COPILOT_API_HOME`
  (`~/.bb/plugins/claude-copilot/host-data/copilot-api`), a random port and a
  generated gateway key (`auth.apiKeys`). A machine-wide copilot-api install,
  its `~/.local/share/copilot-api` state and port 4141 are not used.
- **Thread environment.** `bb.providers.experimental_contributeEnv` gives only
  this provider `ANTHROPIC_BASE_URL`, the Copilot model ids,
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, the `DISABLE_*` flags and plain
  `claude` as `BB_CLAUDE_CODE_EXECUTABLE`. The gateway key is not among them:
  bb records contributed values in each thread's events, so the provider
  bridge adds `ANTHROPIC_AUTH_TOKEN` on the host instead, from copilot-api's
  state file, and only for requests whose `ANTHROPIC_BASE_URL` is the plugin's
  copilot-api (`gateway-key.ts`). Keys made by 0.1.0, which passed it through
  bb, are replaced once.
  `experimental_contributeEnvHealth` reports the provider healthy while the
  proxy runs, so no claude.ai login is needed.
- **Model catalog.** The bridge's model catalog is adjusted on its way to
  bb: every Copilot chat model is added (GPT, Gemini, Grok, ... run through
  copilot-api's Anthropic Messages translation, using its `my-claude-<id>`
  naming, with `[1m]` for models with a 1M context window), and the
  configured default model and reasoning level are preselected. The list is
  cached from copilot-api's `/v1/models` (`copilot-models.json`).
- **Other model providers.** Chat models of the third-party providers in
  copilot-api's `config.json` are added too, as `<provider>/my-claude-<model>`
  (see [Other model providers](#other-model-providers)). Saving `config.json`
  in the settings reloads copilot-api and refreshes the list. The health check
  uses a local admin route, so a slow provider `/models` can't make the proxy
  look down.
- **1M context.** Claude models get 1M through bb's normal Claude Code
  handling (the "Disable 1M context" option turns it off). For other models
  `[1m]` tells Claude Code the window is large; `CLAUDE_CODE_AUTO_COMPACT_WINDOW`
  is set to the smallest input limit among those models so it compacts
  before Copilot rejects a request.
- **Idle stop.** copilot-api stops after 30 idle minutes with no Claude Code on GitHub Copilot activity; the next turn starts it again through the env resolver. bb's model-catalog and health probes neither start it nor count as activity.
- **Fast env resolver, with a host-side fallback.** bb allows a provider's env resolver 5 s and, past that, starts Claude Code without the plugin's variables (so off Copilot). The resolver reads the port and model list from files on the host, waits at most 2.5 s for copilot-api to start (Claude Code retries a refused connection), and never fetches `/v1/models` (that waits for every third-party provider, such as a VPN-only one while offline; model refreshes run in the background with a 2-minute backoff after a failure). It also saves its entries to `host-data/provider-env.json`, and the provider bridge fills them into any command bb sends without `ANTHROPIC_BASE_URL` (`provider-env.ts`).
- **Log rotation.** `host-data/copilot-api.log` moves to `copilot-api.log.1` when it is over 10 MB at copilot-api's start.
- **Prompt on sandbox escape.** Optional setting (off by default) that passes
  `permissions.ask: ["Bash(dangerouslyDisableSandbox:true)"]` via SDK flag
  settings when the Claude Code sandbox is active, so Approve for me mode
  prompts you instead of letting Claude Code's auto-mode classifier approve
  unsandboxed retries. The rule also survives mid-thread permission changes
  and Claude restarts. Plumbed through `vendor/provider-claude-code`
  (`session-params.ts`, `bridge/commands.ts`, `bridge/session-options.ts`,
  `bridge/bridge.ts`) by `patches/provider-claude-code.patch`.
- **Resuming a deleted session.** Claude Code deletes session transcripts
  older than `cleanupPeriodDays` (30 by default), and resuming one failed
  every turn with "No conversation found with session ID". When the
  transcript is gone, the bridge starts a new Claude session under the same
  id, bb notes that the earlier context was lost, and the first prompt tells
  Claude it can read the conversation with `bb thread log --self --all`.
  In `bridge/bridge.ts` and `bridge/session-fork.ts`, by
  `patches/provider-claude-code.patch`.
- **Plan mode** and the rest of Claude Code's bb features come from the
  vendored declaration and bridge.
- **Icon.** The Claude mark and the GitHub Copilot glyph at equal size on a
  diagonal, Claude on top, both in Claude orange (`app.tsx`; `icons/claude-copilot.svg`
  is the monochrome fallback, `icons/claude-copilot-color.svg` and the 256 px
  `icons/claude-copilot.png` the colored one for the marketplace). The Claude Code on GitHub Copilot (ACP) plugin uses
  the same mark in monochrome, so the two are easy to tell apart.

## In bb

- **Settings → Claude Code on GitHub Copilot**: owned by the plugin (not bb's declarative
  form) so it can be ordered and use live data, grouped into four boxes:
  **GitHub Copilot** (device-code sign-in, account and copilot-api start /
  stop / restart, plus a collapsed-by-default `copilot-api config.json` editor
  where plugin-managed gateway keys are hidden and preserved); **Claude Code**
  (bb's standard Claude Code options for this provider, rendered from the
  vendored provider's own setting descriptors); **Additional options**
  (`Prompt on sandbox escape`); and **Models** (Opus / Sonnet / Haiku alias
  dropdowns from Copilot's live model list).
- **Copilot usage** page and sidebar-footer button: copilot-api's usage
  dashboard in a sandboxed iframe whose data requests go through the plugin
  (`/viewer`, `/proxy` routes -> host entry), so it works from bb on a phone
  too. Tabs at the top switch between local copilot-api instances: this
  plugin's (default) and any other copilot-api home with a usage database, except
  other bb plugins' own (found from running copilot-api processes and the default
  `~/.local/share/copilot-api`). Token usage is stored per instance in its
  `copilot-api.sqlite`; other instances are read from a read-only snapshot
  (`VACUUM INTO`) with copilot-api's own query code (`usage-reader.mjs`).
  Subscriptions/quota data comes from GitHub and is the same for all.
- **Copilot credits under the prompt**: the Copilot AI credits the thread's
  Claude Code session has used so far, as copilot-api recorded them (keyed by
  Claude Code's session id), next to bb's context-window control. Only on
  Claude Code on GitHub Copilot threads. Click it for the breakdown: requests, tokens in and out, and credits per
  model. While a window shows it, the plugin checks the session's usage every
  5 seconds and updates the value when it changes; the window itself doesn't
  poll. bb has no plugin slot in that row yet, so the plugin moves its own
  element there and depends on bb's composer layout: if a bb update changes
  that layout, the credits show in the composer's action row instead (before
  the voice and send buttons). On phones and narrow panes they show in a line
  above the composer. The plugin removes its element and observer when the
  composer goes away.
- **Provider usage card**: the Copilot premium-request quota (percent used,
  reset date; the expanded row shows used / entitled AI credits in dollars,
  1 credit = $0.01). Background polls never start an idle copilot-api; they show
  the last value.

## Other model providers

copilot-api can route to other model APIs besides GitHub Copilot: any
Anthropic Messages, OpenAI Chat Completions or OpenAI Responses endpoint, such
as a company LiteLLM gateway. Add the provider to copilot-api's `config.json`
in **Settings → Claude Code on GitHub Copilot → GitHub Copilot → copilot-api
config.json** and save. Its models then show up in the model picker next to
the Copilot models, with "via <provider>" in their description; Claude Code and
the rest of the provider work as with Copilot models.

```json
{
  "providers": {
    "gateway": {
      "type": "anthropic",
      "baseUrl": "https://llm-gateway.example.com",
      "authType": "authorization",
      "apiKey": "<key>",
      "models": { "Qwen/Qwen3-Coder": {} }
    }
  }
}
```

- `type`: prefer `anthropic` when the endpoint serves `/v1/messages` (LiteLLM
  does): Claude Code's requests pass through without translation, and
  streaming comes from the endpoint itself. `openai-compatible` translates to
  `/v1/chat/completions`.
- `baseUrl`: without `/v1`; copilot-api adds `/v1/messages`, `/v1/models`, ...
- `authType`: `authorization` sends `Authorization: Bearer <key>`; the default
  for `anthropic` is `x-api-key`.
- `models`: the models to show. Without it, every chat model the provider's
  `/v1/models` lists is shown, which can include models the key may not use.
  Embedding and image models are never shown.

The key stays in this plugin's copilot-api home
(`~/.bb/plugins/claude-copilot/host-data/copilot-api/config.json`), which only
your user can read. Models with a 1M context window get `[1m]`; others compact
at Claude Code's default window. An endpoint that answers streaming requests
with plain JSON still works, but Claude Code then sends each request twice
(stream, then non-streaming fallback), so prefer an endpoint that streams.
See copilot-api's configuration reference for all provider options.

## Commands

```
bb claude-copilot status   Show the embedded copilot-api state
bb claude-copilot login    Sign in to GitHub Copilot (device code)
bb claude-copilot logout   Sign out of GitHub Copilot
bb claude-copilot start    Start copilot-api
bb claude-copilot stop     Stop copilot-api
```

## Staying in sync with bb

`scripts/sync-upstream.sh <tag>` replaces `vendor/` with bb's provider at a
release tag, e.g. `scripts/sync-upstream.sh desktop-v0.49.0`, and re-applies
`patches/provider-claude-code.patch`. If parts of the patch no longer fit, it
applies the rest, leaves `.rej` files next to the affected files and exits
with code 3: port those hunks by hand, then run
`scripts/sync-upstream.sh --save-patch` and delete the `.rej` files.

After any change to `vendor/` itself, run `scripts/sync-upstream.sh
--save-patch` to rewrite the patch as `vendor/` against the pristine upstream
at `vendor/UPSTREAM`'s tag (it fetches that tag). `test/vendor-patch.test.ts`
fails when `vendor/` no longer contains the patch, and
`test/sandbox-escape.test.ts` when the sandbox-escape ask rule no longer
survives a mid-thread permission change and the restart after it (a patch
can still apply while upstream code around it has changed).

Then:

```sh
npm install
npm run typecheck
npm test        # upstream's own tests plus this plugin's
bb plugin build
```

The GitHub workflow `.github/workflows/sync-upstream.yml` does this every week
for the newest `desktop-v*` release and opens a pull request when the provider
changed; the pull request says whether the patch applied and, if not, which
files to port. Review upstream's diff before merging, in particular changes to
`server.ts` and `src/host.ts`, and keep `package.json`'s dependency ranges in
step with upstream's. Permission and security fixes should be merged promptly.

## Develop

```
npm install
npm run typecheck
npm test
bb plugin build
bb plugin install .        # once
bb plugin reload claude-copilot
```

copilot-api's log: `~/.bb/plugins/claude-copilot/host-data/copilot-api.log`.

## License

MIT. `vendor/provider-claude-code` is bb's code under its MIT license
(`vendor/LICENSE`).
