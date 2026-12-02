# Tech spec: plugin API for local web apps

**Status:** Reviewed (one tech-spec review round, fixes applied). Logic spec: [logic.md](logic.md), including its 2026-12-02 amendments. Tier gate fired: the work crosses main, shared, preload and renderer, and touches far more than 3 source files.

All paths are relative to the repo root. Line numbers are from commit `1b86a42074` and drift, so re-resolve every anchor at dispatch.

## Architecture

The work splits into seven clusters. Each owns its files, and the shapes they share are pinned under [Data models](#data-models). Back-links: [Conceptual model](logic.md#conceptual-model), [Scope and non-goals](logic.md#scope-and-non-goals).

| Cluster                                      | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Logic anchor                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| A. Shared contracts                          | `src/shared/plugins/plugin-manifest.ts`, `plugin-manifest-contribution-validation.ts`, `plugin-capabilities.ts`, `plugin-consent-fingerprint.ts`, `plugin-host-api.ts`, `plugin-host-protocol.ts`, `plugin-panel-bridge.ts`, new `plugin-service-manifest.ts`, new `plugin-panel-push.ts`, `src/main/plugins/plugin-discovery.ts`                                                                                                                                                                                                                             | [The plugin author's contract](logic.md#the-plugin-authors-contract)                           |
| B. Panel lanes, push and messaging (main)    | `src/shared/plugins/plugin-panel-message-budget.ts`, `plugin-panel-call-admission.ts`, `src/main/plugins/plugin-panel-controller.ts`, `plugin-host-method-bindings.ts`, `plugin-host-methods.ts`, `plugin-service.ts`, `plugin-service-options.ts`, `plugin-list-projection.ts`, new `plugin-panel-push-hub.ts`, `src/main/startup/main-process-plugins.ts`, `src/main/runtime/rpc/methods/plugins.ts`, `src/main/ipc/plugins.ts`, `src/shared/rpc-contract/plugins-params.ts`, `src/shared/rpc-contract/rpc-params-catalog.generated.ts`                     | [Data flow](logic.md#data-flow)                                                                |
| C. Main-area tab and panel client (renderer) | `src/shared/tab-types.ts`, `src/shared/workspace-session-tab-type-schema.ts`, the switch sites under [Main-area tab](#c-main-area-tab-and-panel-client), new `src/renderer/src/components/plugin-tab/*`, new `src/renderer/src/lib/ensure-plugin-tab.ts`, `src/renderer/src/components/right-sidebar/plugin-panel-bridge-host.ts`, `PluginPanel.tsx`, `use-right-sidebar-activity-items.ts`, `src/shared/plugins/plugin-panel-shell.ts`, `src/preload/api/plugins-bridge.ts`, `src/preload/api/plugin-host-api.ts`, `src/renderer/src/store/plugin-panels.ts` | [SC-1](logic.md#behavior-and-scenarios), [Screens](logic.md#screens)                           |
| D. Services (main)                           | new `src/main/plugins/plugin-service-*.ts` (listed below), `src/main/plugins/plugin-worker-env.ts` (export only)                                                                                                                                                                                                                                                                                                                                                                                                                                              | SC-4 to SC-8, SC-15 and SC-16 in [Behavior and scenarios](logic.md#behavior-and-scenarios)     |
| E. Settings and consent UI                   | `src/renderer/src/components/settings/PluginConsentDialog.tsx`, `PluginSettingsRow.tsx`, `plugin-capability-presentation.ts`, new `PluginServiceEnvList.tsx`, `src/main/plugins/plugin-enablement.ts` (consent snapshot)                                                                                                                                                                                                                                                                                                                                      | SC-9 in [Behavior and scenarios](logic.md#behavior-and-scenarios), [Screens](logic.md#screens) |
| F. Links                                     | new `src/main/plugins/plugin-external-url-policy.ts`, `src/main/plugins/plugin-host-service-bindings.ts`, `src/main/ipc/shell.ts`                                                                                                                                                                                                                                                                                                                                                                                                                             | SC-10 and SC-13 in [Behavior and scenarios](logic.md#behavior-and-scenarios)                   |
| G. Sample plugin                             | new `examples/plugins/local-app-sample/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | [Scope and non-goals](logic.md#scope-and-non-goals) ("Done when")                              |

**Process model.** A service is launched with `spawnManagedProviderProcess` (`src/main/provider-process/managed-provider-process.ts:77`) and gets a `ProviderProcessLaunch` of `{command, args, cwd, env}` (`provider-process-launch.ts:1`). Pass `inheritedEnv: {}` so the child sees only the service env. Reuse this machinery as it is, under the provider name. It already provides four things:

- the POSIX parent-death supervisor (`supervisedPosixLaunch`, `provider-process-supervisor.ts:223`, owner pid = Quirky);
- group reporting over the `'ipc'` stdio slot;
- `guardSupervisedProviderGroup`;
- an 8 KiB stderr tail, plus `close()` and `terminateTree()`.

The stop ladder is the supervisor's default: stdin end, then SIGTERM to the service group, then SIGKILL after `PROVIDER_SIGTERM_GRACE_MS` (3000 ms, logic amendment 2026-12-02). Keep stdin open for the service's whole life, because `lifetime: 'session'` stops the child when stdin ends. Never call `signalProcessTree` on the returned child. It is the supervisor, in a different group from the service. Use `close()` and `terminateTree()`.

**Where services run.** Services run on whichever host runs `PluginService`: the desktop main process, or `quirky serve`. Host-side RPC ships for every new path, but no client renders remote plugin panels (logic amendment 2026-12-02, ledger entry filed). Cluster C therefore wires only the local renderer through preload IPC.

## Code references

### A. Shared contracts

Back-links: [The plugin author's contract](logic.md#the-plugin-authors-contract), [Host API additions](logic.md#host-api-additions), [Decisions Locked](logic.md#decisions-locked).

- `src/shared/plugins/plugin-manifest.ts`:
  - `panelContributionSchema` (:44): add `location`.
  - `contributes` (:96-116): add optional `services`. Consumers read an absent value as `[]`, because a schema default would make every existing `contributes` literal in tests fail to compile.
  - Add `PLUGIN_SERVICE_LIMIT = 4` near `PLUGIN_PANEL_LIMIT` (:34).
- New `src/shared/plugins/plugin-service-manifest.ts` exports:
  - `serviceContributionSchema`;
  - `PluginServiceContribution`;
  - `matchServiceEnvNames(patterns, env): string[]`;
  - `PLUGIN_SERVICE_ENV_PREFIX_MIN = 3`.
- `src/shared/plugins/plugin-manifest-contribution-validation.ts`: extend the type (:8-21) and add these rules to the cross-field section (:92-140):
  - A non-empty `services` requires capability `service`.
  - Service ids are unique.
  - Numeric `port` values are unique within the manifest.
- `src/shared/plugins/plugin-capabilities.ts`:
  - Add `panel:invoke`, `service`, `browser:open` and `shell:openExternal` to `PLUGIN_CAPABILITY_KINDS` (:15).
  - Add entries to `PLUGIN_CAPABILITY_DESCRIPTIONS` (:35). The record is exhaustive, so the compiler forces each one.
  - `plugin-host-protocol.ts:19` follows by compile error.
- `src/shared/plugins/plugin-consent-fingerprint.ts`: extend the subject type (:5) and `canonicalizePluginConsent` (:24) with each service's `id`, `command`, `args` and sorted `env` patterns. Append these only when `services` is non-empty, so a manifest without services canonicalizes byte-identically.
- `src/shared/plugins/plugin-host-api.ts`:
  - Add the seven specs in [Data models](#data-models) to `PLUGIN_HOST_API_V0` (:122).
  - Extend the `scope` union (:98) with `'plugin-own'` and `'desktop-links'`.
  - Add `lane: 'host' | 'own-plugin'` to `PluginHostMethodSpec` (:98). `spec()` (:115) defaults it to `'host'`.
  - The `'own-plugin'` methods are `commands.invoke`, `panels.open` and `service.fetch`.
  - `panel: true` goes on every new method except `panels.publish`, which is worker-only.
  - Export `getPluginPanelActionLane(action: string): 'host' | 'own-plugin' | null`, so admission can pick a lane before parsing.
- `src/shared/plugins/plugin-panel-bridge.ts`:
  - Add `PANEL_OWN_PLUGIN_MESSAGE_MAX_BYTES = 1048576` and `PANEL_OWN_PLUGIN_RATE_LIMIT = { maxMessages: 120, perMs: 10_000 }` beside :22-23.
  - Add `PANEL_PUSH_TYPE = 'quirky-panel-push'` and `PANEL_OPEN_LINK_TYPE = 'quirky-panel-open-link'` beside :16-17.
  - Extend `PluginPanelActionErrorCode` (:62) as pinned below.
- New `src/shared/plugins/plugin-panel-push.ts`: the push envelope schema (pinned).
- `src/main/plugins/plugin-discovery.ts:104-117`: before `parsePluginManifest`, read `engines.quirky` with a lenient schema (`z.object({ engines: z.object({ quirky: quirkyEngineRangeSchema }) }).passthrough()`). When it parses and `satisfiesQuirkyEngineRange` (`plugin-manifest.ts:159`) fails, report the existing engine-mismatch error. Only then run the strict parse. Logic amendment 2026-12-02, SC-14(a).

### B. Panel lanes, push and messaging

Back-links: [Data flow](logic.md#data-flow), SC-2, SC-3, SC-11, SC-12 and SC-17 in [Behavior and scenarios](logic.md#behavior-and-scenarios).

- `src/shared/plugins/plugin-panel-message-budget.ts`: add `retryAfterMs(now): number` to `PanelMessageBudget` (:13). `createPanelMessageBudget(limits?)` (:19) already takes limits.
- `src/shared/plugins/plugin-panel-call-admission.ts`:
  - `createPluginPanelCallAdmission` (:37) keeps two budgets per plugin key.
  - `admitPluginPanelCall` (:15) reads `action` from the raw message, which admission sees before schema parsing (`plugin-panel-controller.ts:72-79`). It picks the lane with `getPluginPanelActionLane`, where an unknown action uses the host lane.
  - It returns `{ code: 'rate_limited', retryAfterMs }`.
- `src/main/plugins/plugin-panel-controller.ts`:
  - `PluginPanelControllerOptions` (:20) gains `onPanelOpened?(pluginKey: string): void`. `open` (:51) calls it on every open. Callers must be idempotent, because `PluginPanel` re-reads the entry on every `plugins:changed`.
  - `execute` (:63) is otherwise unchanged.
- `src/main/plugins/plugin-host-method-bindings.ts`:
  - Add handlers for `commands.invoke`, `panels.publish` and `panels.open` to `HANDLERS` (:71). The size check at :175 must pass.
  - Extend `PluginHostServices` (:19) with:
    - `invokeOwnCommand(commandId, args): Promise<unknown>`;
    - `publishToPanels(topic, data): number`;
    - `openOwnPanel(panelId): boolean`.
- `src/main/plugins/plugin-host-methods.ts`: add `summarizeParams` cases (:121) for every new mutating method.
- `src/main/plugins/plugin-service.ts`: `executeHostCall` (:239) wires the three services.
  - `invokeOwnCommand` calls `this.invokeCommand(pluginKey, …)` (:263).
  - `publishToPanels` calls the push hub.
  - `openOwnPanel` calls the injected `openPanelInRenderer` option.
- `src/main/plugins/plugin-service-options.ts` (:4) gains two optional fields:
  - `openPanelInRenderer?(pluginKey, panelId): boolean`. It returns `false` when no window exists (headless).
  - `resolveLoginShellEnv?(): Promise<NodeJS.ProcessEnv>`. Cluster D consumes it, and it defaults to `resolveLoginShellEnvironment` (`src/main/startup/login-shell-environment.ts:241`).
- New `src/main/plugins/plugin-panel-push-hub.ts`: `PluginPanelPushHub` with `publish(push: PluginPanelPush): number` and `subscribe(listener): () => void`.
- `src/main/startup/main-process-plugins.ts`:
  - Construct the hub.
  - Send `plugins:panelPush` to every `BrowserWindow`, beside the `plugins:changed` send (:111).
  - Inject `openPanelInRenderer`, which sends `plugins:openPanel` `{pluginKey, panelId}` to the focused window, else the first window.
  - Inject `resolveLoginShellEnv`.
- `src/main/runtime/rpc/methods/plugins.ts`: add `plugins.panelPushSubscribe`, a streaming method (`defineStreamingMethod`, `src/main/runtime/rpc/core.ts:190`, modeled on `session.tabs.subscribe` at `src/main/runtime/rpc/methods/session-tabs.ts:107`) with permission `workspace`. Add `plugins.restartService` and `plugins.setSecret` with permission `host-admin`. Their bodies call Cluster D's controller, so wire them through `PluginService` methods that Cluster D implements. Cluster B adds only the method shells and `PluginService` signatures that throw `not_implemented`.
- `src/main/ipc/plugins.ts` (:89): add `plugins:restartService` and `plugins:setSecret` handlers, with the same `PluginService` signatures.
- `src/main/plugins/plugin-list-projection.ts`: project `location` on `PluginListPanelEntry` (:28). Leave `services` empty until Cluster D fills it.
- `src/shared/rpc-contract/plugins-params.ts`: add params for the three RPC methods. Regenerate with `node config/scripts/generate-rpc-params-catalog.mjs`.

### C. Main-area tab and panel client

Back-links: SC-1 and SC-16 in [Behavior and scenarios](logic.md#behavior-and-scenarios), [Screens](logic.md#screens).

- `src/shared/tab-types.ts`: add `'plugin'` to `TabContentType` (:19), `WorkspaceVisibleTabType` (:31) and `toVisibleTabType` (:42). For a plugin tab, `entityId` is the tab key from `pluginPanelTabKey` (`src/shared/plugins/plugin-tab-key.ts`).
- `src/shared/workspace-session-tab-type-schema.ts:4,14`: add `'plugin'` to both enums. Without it, restore drops the tab.
- Switch sites that must handle `'plugin'`, using the simulator tab as the template:
  - `src/shared/workspace-layout/workspace-layout-command-types.ts:141` (exclude it from the editor family)
  - `src/shared/workspace-layout/old-client/old-client-session-tabs-projection.ts:167`
  - `src/shared/workspace-session-terminal-tab-close.ts:141`
  - `src/renderer/src/components/tab-group/TabGroupPanel.tsx:185-203,338-341`: the editor fallback excludes `'plugin'`, and `PluginMainTab` renders in the body (:327).
  - `src/renderer/src/components/tab-bar/tab-bar-item-model.ts`, `group-tab-order.ts:6`, `TabBarItemRow.tsx`, `tab-bar-item-surface.tsx:72-84`, `use-tab-bar-item-projection.ts:74`
  - `src/renderer/src/components/tab-group/tab-drag-data.ts:13`, `workspace-tab-close-commands.ts:50-71`, `useTabGroupActivationCommands.ts:99-135`
  - `src/renderer/src/hooks/ipc-tab-switch.ts:77`, `src/renderer/src/lib/tab-number-shortcuts.ts:94`, `src/renderer/src/components/terminal/tab-type-cycle.ts:46`
  - `src/renderer/src/store/slices/tabs/tabs-reconciliation.ts:122-129`: a plugin tab is always renderable, and its placeholders cover a missing or disabled plugin.
  - `src/renderer/src/components/floating-terminal/*`, `src/renderer/src/store/floating-workspace-panel-selector.ts:78`
  - `src/renderer/src/components/tab-bar/open-tab-search.ts:39,71`
- New `src/renderer/src/lib/ensure-plugin-tab.ts`: `ensurePluginTab(worktreeId, tabKey, options?)`, mirroring `ensureSimulatorTab` (`src/renderer/src/lib/ensure-simulator-tab.ts:~95`). It matches `contentType === 'plugin' && entityId === tabKey`, then activates the tab or creates it with `createUnifiedTab` (`store/slices/tabs/tabs-create-actions.ts:30`).
- New `src/renderer/src/components/plugin-tab/PluginMainTab.tsx`. It mounts `PluginPanel` (`src/renderer/src/components/right-sidebar/PluginPanel.tsx`, props `{tabKey}`, no sidebar coupling). It shows:
  - the status strip, driven by `service-status` pushes;
  - the disabled placeholder (SC-16), with Enable calling `window.api.plugins.setEnabled`;
  - the not-installed placeholder.

  Host-owned chrome uses `SECURITY_SURFACE_CLASS` (`src/renderer/src/components/ui/security-surface.tsx`). The host-update placeholder (SC-14(b)) is not built, because no remote client exists.

- `src/renderer/src/components/right-sidebar/use-right-sidebar-activity-items.ts:141`: a panel with `location === 'main'` keeps its activity item, and clicking it calls `ensurePluginTab` for the active worktree instead of routing the sidebar.
- New `src/renderer/src/components/cmd-j/plugin-panel-quick-actions.ts`, a sibling of `plugin-quick-actions.ts:7`. Spread it at `src/renderer/src/components/use-worktree-jump-palette-project-targets.ts:50`.
- `src/renderer/src/store/plugin-panels.ts` and `src/preload/api/plugin-host-api.ts:12`: add `location` to `PluginHostPanel`.
- `src/renderer/src/components/right-sidebar/plugin-panel-bridge-host.ts`:
  - The single `createPanelMessageBudget()` (:71) becomes one budget per lane.
  - Add a push sender that coalesces pushes per animation frame into one `{type: PANEL_PUSH_TYPE, pushes}` message. It posts only to the current frame and checks identity as `respond` does (:89).
  - Parse `PANEL_OPEN_LINK_TYPE` after the pong branch (:96-112) and call `window.api.plugins.openLink(sessionToken, href)`.
- `src/shared/plugins/plugin-panel-shell.ts`:
  - The prelude (:57-101) defines `window.quirky` (pinned).
  - Link and `window.open` interception (:75-87) still cancels navigation, then posts `PANEL_OPEN_LINK_TYPE` for `http:`, `https:` and `file:` hrefs.
  - The CSP (:20-22) is unchanged.
- `src/preload/api/plugins-bridge.ts` and `plugin-host-api.ts` gain:
  - `onPanelPush(cb)` and `onOpenPanel(cb)`, both copying `onChanged` at `plugins-bridge.ts:52-59`;
  - `openLink(sessionToken, href)`, which routes to `plugins:panelAction` with action `shell.openExternal`;
  - `restartService(pluginKey, serviceId)`;
  - `setSecret(pluginKey, name, value)`;
  - `onServicesChanged(cb)`.

  Renderer handling of `onOpenPanel`: `location === 'main'` calls `ensurePluginTab` on the active worktree, and anything else routes the right sidebar.

- Shared health key: one `tabKey` mounted in two workspaces shares the `setPanelHealth` key and the frame name. This is accepted. Both tabs show the same plugin's health.

### D. Services

Back-links: [Key decisions and rationale](logic.md#key-decisions-and-rationale), SC-4 to SC-8, SC-15 and SC-16 in [Behavior and scenarios](logic.md#behavior-and-scenarios).

New files, one responsibility each, under `src/main/plugins/`:

- `plugin-service-backoff.ts`: a pure state machine. Delays are `[1000, 5000, 30000]`, then `300000` repeated. It tracks consecutive failures, reports `failed` at 3 or more, and resets after 600000 ms healthy. Its counterpart for workers is `PluginSupervisor` (`plugin-supervisor.ts:38`), which keeps its own policy.
- `plugin-service-env.ts`: `buildPluginServiceEnv(input)` (pinned). It imports `WORKER_ENV_ALLOWLIST` from `plugin-worker-env.ts:8`, where adding `export` is the only change allowed in that file.
- `plugin-service-process.ts`: wraps `spawnManagedProviderProcess` for one service, as described in [Architecture](#architecture). It exposes the reported pgid, the stderr tail (last 20 lines), `stop()` (calls `close()`, falls back to `terminateTree()`) and `onExit`.
- `plugin-service-readiness.ts`:
  - The ready probe: health 2xx, else a TCP connect to the port, else immediately when no port. The cap is 30000 ms.
  - The health poll: every 30000 ms with a 5000 ms timeout. Three failures in a row count as a crash.
  - The port-in-use preflight for numeric ports: `lsof -nP -iTCP:<port> -sTCP:LISTEN -Fpc` through `runProcess` (`@quirky/process-host`), giving the pid and process name.
- `plugin-service-pid-ledger.ts`: `<pluginsDataDir>/<qualifiedKey>/service-pids.json` (`pluginDataDir`, `plugin-storage-store.ts:23`).
  - Record: `{serviceId, supervisorPid, servicePgid, resolvedCommand, args, startedAt}`.
  - Writes happen after the group report and before the ready probe. A confirmed exit removes the record.
  - `sweep()` runs once before any service starts. For each record it lists the group with `ps -o pid=,command= -g <servicePgid>`. It sends SIGKILL to `-servicePgid` only when some member's command line starts with `resolvedCommand` followed by the recorded args joined by spaces. Otherwise it drops the record.
- `plugin-service-runner.ts`: one service's lifecycle. It combines process, readiness, backoff and ledger. Each state change goes out as a `service-status` push and as a `servicesChanged` notification.
- `plugin-service-controller.ts`: reconciles approved, enabled plugins to runners, mirroring `PluginWorkerController.reconcile` (`plugin-worker-controller.ts:119`).
  - `start: "startup"` starts at reconcile.
  - `start: "panelOpen"` starts from `onPanelOpened`, idempotently.
  - Services stop on disable, uninstall, consent going to pending, and dispose.
  - It also exposes `restart(pluginKey, serviceId)`, `setSecretAndRestart(pluginKey, name, value)` (through `PluginSecretsStore.set`, `plugin-secrets-store.ts:93`) and `snapshot(pluginKey)` for the projection.
- `plugin-service-proxy.ts`: `service.fetch` through global `fetch`.
  - It uses an `AbortController` with a 30000 ms deadline and `redirect: 'manual'`.
  - It sets the `Host` and token headers, and drops the panel-supplied `host`, `cookie` and `x-quirky-*` headers.
  - Bodies are capped at 1 MiB in both directions by counting stream bytes.
  - `set-cookie` is stripped from the result.
- `plugin-service-events.ts`: the SSE client. It reconnects on `[1000, 5000, 30000]`, sends `Last-Event-ID`, and parses `event:`, `data:` and `id:`. An event over 1 MiB is dropped and logged. Each event is published to the hub.

Edits to existing files:

- `src/main/plugins/plugin-service.ts`:
  - Construct the controller.
  - Call `controller.reconcile` wherever `workerController.reconcile` runs (:171, :321).
  - Run `sweep()` in `initialize`.
  - Wire `onPanelOpened`.
  - Implement the `restartService` and `setSecret` methods stubbed by Cluster B.
  - Send `plugins:servicesChanged` `{pluginKey, services}` through a new option, so `plugins:changed` (which reloads panel entries) is not overloaded.
  - Await `controller.dispose()` in `dispose()` (:325). It rides the `plugin-hosts` teardown barrier (`src/main/startup/main-process-quit.ts:284`).
- `src/main/plugins/plugin-list-projection.ts`: fill `services` from `controller.snapshot`. The order is fixed: B lands first.

### E. Settings and consent UI

Back-links: SC-9 in [Behavior and scenarios](logic.md#behavior-and-scenarios), [Screens](logic.md#screens), [Open questions](logic.md#open-questions).

- Consent snapshot: alongside `pluginConsents` (normalized at `src/main/plugins/plugin-enablement.ts:45`), persist `pluginConsentSnapshots: Record<qualifiedKey, ConsentSnapshot>` (pinned), written in the same handler that writes the fingerprint. The reconsent dialog diffs the manifest's current consent subject against the snapshot. Without a snapshot it falls back to listing everything under "New".
- `PluginConsentDialog.tsx` (:179-196):
  - The service row shows `resolvedCommand`.
  - The env row shows patterns with their matched names, through new `PluginServiceEnvList`.
  - Reconsent splits rows into "New" and "Already allowed".
- `plugin-capability-presentation.ts`: one i18n key per new capability kind.
- `PluginSettingsRow.tsx`:
  - The service status badge goes in the badge row (:170-196).
  - The env list goes below the description (:205-208), with a secret-override input that calls `setSecret`.
  - "Restart service" goes in the overflow menu (:234-262), and the service logs ride the existing `PluginLogs` (:80).
  - Live updates come from `onServicesChanged`.
- Logic open questions: no existing component covers the status strip, the consent env row or the settings env list. Cluster C builds the status strip, Cluster E builds `PluginServiceEnvList`, and both use `Badge`, `Button` and the status tokens (`PluginSettingsRow.tsx:76`).

### F. Links

Back-links: SC-10 and SC-13 in [Behavior and scenarios](logic.md#behavior-and-scenarios), [Decisions Locked](logic.md#decisions-locked).

- New `src/main/plugins/plugin-external-url-policy.ts`: `decideExternalUrl(url): Promise<{ok:true, url} | {ok:false, code:'url_not_allowed'}>`.
  - `http:` and `https:` are allowed.
  - `file:` goes through `fs.promises.realpath`. It is refused when the target path or any ancestor ends in `.app`, or when the target's extension is one of `.command`, `.terminal`, `.tool`, `.sh`, `.zsh`, `.bash`, `.pkg`, `.dmg`, `.workflow`, `.scpt` or `.applescript`, or when it is a regular file with any execute bit set.
  - Every other scheme is refused.
- `src/main/ipc/shell.ts:153-166`: move the http/https check into an exported `isHttpUrl` in the policy module, and keep the handler's behavior identical.
- `src/main/plugins/plugin-host-service-bindings.ts`: extend `PluginRuntimeDelegate` (:10) with `browserTabCreate` (`src/main/runtime/browser/browser-tab-creation.ts:37`) and `browserTabSwitch` (`browser-tab-queries.ts:96`). Bind the three handlers in `plugin-host-method-bindings.ts` after Cluster B's handlers (an ordering edge).
- Headless hosts have no `BrowserWindow` (`BrowserWindow.getAllWindows().length === 0`). There, `browser.openTab`, `browser.focusTab` and `shell.openExternal` return the existing `unavailable` code.

### G. Sample plugin

Back-link: [Scope and non-goals](logic.md#scope-and-non-goals) ("Done when").

`examples/plugins/local-app-sample/` holds:

- `quirky-plugin.json`: one `main`-location panel, one service (`command: "node"`, `args: ["server.mjs"]`, `port: "auto"`, health and events paths, `env: ["LOCAL_APP_SAMPLE_*"]`), one worker command, and all four new capabilities.
- `ui/index.html`: a single file that uses `window.quirky.service.fetch`, `quirky.on('service-event')`, `quirky.commands.invoke`, and a link.
- `server.mjs`: plain `node:http` with no dependencies. It has the token-check middleware (403 without the right `X-Quirky-Service-Token`), `/health`, a JSON route, and an SSE `/events` route that ticks.
- `main.js`: a worker with one command that calls `panels.publish`.

## Contracts & interfaces

Back-links: [Host API additions](logic.md#host-api-additions), [Data flow](logic.md#data-flow).

- **Chokepoint.** Every new host method goes through `executePluginHostCall` (`plugin-host-methods.ts:31`). Its order is unchanged: gate, bound lookup, params parse, services, audit, handler, result parse. Audit summaries contain at most a URL origin and never env values or tokens.
- **Gate.** `gatePluginHostCall` (`plugin-capability-gate.ts:34`) keeps its shape, and each new spec names one capability.

Per-method contracts:

| Method                           | Preconditions                                                                                                      | Postconditions                                                                                                                | Errors                                                                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `commands.invoke`                | the command is in the caller's `contributes.commands` and is not an `action` alias                                 | the worker started if needed; returns the handler's result                                                                    | `invalid_request` (unknown command), the worker's own error, `consent_required`                                                       |
| `panels.publish`                 | worker caller; `topic` 1..64 chars                                                                                 | every mounted panel frame of the caller's plugin receives one `publish` push; returns the hub's listener count                | `payload_too_large` (over 1 MiB)                                                                                                      |
| `panels.open`                    | `panelId` is the caller's own                                                                                      | the panel is focused or opened (main location: a tab in the active worktree; sidebar: the sidebar routes); returns `{opened}` | `{opened: false}` on a headless host                                                                                                  |
| `service.fetch`                  | `serviceId` is in the caller's manifest; `path` matches the REGEX below; method is GET, POST, PUT, PATCH or DELETE | `{status, headers, body}`; any upstream status is a result                                                                    | `service_unavailable` (not running or not owned, the same code on purpose), `service_timeout`, `payload_too_large`, `invalid_request` |
| `browser.openTab`                | URL is http or https; a desktop window exists                                                                      | a browser tab opens in the active worktree; `tabId` is the `browserPageId`                                                    | `url_not_allowed`, `unavailable`                                                                                                      |
| `browser.focusTab`               | `tabId` was returned by `openTab` for this plugin in this session                                                  | the tab is selected and focused; `{focused: false}` if it no longer exists                                                    | `unavailable`                                                                                                                         |
| `shell.openExternal`             | a desktop window exists                                                                                            | the URL is opened by the OS                                                                                                   | `url_not_allowed`, `unavailable`                                                                                                      |
| RPC `plugins.panelPushSubscribe` | permission `workspace`; params `{pluginKey}`                                                                       | streams pushes for that plugin until abort; cleaned up on abort                                                               | `invalid_request`                                                                                                                     |
| RPC/IPC `plugins.restartService` | permission `host-admin`; the plugin is approved and enabled                                                        | that runner restarts at once, and the backoff count is kept                                                                   | `service_unavailable`                                                                                                                 |
| RPC/IPC `plugins.setSecret`      | permission `host-admin`; `name` matches one of the plugin's service env patterns                                   | the secret is stored, then that plugin's services restart                                                                     | `invalid_request`                                                                                                                     |

`REGEX:` service path: `^/(?!/)\S*$`

Invariants:

- **Lanes.** Panel calls in the own-plugin lane use 1 MiB and 120 per 10 s. Host-lane calls keep 64 KiB and 30 per 10 s. Pushes and results skip admission but keep the 1 MiB cap. An oversized push is dropped and logged.
- **Push delivery.** A push reaches every mounted frame of that plugin in the local renderer, plus every RPC subscriber. A remounted frame gets no backlog, so plugins resync on mount and on `service-status: running`.
- **Runner.** There is at most one live process per `(pluginKey, serviceId)` per host. No runner starts before the ledger sweep finishes. Stopping always goes through the supervisor's group stop, never a leader-only kill.
- **Consent.** A change to a service's `id`, `command`, `args` or `env` patterns changes the fingerprint. A change to the resolved command path does not.

## Data models

Back-link: [The plugin author's contract](logic.md#the-plugin-authors-contract).

`SCHEMA:` manifest additions (`src/shared/plugins/plugin-manifest.ts`, `src/shared/plugins/plugin-service-manifest.ts`)

```
panelContribution.location?: 'sidebar' | 'main'          // optional; consumers read absent as 'sidebar'
serviceContribution = {
  id: string /^[a-z0-9][a-z0-9-]{0,39}$/,
  command: string (1..256, no NUL),
  args: string[] (<=64, each <=4096) default [],
  port?: number (1024..65535) | 'auto',
  start: 'startup' | 'panelOpen' default 'startup',
  health?: { path: string /^\/(?!\/)\S*$/ },
  events?: { path: string /^\/(?!\/)\S*$/ },
  env: string[] (<=64) default []   // each /^[A-Z_][A-Z0-9_]*$/ or /^[A-Z_][A-Z0-9_]{2,}\*$/
}
contributes.services?: serviceContribution[] (<=4)   // optional; consumers read absent as []
```

`SCHEMA:` host methods (`src/shared/plugins/plugin-host-api.ts`)

```
commands.invoke    { id: string, args?: unknown }                 -> { result: unknown }
panels.publish     { topic: string(1..64), data: unknown }        -> { delivered: number }
panels.open        { panelId: string }                            -> { opened: boolean }
service.fetch      { serviceId: string, path: string,
                     init?: { method?: 'GET'|'POST'|'PUT'|'PATCH'|'DELETE',
                              headers?: Record<string,string>, body?: string } }
                                                                  -> { status: number, headers: Record<string,string>, body: string }
browser.openTab    { url: string, activate?: boolean }            -> { tabId: string }
browser.focusTab   { tabId: string }                              -> { focused: boolean }
shell.openExternal { url: string }                                -> { opened: true }
```

`SCHEMA:` push envelope (`src/shared/plugins/plugin-panel-push.ts`). Main sends it to the renderer on IPC `plugins:panelPush` and RPC `plugins.panelPushSubscribe`. The renderer sends it to the iframe as `{type: PANEL_PUSH_TYPE, pushes: PluginPanelPush[]}`, coalesced per frame.

```
PluginPanelPush =
  | { pluginKey, kind: 'service-event',  serviceId, event: string, data: string, id?: string }
  | { pluginKey, kind: 'service-status', serviceId, state: 'starting'|'running'|'restarting'|'failed'|'stopped', detail?: string }
  | { pluginKey, kind: 'publish',        topic: string, data: unknown }
```

`SCHEMA:` panel action error codes (`src/shared/plugins/plugin-panel-bridge.ts`)

```
PluginPanelActionErrorCode += 'rate_limited' (outcome carries retryAfterMs: number),
  'service_unavailable', 'service_timeout', 'payload_too_large', 'url_not_allowed'
```

`SCHEMA:` the in-panel client `window.quirky` (`src/shared/plugins/plugin-panel-shell.ts` prelude). It wraps the existing `quirky-panel-action` request and result messages.

```
quirky.call(action: string, params?: unknown): Promise<unknown>
quirky.service.fetch(serviceId, path, init?): Promise<{status, headers, body}>
quirky.commands.invoke(id, args?): Promise<unknown>
quirky.on(kind: 'service-event'|'service-status'|'publish', handler: (push) => void): () => void
```

`SCHEMA:` services projection, on the plugin list entry (`src/main/plugins/plugin-list-projection.ts`, mirrored in `src/preload/api/plugin-host-api.ts`), also the payload of `plugins:servicesChanged`

```
services: Array<{
  id, command, args, resolvedCommand: string | null,
  env: Array<{ name, source: 'shell' | 'secret' | 'unset', pattern: string }>,
  state: 'stopped'|'starting'|'running'|'restarting'|'failed',
  consecutiveFailures: number, nextRetryAt: number | null,
  lastError: string | null, stderrTail: string[]   // <=20 lines
}>
```

`SCHEMA:` consent snapshot (`src/main/plugins/plugin-enablement.ts`, settings key `pluginConsentSnapshots`)

```
ConsentSnapshot = { capabilities: string[], services: Array<{ id, command, args: string[], env: string[] }> }
```

`SCHEMA:` service env (`buildPluginServiceEnv`, `src/main/plugins/plugin-service-env.ts`)

```
input:  { loginShellEnv, secrets: Record<string,string>, patterns: string[], port?: number, token: string, dataDir: string }
output: WORKER_ENV_ALLOWLIST keys present in loginShellEnv (PATH from loginShellEnv)
        + matchServiceEnvNames(patterns, loginShellEnv) values
        + secrets whose name matches a pattern (override shell)
        + QUIRKY_SERVICE_TOKEN, QUIRKY_PLUGIN_DATA_DIR, PORT (auto ports only)
        never ELECTRON_RUN_AS_NODE
```

`CONFIG:` headers on every proxied request: `Host: 127.0.0.1:<port>` and `X-Quirky-Service-Token: <token>`. The token is 32 random bytes in base64url, new on every spawn.

## DO-NOT-CHANGE fences

Back-link: [Key decisions and rationale](logic.md#key-decisions-and-rationale).

- **Panel CSP** (`src/shared/plugins/plugin-panel-shell.ts:20-22`). `connect-src 'none'` is why the host proxy exists. Loosening it reopens localhost exposure.
- **Iframe sandbox** (`PluginPanel.tsx`, `sandbox="allow-scripts"`, no `allow-same-origin`). The opaque origin is what makes the `event.source` check the trust signal.
- **Worker fork and env** (`plugin-host-process.ts:88-103`, `buildPluginWorkerEnv`). Changing them widens every installed plugin's access. The single allowed edit is exporting `WORKER_ENV_ALLOWLIST`.
- **Fingerprint for a manifest without services.** It must stay byte-identical, or every existing approval is silently revoked.
- **`shell:openUrl` behavior** (`src/main/ipc/shell.ts:153-166`). It stays http/https only for Quirky's own callers. Extract the check without widening it.
- **Provider supervisor constants and close semantics** (`src/main/provider-process/provider-process-supervisor.ts:5-20`, `managed-provider-process.ts`). Agent providers depend on the exact stop ladder. Services use it as is.

## Always / Ask / Never

- **Always**
  - Spawn through `@quirky/process-host` or `spawnManagedProviderProcess`.
  - Use async spawns only (`check:main-sync-spawn-ratchet`).
  - Route every new host method through `executePluginHostCall`.
  - Add every new string with `translate(key, fallback)`.
  - Follow `docs/STYLEGUIDE.md` tokens.
- **Ask**
  - Before widening a task's `scope.files`.
  - Before touching a fenced region.
  - When a contract above can't be met as written. That is a feasibility escalation to the logic spec.
- **Never**
  - Pass `process.env` to a service.
  - Follow redirects in the proxy.
  - Log env values or the token.
  - Add Windows or Linux branches.
  - Run vitest locally. A hook routes tests to the sandbox, and this run leaves tests to PR CI.

## Cross-cutting

Back-link: [Industry Insights](logic.md#industry-insights).

- **Security.**
  - DNS rebinding is closed by the host-set `Host` header and the token check in the service. The sample plugin shows the check.
  - The `file:` policy lives in `plugin-external-url-policy.ts`.
  - Panel-supplied `Host`, `Cookie` and `X-Quirky-*` headers are never forwarded.
- **Observability.**
  - Service stdout and stderr go to the per-plugin log buffer (`plugin-log-buffer.ts`), tagged with the service id.
  - Each state change is logged once.
  - `shell.openExternal` and `browser.openTab` are audited with the origin only.
- **Migration.** None. Everything is additive, and `pluginApi` stays 1.
- **Rollback.** Disabling a plugin stops its services. On a host older than this release, a manifest that uses `services` is rejected as an invalid manifest (logic amendment 2026-12-02).

## Testing strategy

Back-link: [Behavior and scenarios](logic.md#behavior-and-scenarios).

Tests are written in each task and run on PR CI, because a hook blocks local vitest. Mid-run gates run build, scoped typecheck and lint. Extend existing files where they exist, and add a new file only for a new unit. Each test must protect a contract a later change could break (`docs/reference/test-antipatterns.md`).

| Unit          | File                                                                                                                                                     | Must cover                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Manifest      | `src/shared/plugins/plugin-manifest.test.ts`                                                                                                             | services bounds, env pattern rules, `location` default, `service` capability required                                               |
| Discovery     | `src/main/plugins/plugin-discovery.test.ts`                                                                                                              | a newer-engine manifest with an unknown contribution reports the engine mismatch, not an invalid manifest                           |
| Fingerprint   | `src/shared/plugins/plugin-consent-fingerprint.test.ts`                                                                                                  | no-services fingerprint unchanged; an added env pattern changes it; resolved path absent                                            |
| Lanes         | `src/shared/plugins/plugin-panel-call-admission.test.ts`                                                                                                 | own-plugin lane at 1 MiB and 120 per 10 s; host lane unchanged; `retryAfterMs`                                                      |
| Host methods  | `src/main/plugins/plugin-host-methods.test.ts`                                                                                                           | each new method gated by its capability; a cross-plugin `serviceId` returns `service_unavailable`                                   |
| Backoff       | new `src/main/plugins/plugin-service-backoff.test.ts`                                                                                                    | schedule, failed at 3, reset after 10 min                                                                                           |
| Env           | new `src/main/plugins/plugin-service-env.test.ts`                                                                                                        | the SC-8 example as a table                                                                                                         |
| Runner        | new `src/main/plugins/plugin-service-runner.integration.test.ts`, modeled on `src/main/provider-process/provider-process-supervisor.integration.test.ts` | ready through health; crash restart; group stopped; owner death stops the service; sweep kills an exact match and spares a mismatch |
| Proxy and SSE | new `src/main/plugins/plugin-service-proxy.test.ts` (local `http.createServer`)                                                                          | headers, no redirect, 1 MiB cap, deadline, SSE reconnect with `Last-Event-ID`                                                       |
| URL policy    | new `src/main/plugins/plugin-external-url-policy.test.ts`                                                                                                | the SC-10 table, and a symlink to a `.command` file refused                                                                         |
| Bridge host   | `src/renderer/src/components/right-sidebar/plugin-panel-bridge-host.test.ts`                                                                             | push only to the current frame, coalesced; open-link routed; lane budgets                                                           |
| Shell         | `src/shared/plugins/plugin-panel-shell.test.ts`                                                                                                          | `window.quirky` exists; a link click posts open-link and still cancels navigation                                                   |
| Tab           | new `src/renderer/src/lib/ensure-plugin-tab.test.ts`                                                                                                     | open or focus per workspace (SC-1)                                                                                                  |
| RPC           | `src/main/runtime/rpc/methods/plugins.test.ts`                                                                                                           | `plugins.panelPushSubscribe` delivers and cleans up on abort                                                                        |

Gate commands by changed path. They run one after another, never at the same time.

`COMMAND:`

```
pnpm run build:packages
pnpm typecheck:node          # src/main, src/preload, src/shared changed
pnpm typecheck:web           # src/renderer or src/shared changed
pnpm typecheck:cli           # src/shared changed
pnpm run check:code-quality:changed
pnpm run verify:rpc-params-catalog
pnpm run check:process-host-imports
```

The e2e specs `tests/e2e/plugin-demo.spec.ts` and `tests/e2e/plugin-panel-containment.spec.ts` run on CI.

## Non-goals

- A Daily Work Hub port. It lives in its own repo, and the sample plugin is this branch's consumer.
- Rendering a remote host's plugin panels on a client (ledger), and mobile (ledger).
- Binary `service.fetch` bodies and streamed responses.
- Per-workspace service instances, and a user-configurable restart policy.
