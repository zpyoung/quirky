# Tech spec: desktop Chat as an independently released view

Status: Draft for implementation, 2026-12-15. Logic spec: [logic.md](logic.md). Read its [Amendments](logic.md#amendments) first: Chat ignores the plugin master switch, production ships no release key, and this run builds the whole first-release boundary.

Paths are relative to the repository root. `NC/` means `src/renderer/src/components/native-chat/`. `CHAT/` means `src/renderer/src/components/chat/`. `CP/` means `src/renderer/src/components/chat-plugin/`, a new folder.

## Architecture

Back-links: [Conceptual model](logic.md#conceptual-model), [Key decisions and release criteria](logic.md#key-decisions-and-release-criteria).

Chat stays where it is. `CHAT/` becomes the source of the Chat plugin, and everything it imports from outside that folder becomes the host API. The plugin ships two ways from that one source:

- **Bundled release.** The app compiles `CHAT/` in exactly as it does today. `CHAT/chat-view-entry.tsx` exports the view module. It is always available, works offline and is the floor every recovery path falls back to.
- **Installed release.** `config/scripts/build-chat-release.mjs` builds the same entry as one ES module plus one stylesheet. Every import that resolves outside `CHAT/` is rewritten to read from `globalThis.__quirkyChatHost`. The script signs the result into a release envelope. The main process verifies it, stores it immutably, and serves it to the renderer over the `quirky-chat-release:` scheme. The renderer imports it only after its compatibility check passes and every mounted chat has settled.

| Layer                                        | Owns                                                                                                                                           | New location                                                                             |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Shared contracts                             | Release manifest and envelope, release state, status shape, IPC channels                                                                       | `src/shared/chat-plugin/`                                                                |
| Main process                                 | Trust keys, verification, immutable store, state machine, scheme, IPC, window recovery                                                         | `src/main/chat-plugin/`, `src/main/ipc/chat-release.ts`                                  |
| Preload                                      | `window.api.chatRelease`                                                                                                                       | `src/preload/api/chat-release-bridge.ts`                                                 |
| Renderer host                                | View contract, module registry, slot, status surfaces, loader, activation gate, controller, New Chat dialog                                    | `CP/`                                                                                    |
| Renderer state that must survive a view swap | Drafts (existing), reading position, pending workflow launches, unsent diff comments, opening forks, paste saves, the turn-environment context | `NC/`                                                                                    |
| Build                                        | Module boundary, app registry plugin, release build, signing                                                                                   | `config/build-plugins/`, `config/chat-release/`, `config/scripts/build-chat-release.mjs` |

Two mounts render chat today. Both go through `CP/ChatViewSlot.tsx`:

- Chat tabs: `NC/NativeChatView.tsx:8-22`, mounted per tab by `NC/StructuredAgentSessionPaneOverlayLayer.tsx:42-56`.
- Avatar: `src/renderer/src/components/avatar/AvatarPane.tsx:83-101`.

The web client (`src/renderer/src/web/`, `vite.web.config.ts`) has no `window.api.chatRelease`, so it always uses the bundled release. The phone is native and untouched.

## Code references

### Existing anchors to reuse

| Need                                                | Anchor                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ed25519 verify over a byte message                  | `src/main/plugins/plugin-signed-release.ts:13-47` (pattern only; Chat uses its own message, below)                                                                                                                                                                                                                    |
| Atomic JSON persistence                             | `AtomicSnapshotWriter`, `src/main/persistence/atomic-snapshot-writer.ts:8-21`; consumer example `src/main/runtime/mobile-notification-dismissal-store.ts:23-33`                                                                                                                                                       |
| User data root                                      | `getCanonicalUserDataPath()`, `src/main/persistence/loading-store/user-data-path.ts:63`                                                                                                                                                                                                                               |
| Privileged scheme registration (before ready)       | `registerDocPreviewSchemePrivileges([...])` call at `src/main/startup/main-process-preflight.ts:371-375`                                                                                                                                                                                                              |
| Protocol handler install (after ready)              | `src/main/startup/main-process-ready-foundation.ts:203` (media handler); IPC registration at `:209`                                                                                                                                                                                                                   |
| IPC handler pattern with trusted-sender check       | `src/main/ipc/app-theme-background.ts` (`requireTrustedRenderer`)                                                                                                                                                                                                                                                     |
| Preload bridge pattern                              | `src/preload/api/app-theme-background-bridge.ts`; wired at `src/preload/index.ts:39,133`; typed at `src/preload/api-types.ts:135`                                                                                                                                                                                     |
| Renderer crash hook                                 | `render-process-gone` in `src/main/window/main-window-focus-lifecycle.ts:250-268`, wired from `src/main/startup/main-window-controller.ts:67-73`                                                                                                                                                                      |
| Hang signal                                         | `unresponsive` / `responsive` in `src/main/window/renderer-liveness-at-death.ts:97-98` (breadcrumbs only today)                                                                                                                                                                                                       |
| Window reload                                       | `loadMainWindow`, `src/main/window/createMainWindow.ts:41-62`                                                                                                                                                                                                                                                         |
| Recovery env flag                                   | `QUIRKY_PLUGIN_RECOVERY`, `src/main/plugins/plugin-owner.ts:61-63`                                                                                                                                                                                                                                                    |
| Render error boundary                               | `src/renderer/src/components/error-boundaries/RecoverableRenderErrorBoundary.tsx` (`boundaryId`, `resetKey`, `fallback({error, reset})`)                                                                                                                                                                              |
| Per-session status outside the chat tree            | `useStructuredAgentSessionStatusSummary(sessionId, target)`, `NC/StructuredAgentSessionStatusBridge.tsx:41`; feed `getStructuredAgentSessionStatusFeed(target)`, `src/renderer/src/runtime/structured-agent-session-status-feed.ts:248`. `status` is `'working' \| 'attention' \| 'idle' \| null`                     |
| Unsent local sends                                  | `structuredAgentSessionSendOut(sessionId)`, `NC/structured-agent-session-pending-sends.ts:106`                                                                                                                                                                                                                        |
| Stop controls                                       | `nativeChatStructuredStopControls`, used at `CHAT/session/ChatSession.tsx:189`                                                                                                                                                                                                                                        |
| Opening settings                                    | `useAppStore` actions `openSettingsTarget` / `openSettingsPage` (used by `CHAT/session/ChatUsageLimitActions.tsx:20`)                                                                                                                                                                                                 |
| New Chat entry and refusals                         | `launchChatInNewTab` and `chatRefusalFor`, `src/renderer/src/lib/launch-chat-in-new-tab.ts:101-193`. Callers that toast refusals: `use-terminal-create-actions.ts:85`, `components/tab-bar/QuickLaunchButton.tsx:153`, `FloatingTerminalWindowControls.tsx:75`, `app-command-tab-handlers.ts:283`                     |
| Plugins settings                                    | `src/renderer/src/components/settings/PluginsSettingsSection.tsx` (list loads only when `pluginSystemEnabled`, `:142`; `featureEnabled` at `:337`), row pattern `PluginSettingsRow.tsx:186-436`                                                                                                                       |
| Scroll container                                    | `[data-native-chat-scroll]`, `CHAT/ChatView.tsx:270-305,371`                                                                                                                                                                                                                                                          |
| Composer focus request                              | `AvatarChatMount.focusRequest`, honored at `CHAT/session/ChatSession.tsx:317-322`                                                                                                                                                                                                                                     |
| Missing attachment blocks send (SC-3, already done) | `CHAT/composer/use-composer-submission.ts:108-110`; tray label `CHAT/composer/ComposerAttachmentTray.tsx:176`                                                                                                                                                                                                         |
| Lost-send hand back (SC-2)                          | `handBack`, `finish`, `NC/structured-agent-session-send-runtime.ts:43-119`; `settleStructuredAgentSessionSendsFromJournal`, `NC/structured-agent-session-message-sender.ts:236`; id reuse `NC/structured-agent-session-send-slot.ts:62-72`; proof capability `src/shared/agent-session-runtime-capabilities.ts:50-62` |
| Renderer build config                               | `electron.vite.config.ts:269-318`; web build `vite.web.config.ts`                                                                                                                                                                                                                                                     |
| Renderer entry                                      | `src/renderer/src/main.tsx`                                                                                                                                                                                                                                                                                           |
| App-wide background services                        | `src/renderer/src/app-shell/AppBackgroundServices.tsx:45`                                                                                                                                                                                                                                                             |

### Files to create

| Path                                                                                                                                                               | Purpose                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `src/shared/chat-plugin/chat-release-manifest.ts`                                                                                                                  | Manifest and envelope types, parsing, canonical bytes, release id                        |
| `src/shared/chat-plugin/chat-release-status.ts`                                                                                                                    | Release state, status view model, `ChatReleaseApi`, IPC channel names                    |
| `src/main/chat-plugin/chat-release-trust.ts`                                                                                                                       | Shipped public keys and the unpackaged-only test key                                     |
| `src/main/chat-plugin/chat-release-verify.ts`                                                                                                                      | Envelope verification                                                                    |
| `src/main/chat-plugin/chat-release-store.ts`                                                                                                                       | Immutable on-disk store                                                                  |
| `src/main/chat-plugin/chat-release-state.ts`                                                                                                                       | Pure state transitions and persistence                                                   |
| `src/main/chat-plugin/chat-release-service.ts`                                                                                                                     | The single owner of store and state: install, update check, trial, rollback, status push |
| `src/main/chat-plugin/chat-release-protocol.ts`                                                                                                                    | `quirky-chat-release:` scheme definition and handler                                     |
| `src/main/chat-plugin/chat-release-recovery.ts`                                                                                                                    | Startup and window-failure recovery                                                      |
| `src/main/ipc/chat-release.ts`                                                                                                                                     | IPC handlers                                                                             |
| `src/preload/api/chat-release-bridge.ts`                                                                                                                           | `window.api.chatRelease`                                                                 |
| `CP/chat-view-contract.ts`                                                                                                                                         | View contract and host registry types                                                    |
| `CP/open-chat-plugin-settings.ts`                                                                                                                                  | Opens Plugins at the Chat row                                                            |
| `CP/chat-host-module-registry.ts`                                                                                                                                  | Installs `globalThis.__quirkyChatHost` from the virtual module                           |
| `CP/chat-host-modules.d.ts`                                                                                                                                        | Ambient types for `virtual:quirky-chat-host-modules`                                     |
| `CP/chat-view-registry.ts`                                                                                                                                         | Which view module each surface renders                                                   |
| `CP/chat-mounted-slots.ts`                                                                                                                                         | Mounted slots, for the activation gate                                                   |
| `CP/ChatViewSlot.tsx`                                                                                                                                              | The host-owned slot                                                                      |
| `CP/ChatSlotStatusSurface.tsx`                                                                                                                                     | Disabled, error, loading and rollback states                                             |
| `CP/chat-release-loader.ts`                                                                                                                                        | Import, stylesheet injection, compatibility check                                        |
| `CP/chat-activation-gate.ts`                                                                                                                                       | Settled detection                                                                        |
| `CP/chat-release-controller.ts`                                                                                                                                    | Startup load, candidate → trial → confirm or fail, rollback                              |
| `CP/ChatReleaseControllerBridge.tsx`                                                                                                                               | Mounts the controller in the app shell                                                   |
| `CP/ChatUnavailableDialog.tsx` and `CP/chat-unavailable-dialog-store.ts`                                                                                           | New Chat choice when Chat can't start                                                    |
| `CHAT/chat-view-entry.tsx`                                                                                                                                         | The plugin entry, the same file for both releases                                        |
| `CHAT/chat-release-version.ts`                                                                                                                                     | The bundled release version                                                              |
| `NC/native-chat-reading-position-store.ts`                                                                                                                         | Reading position outside the view                                                        |
| `NC/chat-workflow-pending-launches.ts`, `NC/chat-turn-comment-store.ts`, `NC/chat-turn-env-context.ts`, `NC/chat-long-paste-saving.ts`, `NC/chat-opening-forks.ts` | State moved out of `CHAT/`                                                               |
| `NC/structured-agent-session-unconfirmed-sends.ts`                                                                                                                 | Durable record of sends whose outcome is unknown                                         |
| `src/renderer/src/components/settings/ChatPluginSettingsRow.tsx`, `ChatReleaseRecoveryDialog.tsx`                                                                  | Chat in Plugins                                                                          |
| `config/build-plugins/chat-module-boundary.ts`                                                                                                                     | Chat-source test and canonical module ids                                                |
| `config/build-plugins/chat-host-modules.ts`                                                                                                                        | App build: generates the host registry                                                   |
| `config/build-plugins/chat-release-externals.ts`                                                                                                                   | Release build: rewrites host imports                                                     |
| `config/chat-release/vite.chat-release.config.ts`, `config/chat-release/chat-release.css`                                                                          | Release build config and stylesheet entry                                                |
| `config/scripts/build-chat-release.mjs`                                                                                                                            | Builds, hashes, signs and writes the envelope                                            |
| `docs/readme/chat-release.md`                                                                                                                                      | Build, sign, provision a key, publish, recover                                           |

## Contracts and interfaces

### View contract

Back-link: [Ownership](logic.md#ownership).

CONTRACT (`CP/chat-view-contract.ts`):

```ts
export const CHAT_VIEW_CONTRACT_VERSION = 1
export type ChatViewSurface = 'tab' | 'avatar'
export type AvatarChatMount = {
  // moved verbatim from CHAT/session/ChatSession.tsx:88-98
  header: ReactNode
  aboveComposer?: ReactNode
  emptyState?: ReactNode
  takeMessagePrefix: () => string | null
  focusRequest: number
  feed?: AvatarFeed
}
export type ChatViewProps = {
  tabId: string
  groupId?: string
  sessionId: string
  target: RuntimeClientTarget
  agent: AgentType
  isVisible: boolean
  isFocusedGroup: boolean
  focusRequest?: number // each new value focuses the composer, tabs included
  avatar?: AvatarChatMount
}
export type ChatViewModule = { contract: 1; ChatView: ComponentType<ChatViewProps> }
export type ChatHostModuleRegistry = {
  contract: 1
  require(id: string): Readonly<Record<string, unknown>> // throws ChatHostModuleMissing
  load(id: string): Promise<Readonly<Record<string, unknown>>> // dynamic imports
  missing(requires: Readonly<Record<string, readonly string[]>>): string[] // "id#name" entries absent
}
```

- `CHAT/session/ChatSession.tsx` re-exports `AvatarChatMount` from the contract, so existing importers keep compiling.
- A view module reads everything else it needs, including drafts, the session controller, stores, i18n and toasts, by importing host modules. Those imports become registry reads in an installed release.
- `CHAT/chat-view-entry.tsx` exports `chatViewModule: ChatViewModule` wrapping `ChatSession`, and nothing else. `CHAT/chat-release-version.ts` exports `CHAT_BUNDLED_RELEASE_VERSION` as a semver string starting at `'1.0.0'`.
- Invariant: no host module imports `CHAT/chat-view-entry.tsx` except `CP/chat-view-registry.ts`.

### Module boundary

Back-link: [Industry Insights](logic.md#industry-insights) (duplicate runtimes).

- A chat source is any file under `src/renderer/src/components/chat/` whose name doesn't match `*.test.*` or `*.spec.*`. Every other module that a chat source imports is a host module.

REGEX (canonical id of a local host module, applied to the repo-relative resolved path): `^(src/.+?)(?:/index)?\.(?:tsx?|mts|jsx?)$`. The id is capture group 1. A bare package specifier is its own id, as written (`react`, `react/jsx-runtime`, `@codemirror/state`). Aliases (`@/`, `@renderer/`) resolve first. So `@/store` and `../../store` both become `src/renderer/src/store`.

`config/build-plugins/chat-module-boundary.ts` exports the one implementation both builds use:

CONTRACT:

```ts
export function isChatSource(absPath: string, repoRoot: string): boolean
export function canonicalHostModuleId(resolved: string, repoRoot: string): string
export type ChatHostImports = { static: Map<string, Set<string> | '*'>; dynamic: Set<string> }
export function scanChatHostImports(
  repoRoot: string,
  resolve: (spec: string, importer: string) => Promise<string | null>
): Promise<ChatHostImports>
```

- `scanChatHostImports` reads every chat source and records each import whose target isn't a chat source. For named imports it records the names, and `default` for default imports. For `import * as` and `export * from` it records `'*'`. Type-only imports are skipped. Dynamic `import()` targets go into `dynamic`.

### App build: host module registry

`config/build-plugins/chat-host-modules.ts` exports `chatHostModulesPlugin()`. It provides the virtual module `virtual:quirky-chat-host-modules`. The plugin is added to the renderer plugins in `electron.vite.config.ts:283-288`. The web build doesn't need it.

SCHEMA (virtual module exports, typed by `CP/chat-host-modules.d.ts`):

```ts
export const chatHostModules: Readonly<Record<string, Readonly<Record<string, unknown>>>>
export const chatHostLazyModules: Readonly<Record<string, () => Promise<Readonly<Record<string, unknown>>>>>
```

- Local host modules (ids starting `src/`) are exposed as full namespaces through `import * as`, so a later release can use other exports of a module the bundled chat already imports.
- npm packages expose only the names `scanChatHostImports` found, so tree-shaking keeps working. `react`, `react/jsx-runtime` and `react-dom` are always full namespaces.
- `dynamic` targets go into `chatHostLazyModules` as `() => import(...)`.
- `CP/chat-host-module-registry.ts` exports `installChatHostModuleRegistry(): ChatHostModuleRegistry`. It sets `globalThis.__quirkyChatHost` once. `CP/chat-release-loader.ts` imports the registry module dynamically and installs it before the first installed-release load. Nothing imports it statically, because the registry pulls every chat host module and would otherwise join the renderer boot graph (`config/scripts/renderer-boot-graph.mjs`). Production builds with no release key never load it.

### Release build

- `config/chat-release/vite.chat-release.config.ts` builds `CHAT/chat-view-entry.tsx` in library mode: ES format, one file `chat.mjs` with dynamic imports inlined, and `target: 'es2020'`. It reuses the renderer's `define` and aliases from `electron.vite.config.ts`, so the two can't drift. Extract them into a shared helper if needed.
- `chatReleaseExternalsPlugin()` (in `config/build-plugins/chat-release-externals.ts`) makes every host import external. It rewrites a static import into reads from `globalThis.__quirkyChatHost.require(id)`, using explicit named bindings from the same scan. Vite 8 bundles with Rolldown, so don't rely on `syntheticNamedExports`. A dynamic `import()` of a host module becomes `globalThis.__quirkyChatHost.load(id)`.
- The plugin also emits `requires` for the manifest. Each id maps to the sorted names it needs, or `['*']`.
- `config/chat-release/chat-release.css` produces `chat.css`. It holds the Tailwind utilities that chat sources use (sources limited to `CHAT/`) plus the five plain chat stylesheets (`chat-view.css`, `composer.css`, `chat-markdown.css`, `chat-find.css`, `panels/panels.css`). It emits no preflight, no base layer and no `:root` token overrides. Theme tokens come from the app's `src/renderer/src/assets/main.css`.
- Chat sources import those five stylesheets from JavaScript. In the release build, `chatReleaseExternalsPlugin()` turns every `.css` import from a chat source into an empty module, because `chat.css` already carries them. The build script fails unless the output is exactly `chat.mjs` and `chat.css`.
- `scanChatHostImports` gets its `resolve` callback from the bundler's plugin context (`this.resolve`) in both builds. Unit tests pass a small resolver that applies the `@/` alias and relative paths.
- Exposing whole namespaces of local host modules keeps those modules out of tree-shaking. They are app code the bundled chat already pulls in, so the cost should be small. The task that adds the plugin reports the renderer bundle size before and after in its notes.

COMMAND (owner and CI usage; the defaults are the bundled version and `CHAT/chat-view-entry.tsx`):

```sh
node config/scripts/build-chat-release.mjs --out <dir> [--version <semver>] [--entry <path>] \
  --signing-key <pkcs8-pem-path>
```

- The script writes `<dir>/quirky-chat-<version>.qcr` (the envelope) and prints the release id.
- `--entry` exists so tests can build fault and alternate views from fixtures. Product code holds no fault switches.

### Release manifest and envelope

Back-link: [Delivery](logic.md#delivery).

SCHEMA (`src/shared/chat-plugin/chat-release-manifest.ts`):

```ts
export const CHAT_RELEASE_ENVELOPE_FORMAT = 'quirky.chat-release.v1'
export type ChatReleaseManifest = {
  schema: 1
  id: 'quirky.chat'
  version: string // semver
  contract: number // must equal CHAT_VIEW_CONTRACT_VERSION to load
  entry: string // 'chat.mjs'
  styles: string[] // ['chat.css']
  files: Record<string, { sha256: string; bytes: number }> // hex sha256; covers entry and styles
  requires: Record<string, string[]> // host module id -> names, ['*'] for namespace
  builtAt: string // ISO timestamp
  sourceCommit?: string
}
export type ChatReleaseEnvelope = {
  format: typeof CHAT_RELEASE_ENVELOPE_FORMAT
  manifest: ChatReleaseManifest
  signature: string // base64 Ed25519 over canonical manifest bytes
  files: Record<string, string> // name -> base64 content
}
export function parseChatReleaseManifest(value: unknown): ChatReleaseManifest // throws ChatReleaseInvalid
export function parseChatReleaseEnvelope(value: unknown): ChatReleaseEnvelope // throws ChatReleaseInvalid
export function canonicalChatReleaseManifestBytes(manifest: ChatReleaseManifest): Uint8Array
export function chatReleaseIdFor(manifest: ChatReleaseManifest): string // hex sha256 of canonical bytes
```

- Canonical bytes are UTF-8 JSON with object keys sorted at every depth, arrays kept in order, and no whitespace. The signature covers exactly these bytes, and the file hashes inside them cover the content.
- File names match `^[a-z0-9][a-z0-9._-]{0,63}$`. Paths, `..` and absolute names are invalid.
- Envelopes are capped at 32 MiB.

### Verification and trust

Back-link: [Key decisions and release criteria](logic.md#key-decisions-and-release-criteria), [Amendments](logic.md#amendments).

CONTRACT (`src/main/chat-plugin/chat-release-trust.ts`, `chat-release-verify.ts`):

```ts
export const OFFICIAL_CHAT_RELEASE_PUBLIC_KEYS: readonly string[] = [] // SPKI PEM; empty until provisioned
export function chatReleaseTrustedKeys(
  env: NodeJS.ProcessEnv,
  isPackaged: boolean
): readonly KeyObject[]
export type ChatReleaseVerifyFailure =
  | 'malformed'
  | 'untrusted-signature'
  | 'hash-mismatch'
  | 'incompatible-contract'
  | 'too-large'
export function verifyChatReleaseEnvelope(
  envelope: unknown,
  keys: readonly KeyObject[]
):
  | { ok: true; manifest: ChatReleaseManifest; releaseId: string; files: Map<string, Buffer> }
  | { ok: false; reason: ChatReleaseVerifyFailure; detail: string }
```

CONFIG: `QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY` (SPKI PEM) is added to the trusted keys only when `app.isPackaged === false`.

- Verification runs every check before anything touches disk. An envelope with no trusted signer is `untrusted-signature`, including in production with an empty key list.
- `incompatible-contract` means `manifest.contract !== 1`. The renderer checks host modules separately, because the main process can't see the registry.

### Immutable store

CONTRACT (`chat-release-store.ts`):

```ts
export function chatReleaseRoot(userData: string): string // <userData>/chat-releases
export async function installVerifiedRelease(root, verified): Promise<ChatReleaseRef>
export async function readStoredRelease(
  root,
  releaseId
): Promise<{ manifest: ChatReleaseManifest } | null> // re-hashes files; null on any mismatch
export async function pruneReleases(root, keep: ReadonlySet<string>): Promise<void>
```

- Layout: `<root>/releases/<releaseId>/{manifest.json, signature, <files>}`, written into a temp directory and then renamed into place.
- An existing directory with the same id is reused only if it re-hashes cleanly.
- The store keeps the active, previous, candidate, trial and Avatar override releases, and prunes the rest.

### Release state

Back-link: [SC-7](logic.md#behavior-and-scenarios), [SC-8](logic.md#behavior-and-scenarios), [Continuity and recovery](logic.md#continuity-and-recovery).

SCHEMA (`src/shared/chat-plugin/chat-release-status.ts`; persisted at `<root>/state.json` through `AtomicSnapshotWriter`):

```ts
export type ChatReleaseRef = { releaseId: string; version: string }
export type ChatReleaseState = {
  schema: 1
  active: ChatReleaseRef | null // null = bundled release
  previous: ChatReleaseRef | null // last confirmed release before active; null = bundled
  candidate: ChatReleaseRef | null // verified, installed, waiting to activate
  trial: { release: ChatReleaseRef; fallback: ChatReleaseRef | null; startedAt: string } | null
  failed: string[] // release ids never auto-activated again; newest last, max 20
  lastFailure: { release: ChatReleaseRef; reason: ChatReleaseFailureReason; at: string } | null
  avatarOverride: ChatReleaseRef | null // unpackaged builds only (SC-4 proof)
}
export type ChatReleaseFailureReason =
  | 'render-error'
  | 'load-error'
  | 'incompatible-host'
  | 'renderer-gone'
  | 'unresponsive'
  | 'confirm-timeout'
  | 'interrupted'
  | 'missing-files'
```

CONTRACT (pure transitions in `chat-release-state.ts`; each returns a new state and never throws):

| Transition                  | Precondition                                                                             | Effect                                                                                                                                                 |
| --------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `offerCandidate(s, ref)`    | `ref.releaseId` not in `failed` and not equal to `active`, `previous` or `trial.release` | `candidate = ref`                                                                                                                                      |
| `beginTrial(s, ref)`        | `ref` is `candidate`, or the rollback target `previous`; no trial open                   | `trial = { release: ref, fallback: active, startedAt }`                                                                                                |
| `confirmTrial(s, id)`       | `trial.release.releaseId === id`                                                         | `previous = trial.fallback`; `active = trial.release`; clear `candidate` if it equals; `trial = null`                                                  |
| `failTrial(s, id, reason)`  | `trial.release.releaseId === id`                                                         | append to `failed`; `active = trial.fallback`; clear `candidate` and `previous` where they equal the failed release; `trial = null`; set `lastFailure` |
| `failActive(s, id, reason)` | `active.releaseId === id`                                                                | append to `failed`; `active = previous` if eligible (not failed) else `null`; `previous = null`; set `lastFailure`                                     |
| `rollBackToBundled(s)`      | none                                                                                     | `previous = active`; `active = null`; `trial = null`                                                                                                   |
| `recoverAtStartup(s)`       | none                                                                                     | an open `trial` becomes `failTrial(..., 'interrupted')`                                                                                                |

- A transition whose precondition fails returns the state unchanged. The service turns that into an error for the caller.
- **Effective release.** `trial.release` while a trial is open, otherwise `active`. `null` means bundled. This is the release every slot renders.
- **Rollback target.** `previous` if it is set and not in `failed`; otherwise `'bundled'` when `active` or an open trial is set; otherwise `null`.
- **Which failure applies.** `reportFailure(id, ...)` applies `failTrial` when `id` is the open trial's release, otherwise `failActive` when `id` is `active`, otherwise rejects the candidate when `id` is `candidate`, and otherwise returns status unchanged.
- Unreadable or invalid `state.json` loads as the empty state (bundled, nothing failed). The bad file is renamed to `state.json.corrupt-<timestamp>`.
- With `QUIRKY_PLUGIN_RECOVERY=1`, the service reports `effective: null` (bundled) without changing the state file.

### Service, IPC and preload

CONTRACT (`src/shared/chat-plugin/chat-release-status.ts`):

```ts
export const CHAT_RELEASE_CHANNELS = {
  getStatus: 'chatRelease:getStatus',
  checkForUpdate: 'chatRelease:checkForUpdate',
  installFromFile: 'chatRelease:installFromFile', // unpackaged builds only
  beginTrial: 'chatRelease:beginTrial',
  confirmTrial: 'chatRelease:confirmTrial',
  reportFailure: 'chatRelease:reportFailure',
  rollBack: 'chatRelease:rollBack',
  recoverWindow: 'chatRelease:recoverWindow',
  setAvatarOverride: 'chatRelease:setAvatarOverride', // unpackaged builds only
  changed: 'chatRelease:changed' // main -> renderer push
} as const
export type ChatReleaseStatus = {
  effective:
    | (ChatReleaseRef & { url: string; styles: string[]; requires: Record<string, string[]> })
    | null
  avatarOverride:
    | (ChatReleaseRef & { url: string; styles: string[]; requires: Record<string, string[]> })
    | null
  candidate:
    | (ChatReleaseRef & { url: string; styles: string[]; requires: Record<string, string[]> })
    | null
  trial: ChatReleaseRef | null
  previous: ChatReleaseRef | null
  rollbackTarget: ChatReleaseRef | 'bundled' | null
  lastFailure: ChatReleaseState['lastFailure']
  updateSource: 'configured' | 'none'
  checking: boolean
  updateError: string | null
  recoveryMode: boolean
}
export type ChatReleaseApi = {
  getStatus(): Promise<ChatReleaseStatus>
  checkForUpdate(): Promise<ChatReleaseStatus>
  installFromFile(path: string): Promise<ChatReleaseStatus>
  beginTrial(releaseId: string): Promise<ChatReleaseStatus>
  confirmTrial(releaseId: string): Promise<ChatReleaseStatus>
  reportFailure(
    releaseId: string,
    reason: ChatReleaseFailureReason,
    detail: string
  ): Promise<ChatReleaseStatus>
  rollBack(): Promise<ChatReleaseStatus>
  recoverWindow(): Promise<void> // fail or roll back, then reload the main window
  setAvatarOverride(releaseId: string | null): Promise<ChatReleaseStatus>
  onChanged(listener: (status: ChatReleaseStatus) => void): () => void
}
```

- `url` is `quirky-chat-release://release/<releaseId>/<entry>`. Stylesheet URLs use the same prefix.
- The scheme is privileged with `standard`, `secure`, `supportFetchAPI` and `corsEnabled`. It is added to the list at `src/main/startup/main-process-preflight.ts:371-375`.
- The handler serves only files listed in a stored, re-hashed manifest: `text/javascript` for `.mjs` and `text/css` for `.css`. Anything else gets 404.
- Every 200 response carries `Access-Control-Allow-Origin: *`. The packaged window's origin is `file://` (`src/main/window/createMainWindow.ts:45`), and a module `import()` from another scheme is a CORS fetch, so the import fails without the header. Only the end-to-end run, against the built renderer rather than the dev server, proves this path.
- `installChatReleaseProtocolHandler()` goes beside the existing protocol handlers in `src/main/startup/main-process-ready-foundation.ts`. The scheme joins the array passed to `registerDocPreviewSchemePrivileges`, which is the app's generic privileged-scheme table despite its name.
- The main process never knows the bundled version. Renderer code reads `CHAT_BUNDLED_RELEASE_VERSION` wherever `effective` is null.

CONFIG: `QUIRKY_CHAT_RELEASE_FEED_URL` (an `https:` or `file:` URL) points to a feed JSON `{ "latest": { "version": string, "url": string } }`. The feed's `url` points to a `.qcr` envelope. With no feed configured, `updateSource` is `'none'` and `checkForUpdate` returns status unchanged.

- Every handler requires a trusted renderer sender, following `src/main/ipc/app-theme-background.ts`.
- `installFromFile` and `setAvatarOverride` throw `not-available` when `app.isPackaged`.
- `window.api.chatRelease` is optional in `PreloadApi`, so the web build needs no shim.

### Window recovery

Back-link: [SC-8](logic.md#behavior-and-scenarios), and the logic spec's requirement that recovery must not depend on a responsive Chat module.

- At service start, `recoverAtStartup` runs before the first `getStatus`. Then `failActive(..., 'missing-files')` runs if the active release no longer re-hashes.
- On `beginTrial`, the service arms a 60-second deadline. If no `confirmTrial` arrives in time, it applies `failTrial(id, 'confirm-timeout')` and reloads the main window through `loadMainWindow`.
- During an open trial, `render-process-gone` applies `failTrial(id, 'renderer-gone')` before the existing renderer recovery reloads the window. It doesn't issue a second reload. An `unresponsive` event that lasts 10 seconds applies `failTrial(id, 'unresponsive')` and reloads.
- `recoverWindow` fails the effective release (or the open trial) with reason `'render-error'`, then reloads. The renderer calls it from the Plugins error state.
- After any automatic failure, the release can't become active again without a user action, because it is in `failed`.

### Renderer slot and view registry

Back-link: [How a turn travels](logic.md#how-a-turn-travels), [SC-4](logic.md#behavior-and-scenarios), [SC-5](logic.md#behavior-and-scenarios).

CONTRACT (`CP/chat-view-registry.ts`, a module-level store read with `useSyncExternalStore`):

```ts
export type ChatViewSelection =
  | { kind: 'loading' } // effective release not resolved yet
  | { kind: 'view'; module: ChatViewModule; release: ChatReleaseRef | 'bundled' }
export function useChatViewSelection(surface: ChatViewSurface): ChatViewSelection
export function setActiveChatView(module: ChatViewModule, release: ChatReleaseRef | 'bundled'): void
export function setAvatarChatViewOverride(
  entry: { module: ChatViewModule; release: ChatReleaseRef } | null
): void
export function resolveChatViewLoading(): void // leave 'loading' for the bundled view
export function noteChatViewRollback(
  failed: ChatReleaseRef,
  restored: ChatReleaseRef | 'bundled'
): void
export function useChatViewRollbackNotice(): {
  failed: ChatReleaseRef
  restored: ChatReleaseRef | 'bundled'
} | null
```

- The registry starts at `{ kind: 'loading' }` when `window.api.chatRelease` exists. Otherwise it starts at the bundled view.
- The `'avatar'` surface uses the override when one is set. The `'tab'` surface never does.

CONTRACT (`CP/ChatViewSlot.tsx`):

```ts
export function ChatViewSlot(
  props: ChatViewProps & { surface: ChatViewSurface; avatarControls?: AvatarDisabledControls }
): JSX.Element
```

The slot decides what renders, in this order:

1. With `settings.chatPluginEnabled === false`, it renders `ChatSlotStatusSurface` in state `disabled`.
2. While the selection is `loading`, it renders state `loading`.
3. Otherwise it renders `<RecoverableRenderErrorBoundary boundaryId="chat-plugin.view" ...>` around the selected `ChatView`.

Other rules:

- The boundary's `resetKey` is the release id.
- The slot root carries `data-chat-view-release={releaseId | 'bundled'}`, `data-chat-view-version={version}` and `data-chat-view-surface={surface}`.
- The slot registers itself in `CP/chat-mounted-slots.ts` while mounted: `{ slotId, surface, sessionId, target, hasFocus() }`.
- A render error inside a trial or installed release calls `reportFailure(releaseId, 'render-error', message)`. With no installed release, the slot shows state `error`.
- When the module changes and the slot held focus, the slot increments `focusRequest`.
- `CHAT/session/ChatSession.tsx` honors `focusRequest` for tabs the same way it does for Avatar today.

CONTRACT (`CP/ChatSlotStatusSurface.tsx`):

```ts
export type ChatSlotStatus = 'disabled' | 'loading' | 'error'
export function ChatSlotStatusSurface(props: {
  state: ChatSlotStatus
  surface: ChatViewSurface
  sessionId: string
  target: RuntimeClientTarget
  onRetry?: () => void
  avatarControls?: AvatarDisabledControls
}): JSX.Element
export type AvatarDisabledControls = { header: ReactNode }
export function ChatRollbackNotice(): JSX.Element | null
```

- **Disabled.** Shows status from `useStructuredAgentSessionStatusSummary`, Plugin settings, and Stop turn while the session is `working`. There is no composer. The Avatar surface keeps `avatarControls.header` above it.
- **Error.** Shows Retry (which resets the boundary) and Plugin settings.
- **Rollback.** `ChatRollbackNotice` shows above the transcript in every slot after a failed trial or a failed active release. It identifies both releases, has a View release action that opens Plugins, and clears when dismissed or after the next confirmed activation.
- Plugin settings opens the Plugins settings page with the Chat row in view, through `openChatPluginSettings()`.

CONTRACT (`CP/open-chat-plugin-settings.ts`):

```ts
export const CHAT_PLUGIN_SETTINGS_ROW_ID = 'settings-chat-plugin' // id on ChatPluginSettingsRow's root
export function openChatPluginSettings(): void // openSettingsPage(), then openSettingsTarget at the Plugins section
```

- The Plugins section renders through `renderPluginsSettingsSection` (`src/renderer/src/components/settings/settings-advanced-section-renderers.tsx:93-104`, section id `'plugins'`). The settings target shape is `SettingsNavigationTarget` (`src/renderer/src/lib/settings-navigation-types.ts:77`). `src/renderer/src/ssh/node-dist-mirror-recovery.ts:63-70` is an example caller.

### Release controller

Back-link: [SC-7](logic.md#behavior-and-scenarios), [SC-8](logic.md#behavior-and-scenarios).

CONTRACT (`CP/chat-release-loader.ts`):

```ts
export type ChatReleaseLoadResult =
  | { ok: true; module: ChatViewModule }
  | { ok: false; reason: 'incompatible-host' | 'load-error'; detail: string }
export function loadChatRelease(entry: {
  releaseId: string
  url: string
  styles: string[]
  requires: Record<string, string[]>
}): Promise<ChatReleaseLoadResult>
export function applyChatReleaseStyles(releaseId: string): void
export function unloadChatReleaseStyles(releaseId: string): void
export function abandonChatReleaseLoad(releaseId: string): void
```

- The loader calls `registry.missing(requires)` before `import()`. Any missing name means `incompatible-host`, and the release is never imported.
- It imports through `import(/* @vite-ignore */ url)` and requires `module.chatViewModule.contract === 1` with a function `ChatView`.
- Stylesheets are `<link data-chat-release={releaseId}>` elements appended to `document.head`. `loadChatRelease` adds them with `media="not all"`, so they download but don't affect the document. `applyChatReleaseStyles` removes that attribute, and the controller calls it right before the release's view is shown. Unloading removes the links.
- `abandonChatReleaseLoad` marks every load of that release started so far as abandoned. Such a load skips its import if it hasn't started, drops the links it added and returns `load-error`, and its module is never used. The controller calls it when its 5-second timeout fires.

CONTRACT (`CP/chat-activation-gate.ts`):

```ts
export function chatSlotsSettled(): { settled: true } | { settled: false; waitingOn: string[] } // session ids
export function subscribeChatSlotsSettled(listener: () => void): () => void
```

- A mounted slot's session is settled when `structuredAgentSessionSendOut(sessionId)` is false and either its observation is `'live'` and its status summary is `'idle'` or `null` (the host journal holds no persisted message yet, so no turn has ever run), or the slot's host feed is connected, has delivered its full status snapshot (`hasStatusSnapshot()`), and the session is absent from it. A chat that does not exist on the host yet, because a new tab is created there at its first send, has nothing running.
- `'working'`, `'attention'`, a disconnected or not-yet-snapshotted feed, and a known session whose observation is `'unverifiable'` all count as not settled. With no mounted slots, the gate is settled.

`CP/chat-release-controller.ts` runs the activation sequence once per app window. `CP/ChatReleaseControllerBridge.tsx` mounts it beside the other services in `src/renderer/src/app-shell/AppBackgroundServices.tsx`.

1. **Startup.** If `status.effective` is null, resolve to bundled. Otherwise load it. Success calls `setActiveChatView`. Failure calls `reportFailure(id, reason)`, then loads whatever the returned status makes effective. A 5-second timeout counts as `load-error`. With `status.trial` open, the trial survived a reload, so confirm it by the confirm rule below.
2. **Candidate.** Preload the candidate with `loadChatRelease`. An incompatible candidate is reported, and the status shows it in Plugins. Then wait for `chatSlotsSettled()`. Call `beginTrial`, then `setActiveChatView` with the candidate. Confirm by the confirm rule below. A render error calls `reportFailure` (main applies `failTrial`), restores the fallback view, calls `noteChatViewRollback`, and unloads the failed release's styles.

   **Confirm rule** (the startup trial and a candidate trial). The 10-second quiet window starts when a mounted slot (registered in `CP/chat-mounted-slots.ts`) first has the trial release as the active view, and a render error inside the window fails the trial. If no slot has mounted 50 seconds after the controller began the trial, confirm anyway: main fails an open trial at 60 seconds, and a later render failure is handled by `reportFailure`.

   **Stylesheets.** A preloaded candidate's stylesheets stay unapplied until the swap. After a swap succeeds (normal switch, rollback or fallback), the controller unloads the stylesheets of the release no longer shown, unless the Avatar override still uses it.

3. **Rollback.** A user rollback waits for the settle gate, then swaps to the target. A target that is an installed release goes through step 2's trial.
4. **Avatar override.** `status.avatarOverride` is loaded and passed to `setAvatarChatViewOverride`. Clearing it restores the shared view. An override that fails to load clears the Avatar override, unloads its styles and goes to `reportFailure`.

### State that must outlive the view

Back-link: [SC-1](logic.md#behavior-and-scenarios), [SC-7](logic.md#behavior-and-scenarios).

Move the state into `NC/` and leave the old file in place as a thin re-export, so importers inside `CHAT/` don't change. Host importers import the `NC/` module directly.

| Old file                                      | State moved                                                | New owner                              | Host importers to repoint                                                                                                                    |
| --------------------------------------------- | ---------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `CHAT/workflows/workflow-pending-launches.ts` | whole module                                               | `NC/chat-workflow-pending-launches.ts` | `components/tab-bar/QuickLaunchButton.tsx:21`                                                                                                |
| `CHAT/cards/turn-comment-store.ts`            | whole module                                               | `NC/chat-turn-comment-store.ts`        | none                                                                                                                                         |
| `CHAT/turn/chat-turn-env.ts`                  | `ChatTurnEnvContext`, `ChatTurnEnv` type, `useChatTurnEnv` | `NC/chat-turn-env-context.ts`          | `components/avatar/blocks/ClaimChip.tsx:10`, `components/avatar/blocks/use-avatar-verb.ts:4`, `components/avatar/avatar-test-fixtures.tsx:4` |
| `CHAT/composer/chat-long-paste.ts:19`         | the `saving` set and its accessors                         | `NC/chat-long-paste-saving.ts`         | none                                                                                                                                         |
| `CHAT/session/use-chat-fork.ts:68-75`         | `openingForks`, `forkListeners`, subscribe                 | `NC/chat-opening-forks.ts`             | none                                                                                                                                         |

CONTRACT (`NC/native-chat-reading-position-store.ts`):

```ts
export type ChatReadingPosition =
  | { atBottom: true }
  | { atBottom: false; anchorItemId: string; offsetPx: number }
export function readChatReadingPosition(sessionId: string): ChatReadingPosition | null
export function saveChatReadingPosition(sessionId: string, position: ChatReadingPosition): void
```

- Storage is `localStorage` key `quirky.chat.readingPosition.v1`: a JSON map, at most 200 sessions, least recently saved evicted first. Writes are debounced by 250 ms and flushed on `pagehide`.
- `CHAT/ChatView.tsx` saves on scroll and on unmount. The anchor is the first visible `[data-chat-reply-item]`, the attribute `CHAT/turn/Turn.tsx:110,175` already puts on user messages and reply blocks.
- On first render with history, it restores the saved anchor if it is loaded. Otherwise it keeps today's stick-to-bottom behavior.

### Lost acknowledgement (SC-2)

Back-link: [SC-2](logic.md#behavior-and-scenarios).

CONTRACT (`NC/structured-agent-session-unconfirmed-sends.ts`):

```ts
export type UnconfirmedSend = {
  sessionId: string
  clientMessageId: string
  text: string
  at: string
}
export function recordUnconfirmedSend(send: UnconfirmedSend): void // durable: localStorage 'quirky.chat.unconfirmedSends.v1'
export function unconfirmedSendFor(sessionId: string): UnconfirmedSend | null
export function settleUnconfirmedSend(sessionId: string, outcome: 'accepted' | 'absent'): void
export function subscribeUnconfirmedSends(listener: () => void): () => void
```

- **Handing back.** When `handBack` (`NC/structured-agent-session-send-runtime.ts:85`) returns a message with outcome `'unconfirmed'` (chosen near line 113), record its `clientMessageId` and text before `finish` drops the pending entry.
- **Accepted.** When a journal read from a connected host contains a user message with that `clientMessageId`, settle as `'accepted'`. If the composer draft still equals the handed-back text, clear it, and show the accepted notice once.
- **Absent.** When a complete read of the latest page from a connected host doesn't contain it, settle as `'absent'`.
- **Sending again while unconfirmed.** Only a resend of the identical message is a retry: the same body fingerprint, meaning text, images and skills.
  - If the host advertises `agent-session.send-answers-proof.v1`, an identical resend reuses the recorded `clientMessageId` with `retryUnknown: true` and goes at once.
  - Otherwise an identical resend waits, with the checking notice, until the record settles or 30 seconds pass. On timeout it goes with a fresh id, and today's couldn't-confirm notice stays.
  - A different message is not a retry. It sends at once with a fresh id, as today, and the record keeps waiting to settle. A send whose fate is unknown never freezes the chat.
  - Handing back keeps today's couldn't-confirm notice. The checking notice shows only while a resend waits.
- Records older than 7 days are dropped on read.

### New Chat when Chat can't start

Back-link: [SC-5](logic.md#behavior-and-scenarios), [Screens](logic.md#screens).

- `launchChatInNewTab` returns `{ kind: 'refused', reason: 'chat-disabled' }` when `settings.chatPluginEnabled === false`. That check runs before any other refusal and before any host call. `'chat-disabled'` joins the `StructuredNativeChatBlocker`-style refusal union in `src/renderer/src/lib/launch-chat-in-new-tab.ts`; don't add it to the shared launch-route type.
- The four callers listed under Code references call `reportChatLaunchRefusal(result, request)` from `CP/chat-unavailable-dialog-store.ts`.
  - It opens `ChatUnavailableDialog` for `'chat-disabled'` and for the host-incompatibility refusal (`'runtime-capability'`).
  - It keeps today's toast for every other reason.
- The dialog's actions:
  - Enable Chat sets `chatPluginEnabled: true`, then reruns the original request.
  - Plugin settings opens the Chat row.
  - Start in terminal calls the existing terminal launch for the same agent and worktree.
- The dialog never starts anything on its own. It renders states `default`, `loading` (while support is checked) and `error` (incompatible host), with the mock's copy.

### Chat in Plugins

Back-link: [Screens](logic.md#screens).

`ChatPluginSettingsRow` renders at the top of `PluginsSettingsSection`, whatever `pluginSystemEnabled` says. It sits outside the plugin list, which still loads only when the switch is on.

It shows:

- **Identity.** Name, Official badge, a Bundled badge when the effective release is bundled, and the effective version.
- **Scope.** The enable line.
- **Enable switch.** Bound to `chatPluginEnabled`.
- **Update action.** "Check for updates" when `updateSource === 'configured'`, or "Update to X" when a candidate exists. A candidate waiting on the settle gate shows the waiting copy.
- **Roll back to X.** Shown when `rollbackTarget` isn't null.
- **States.** `loading` shows the verifying copy, and the working release stays active. `error` shows when `lastFailure` is set and the window still runs the failed release, or the slot reported one. Its recovery button opens `ChatReleaseRecoveryDialog`, which calls `recoverWindow()`.

## Data models and copy

All new user-visible strings live in `src/renderer/src/i18n/locales/en.json` under `components.chatPlugin`. They are mirrored into `src/renderer/src/i18n/en-runtime-required.json` by running `node config/scripts/generate-runtime-required-english-catalog.mjs --fix`. Call sites use `translate(key, '<same English>')` with a literal fallback. One task adds every key below up front, so no other task edits the catalogs.

SCHEMA (keys under `components.chatPlugin`; `{{x}}` is i18next interpolation):

| Key                         | English                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------- |
| `slot.disabledTitle`        | Chat is disabled.                                                                           |
| `slot.disabledWorking`      | Agent working on {{host}}.                                                                  |
| `slot.disabledIdle`         | Your session and draft are still here.                                                      |
| `slot.pluginSettings`       | Plugin settings                                                                             |
| `slot.stopTurn`             | Stop turn                                                                                   |
| `slot.loading`              | Opening Chat…                                                                               |
| `slot.errorTitle`           | Chat couldn’t load.                                                                         |
| `slot.errorNoPrevious`      | No compatible previous version is available.                                                |
| `slot.retry`                | Retry                                                                                       |
| `slot.rollback`             | Chat {{failed}} couldn’t open. Restored {{restored}}.                                       |
| `slot.viewRelease`          | View release                                                                                |
| `slot.thisMac`              | this Mac                                                                                    |
| `avatar.disabledWorking`    | Avatar is working. Enable Chat to send a message.                                           |
| `avatar.disabledIdle`       | Enable Chat to send Avatar a message.                                                       |
| `plugins.name`              | Quirky Chat                                                                                 |
| `plugins.official`          | Official                                                                                    |
| `plugins.bundled`           | Bundled                                                                                     |
| `plugins.scope`             | Enabled for desktop tabs and Avatar.                                                        |
| `plugins.disabledScope`     | Disabled. Conversations keep running on their hosts.                                        |
| `plugins.toggle`            | Enable Chat                                                                                 |
| `plugins.checkForUpdates`   | Check for updates                                                                           |
| `plugins.updateTo`          | Update to {{version}}                                                                       |
| `plugins.upToDate`          | Chat is up to date.                                                                         |
| `plugins.verifying`         | Verifying the Chat update…                                                                  |
| `plugins.remainsActive`     | Chat {{version}} remains active.                                                            |
| `plugins.waitingToActivate` | Chat {{version}} installs when running turns and open questions settle.                     |
| `plugins.incompatible`      | Chat {{version}} needs a newer Quirky.                                                      |
| `plugins.rollBackTo`        | Roll back to {{version}}                                                                    |
| `plugins.failedTitle`       | Chat {{version}} didn’t start cleanly.                                                      |
| `plugins.failedBody`        | Reload this window with {{version}} to remove the failed version. Your agents keep running. |
| `plugins.reloadWith`        | Reload with Chat {{version}}                                                                |
| `plugins.updateFailed`      | Couldn’t update Chat: {{reason}}                                                            |
| `plugins.bundledVersion`    | Built-in {{version}}                                                                        |
| `launch.defaultBody`        | Start a new conversation on {{host}}.                                                       |
| `launch.disabledBody`       | Chat is disabled. Enable it, or start a separate terminal session.                          |
| `launch.enableChat`         | Enable Chat                                                                                 |
| `launch.startChat`          | Start Chat                                                                                  |
| `launch.startInTerminal`    | Start in terminal                                                                           |
| `launch.checking`           | Checking Chat support on {{host}}…                                                          |
| `launch.incompatible`       | This host can’t open Chat. Update {{host}} or start a separate terminal session.            |
| `send.checking`             | Checking whether your last message reached the agent…                                       |
| `send.accepted`             | Your last message reached the agent.                                                        |
| `send.absent`               | The agent didn’t receive your last message. Send it again when you’re ready.                |

CONFIG (settings): `chatPluginEnabled?: boolean` in `src/shared/global-settings-types.ts`, default `true` in `buildDefaultSettings` (`src/shared/default-global-settings.ts`). Read it as `settings?.chatPluginEnabled !== false`. Plugin recovery mode doesn't change it.

## DO-NOT-CHANGE fences

| Region                                                                                                                                               | Why                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/shared/agent-session-wire.ts`, `src/shared/rpc-contract/structured-agent-session-params.ts`, `src/shared/agent-session-runtime-capabilities.ts` | The phone imports them directly, and older hosts and phones must keep working. SC-2 uses the existing `retryUnknown` and capability as they are. |
| `src/main/runtime/runtime-rpc/runtime-rpc-mobile-agent-session-methods.ts` (`MOBILE_AGENT_SESSION_RPC_METHODS`)                                      | The phone's allowlist. Renaming or removing anything breaks paired phones.                                                                       |
| `mobile/**`                                                                                                                                          | Mobile stays native. Nothing in this work touches it.                                                                                            |
| `src/main/native-chat/**` and `src/main/runtime/rpc/methods/**`                                                                                      | Host behavior, the journal and owner decisions stay as they are. No host release is needed for this boundary.                                    |
| `src/main/plugins/**` (the plugin catalog, consent, tracking and bootstrap)                                                                          | Chat is not a catalog plugin (see the plugin-switch amendment). Its release channel must not widen what catalog plugins can do.                  |
| `src/shared/structured-native-chat-launch-route.ts` and `src/renderer/src/lib/agent-launch-routing.ts`                                               | Shared launch routing also serves the CLI and phone. `'chat-disabled'` is a renderer-only refusal.                                               |
| `CHAT/**` beyond the files this spec names                                                                                                           | The bundled release must keep today's behavior. Moving or restyling chat code here would silently change the parity baseline.                    |
| `src/renderer/src/components/plugin-tab/**`, `src/shared/plugins/plugin-panel-*`                                                                     | The sandboxed panel model for catalog plugins doesn't change.                                                                                    |

## Always / Ask / Never

**Always**

- Keep the bundled release equal to today's chat. Production behavior with no key must match today's, apart from the new Plugins row, the disabled state and the New Chat dialog.
- Route every release-state write through `chat-release-service.ts`. One writer means one truth.
- Re-hash a stored release before serving or activating it.
- Treat unknown host status as not settled.
- Give every user-visible string a key from the table above.

**Ask (Tier 2, with the recommended default)**

- A host module a chat source needs can't be exposed through the registry. Default: keep the import, record it in `requires`, and file an issue.
- The release build can't reproduce a bundled behavior, such as a stylesheet or a define. Default: stop the task and report.

**Never**

- Import an installed release before `registry.missing(requires)` is empty.
- Activate while any mounted slot is unsettled. Recovery reloads are the only exception.
- Let an unpackaged-only path (`installFromFile`, `setAvatarOverride`, the test key) work when `app.isPackaged`.
- Fall back to a terminal without the user choosing Start in terminal.
- Put test fault switches in product code. Faults live in test fixture entries.
- Reload the window from the renderer to recover. Only the main process reloads.

## Cross-cutting

- **Security.** Releases are trusted application code. Their trust comes from the signature and the hash check, never from the plugin id or origin. The scheme serves only verified, listed files. A failed release can't re-activate automatically.
- **Observability.**
  - Log each transition at info with release id and version: candidate, trial begin, confirm, fail with reason, rollback and recovery reload.
  - Add a crash breadcrumb when a trial fails.
  - The slot's error boundary reports through `RecoverableRenderErrorBoundary`'s existing crash path, with `boundaryId: 'chat-plugin.view'`.
- **Data migration.** None. The new setting defaults to enabled, and existing drafts stay where they are.
- **Rollback.**
  - The user can roll back to the previous release or the bundled one at any time.
  - The main process recovers from crashes, hangs and interrupted trials without the renderer.
  - `QUIRKY_PLUGIN_RECOVERY=1` forces the bundled release for one launch.
- **Remote and folder workspaces.** The slot receives `target` from the existing owner resolution, so local, paired, folder and worktree chats behave the same. Releases are desktop-owned and never come from a paired host.

## Testing strategy

Tests run in CI only: vitest through `pnpm test` and Playwright through the `e2e.yml` workflow. Locally, each task runs the file-scoped checks on the files it changed:

COMMAND:

```sh
node config/scripts/check-explicit-files.mjs typecheck -- <changed .ts/.tsx files>
node config/scripts/check-explicit-files.mjs lint -- <changed .ts/.tsx files>
./node_modules/.bin/oxfmt --check <changed files>
```

`check-explicit-files.mjs` checks only the named files, not their importers. A task that changes an exported signature lists every importer in its scope and checks those too.

| Test file                                                             | Must cover                                                                                                                                                                    |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/chat-plugin/chat-release-manifest.test.ts`                | Canonical bytes are key-order independent; the release id is stable; bad names, missing fields and oversize are rejected                                                      |
| `src/main/chat-plugin/chat-release-verify.test.ts`                    | A good signature passes; a tampered file, a tampered manifest, an untrusted key and the wrong contract each fail with the right reason; the test key is ignored when packaged |
| `src/main/chat-plugin/chat-release-state.test.ts`                     | Every transition in the table, including that a failed release is never offered again and that startup recovery fails an open trial                                           |
| `src/main/chat-plugin/chat-release-store.test.ts`                     | Atomic install, re-hash on read, prune keeps referenced releases                                                                                                              |
| `src/main/chat-plugin/chat-release-service.test.ts`                   | Confirm deadline, recovery-mode override, unpackaged-only methods, feed check with a `file:` feed                                                                             |
| `src/main/chat-plugin/chat-release-protocol.test.ts`                  | Serves listed files with the right MIME type; 404 for unlisted, traversal and unknown releases                                                                                |
| `config/build-plugins/chat-module-boundary.test.ts`                   | Canonical ids for alias, relative, index and bare imports; test files are not chat sources; scan records names, `*` and dynamic imports                                       |
| `CP/ChatViewSlot.test.tsx`                                            | Disabled, loading and error states; the Avatar override applies only to the Avatar surface; data attributes; focus request after a swap                                       |
| `CP/chat-activation-gate.test.ts`                                     | Idle, never-run (null status) and no pending send is settled; working, attention, unverifiable and pending sends are not                                                      |
| `CP/chat-release-controller.test.ts`                                  | Startup load, incompatible candidate never imported, render error during a trial reports failure and restores the fallback                                                    |
| `NC/native-chat-reading-position-store.test.ts`                       | Round trip, eviction, malformed storage                                                                                                                                       |
| `NC/structured-agent-session-unconfirmed-sends.test.ts`               | Record and settle; resend reuses the id only with the proof capability                                                                                                        |
| `src/renderer/src/components/settings/ChatPluginSettingsRow.test.tsx` | Shows with the plugin switch off; update, waiting, rollback and failed states                                                                                                 |
| `src/renderer/src/lib/launch-chat-in-new-tab.test.ts` (extend)        | `'chat-disabled'` refuses before any host call                                                                                                                                |

**End-to-end proof** (`tests/e2e/chat-release.spec.ts`, using the stub agent in `tests/e2e/helpers/structured-claude-stub.ts`). In `beforeAll`, it builds signed releases from fixture entries with an ephemeral Ed25519 key, then launches the app with `QUIRKY_CHAT_RELEASE_TEST_PUBLIC_KEY`. It must show:

1. A chat tab renders `data-chat-view-release="bundled"`. After `installFromFile` of version `9.9.0-e2e`, an idle chat switches to it. A draft typed before the switch is still in the composer afterwards, and the transcript is unchanged.
2. Rolling back from Plugins returns the tab to bundled, and the draft survives.
3. A release whose view throws on render is rolled back automatically. The rollback notice names both versions, and after an app restart the failed release stays inactive.
4. An app closed during an open trial (kill after `beginTrial`, relaunch) comes back on the previous release, with the trial release marked failed.
5. An Avatar override from a fixture alternate view renders in an Avatar-surface slot while the tab keeps the official view. If the Avatar pane can't run in e2e, the slot-level unit test covers this, and an issue records the gap.
6. With Chat disabled, the tab shows the disabled state with Stop turn while a stub turn runs, and New Chat opens the dialog instead of a terminal.

Record the run in `config/ui-scoreboard.json` as AGENTS.md describes.

## Non-goals

- Replacing the bundled release in production. That needs the parity criterion plus a provisioned key.
- Choosing a publishing location, or automating release signing in CI. The build script and `docs/readme/chat-release.md` cover manual signing.
- A second production Avatar view, a view picker or a public chat-client API.
- Changing host, journal, permission or workflow behavior, or the phone client.
- Moving chat code to a new folder, or untangling the stateless host imports of chat components (the terminal dock composer, agent picker rows, `ImageChip`, peer colors, workflow catalog). Those keep using the bundled copy. An issue records the coupling.
- Blocking resume-in-chat and draft launches when Chat is disabled. They open a tab that shows the disabled state. An issue records whether they should use the New Chat dialog instead.
