# Native chat unified skills: tech spec (QRK-53)

**Status:** Reviewed (one revision after the tech-spec review). Logic spec: [logic.md](logic.md) (approved, amended 2026-12-01). Mock: [mock/mock.html](mock/mock.html), inventory [mock/screens.md](mock/screens.md).

Paths are relative to the repo root. Line numbers are as of `cc753374af` and drift; symbol names are the anchors.

## Probes run while authoring

Run on this Mac. Implementers rely on them.

- **Claude Code 2.1.334** follows a skill folder symlinked from outside a plugin. A plugin passed with `--plugin-dir` lists each skill as `<plugin.json name>:<skill folder name>` in the `system/init` frame's `skills`.
- **Claude `--add-dir <dir>`** (Agent SDK `additionalDirectories`) loads `<dir>/.claude/skills/<folder>` under the bare folder name, also through a symlinked folder.
- **pi 1.5.2 `--skill <dir>`** loads every skill under the dir, follows symlinked folders, and names each skill by its frontmatter `name`. RPC `get_commands` lists it as `skill:<frontmatter name>` with `source: "skill"`. Colons are accepted.
- **Codex 0.158.0 `skills/extraRoots/set`** with a root holding a symlinked skill folder: `skills/list` reports `name` = frontmatter name and `path` = the resolved realpath of the SKILL.md (on macOS `/private/tmp/...`, not the link path).
- **Codex protocol** (`codex app-server generate-json-schema`): a skill appears only as a `SkillUserInput` in turn input; there is no notification or item for a skill the model chose on its own.
- **Codex plugin enablement** is `$CODEX_HOME/config.toml` tables `[plugins."<plugin>@<marketplace>"]` with `enabled = true`. `smol-toml` is already used by `src/main/codex/config-toml-trust.ts`.

## Architecture

Back-link: [Conceptual model](logic.md#conceptual-model).

Six units. Unit 1 holds every shape the others build against, so units 2–6 can be built in parallel once it lands.

1. **Contracts** (`src/shared/native-chat-shared-skills.ts`, `src/shared/agent-session-skill-use-item.ts`, settings field, capability ids).
2. **Inventory and engine view** (`src/main/native-chat/shared-skills/`): per-host, per-workspace inventory; one engine's view; per-engine naming.
3. **Launch bundle and delivery**: per-chat symlink bundle, launch snapshot, the per-session registry, and each engine resolver's handover.
4. **Catalog, send, skill-use, SKILL.md read (host)** (`src/main/native-chat/agent-session-wire/`, `src/main/native-chat/shared-skills/`, RPC methods).
5. **Desktop UI** (`src/renderer/src/components/chat/`, `components/skills/`, `components/native-chat/`).
6. **Phone UI** (`mobile/src/session/`).

At engine start, unit 3 asks unit 2 for the view, builds the bundle, hands it to the engine and stores `{view, bundle, snapshot}` in the session registry. Unit 4 reads the registry synchronously for every catalog read and send. Units 5/6 consume the merged catalog and journal items.

## Code references

### Existing anchors (modify)

| Concern                                                         | Path                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Symbol                                                                                                                                                                                                         |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Launch basis and sources                                        | `src/main/runtime/structured-agent-launch-composition.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                          | `StructuredAgentLaunchSources` (:24), `StructuredAgentLaunchBasis` (:42), `once` (:105), `composedPart` (:140), `structuredAgentLaunchSources` (:224)                                                          |
| Launch deps from settings                                       | `src/main/runtime/workspaces/workspace-process-listing.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                         | `nativeChatVisuals: { isEnabled }` (:271)                                                                                                                                                                      |
| Quirky bundled skills                                           | `src/main/native-chat/native-chat-visuals-skill-location.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                       | `resolveNativeChatVisualsSkillLocation`, `NATIVE_CHAT_VISUALS_SKILL_NAME`, `NATIVE_CHAT_BRAINSTORM_SKILL_NAME`; plugin name `quirky-native-chat` in `resources/native-chat-visuals/.claude-plugin/plugin.json` |
| Visuals delivery                                                | `src/main/native-chat/native-chat-visuals-delivery.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                             | `NativeChatVisualsLaunch`, `withNativeChatVisualsEnv`, `NATIVE_CHAT_SCRATCH_DIR_ENV`                                                                                                                           |
| Visuals sweep                                                   | `src/main/native-chat/native-chat-visuals-sweep.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                | sweep call site to mirror                                                                                                                                                                                      |
| Claude launch                                                   | `src/main/claude/claude-structured-launch-resolution.ts`, `claude-structured-launch-flags.ts`, `claude-cli-flag-support.ts`                                                                                                                                                                                                                                                                                                                                                                        | `additionalDirectories` (:213-218), `plugins` (:269), `resolveClaudeLaunchFlags`, `CLAUDE_PLUGIN_DIR_FLAG`                                                                                                     |
| Codex launch and roots                                          | `src/main/codex/codex-structured-visuals.ts`, `codex-structured-launch-resolution.ts`, `codex-structured-session-start.ts`, `codex-structured-session-state.ts`                                                                                                                                                                                                                                                                                                                                    | `quirkySkillRoots` (:36), `setSkillRoots` (:39-58), `prepareCodexThreadForVisuals` (:117, early return :127), launch `visuals?` (:57)                                                                          |
| Codex send                                                      | `src/main/codex/codex-structured-turn-start.ts`, `codex-structured-skill-report.ts`                                                                                                                                                                                                                                                                                                                                                                                                                | `turnInputFor` (:74, skill push :93-96), `CodexSkillReport.hasSkillPath` (:36, exact string match)                                                                                                             |
| pi launch                                                       | `src/main/pi/rpc-launch.ts`, `rpc-launch-resolution.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                            | `PI_RPC_SESSION_ENV_TO_DELETE` (:30), `PiRpcLaunchOptions.extraArgs` (:15), `piRpcLaunchPart` (:138), `PiRpcResolvedLaunch` (:26), `PI_CODING_AGENT_DIR` use (:128), `piRpcVersionSupported` (:190)            |
| ACP launch                                                      | `src/main/acp/acp-visuals-skill.ts`, `acp-structured-launch-visuals.ts`, `acp-structured-launch-resolution.ts` (:235-287), `acp-launch-specs.ts`                                                                                                                                                                                                                                                                                                                                                   | `withOpenCodeSkillsPath` (:38), loaders, `args({fullAccess, pluginDir})` (:118), `visualsSkill` (:162)                                                                                                         |
| ACP commands                                                    | `src/main/acp/acp-structured-options.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `adoptCommands` (:110, every row `kind:'command'`)                                                                                                                                                             |
| Claude commands                                                 | `src/main/claude/claude-slash-command-catalog.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `kindUnspecified` rows before classification (:122-127, :181)                                                                                                                                                  |
| pi commands                                                     | `src/main/pi/rpc-options.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `readPiRpcCommands` (:138-147)                                                                                                                                                                                 |
| Discovery                                                       | `src/main/skills/discovery.ts` (:266, plugin roots :283-287), `skill-discovery-sources.ts` (:93, cwd default :104, codex roots :118-141), `claude-plugin-skill-sources.ts` (:28-42, :152, :208), `fork-skill-plugin-attribution/skill-plugin-name-resolution.ts`                                                                                                                                                                                                                                   | `discoverSkills`, `buildSkillDiscoverySources`, `discoverClaudePluginSkillSources`, `pluginNameForSkill`, `CODEX_PLUGIN_CACHE_ROOT_ID`                                                                         |
| Install providers                                               | `src/shared/skill-install-providers.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `SKILL_INSTALL_PROVIDERS` (Antigravity root `~/.gemini/config/skills` :116-119)                                                                                                                                |
| Settings (remote-writable precedent `nativeChatPermissionMode`) | `src/shared/global-settings-types.ts`, `src/shared/default-global-settings.ts`, `src/main/persistence/loading-store/normalize-loaded-global-settings.ts`, `src/main/runtime/runtime-store-contract.ts`, `src/main/runtime/runtime-client-settings-shape.ts` (:53), `src/main/runtime/runtime-client-settings.ts` (:106), `src/shared/rpc-contract/client-settings-params.ts` (:88, :129)                                                                                                           | `GlobalSettings`, `RuntimeClientSettingsUpdate`, `SettingsUpdate`                                                                                                                                              |
| Commands wire                                                   | `src/shared/agent-session-wire.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `AgentSessionSlashCommand` (:454), `AgentSessionCommandsResult` (:470), frames (:179, :194, :214)                                                                                                              |
| Catalog merge point                                             | `src/main/native-chat/agent-session-wire/structured-agent-session-client-delivery.ts`                                                                                                                                                                                                                                                                                                                                                                                                              | `readCommands` (sync, :93-101), `readCommandsSettled` (:105-118)                                                                                                                                               |
| Frame builder                                                   | `src/main/native-chat/agent-session-wire/agent-session-subscriber-frame-fields.ts`                                                                                                                                                                                                                                                                                                                                                                                                                 | `buildSubscriberFrame` (:55-95), identity check (:127-131)                                                                                                                                                     |
| Republish                                                       | `src/main/native-chat/agent-session-wire/structured-agent-session-subscribers.ts`                                                                                                                                                                                                                                                                                                                                                                                                                  | `republishCommands` (:272)                                                                                                                                                                                     |
| RPC projection precedent                                        | `src/main/runtime/rpc/methods/structured-agent-session.ts` (:240, :279), `structured-agent-session-switch-item-capability.ts`                                                                                                                                                                                                                                                                                                                                                                      | `projectSwitchItemEvent`                                                                                                                                                                                       |
| Commands RPC                                                    | `src/main/runtime/rpc/methods/structured-agent-session-options-read.ts` (:38), `structured-agent-session-host.ts` (:480)                                                                                                                                                                                                                                                                                                                                                                           | `agentSession.commands`                                                                                                                                                                                        |
| Handover                                                        | `src/main/native-chat/agent-session-wire/structured-agent-session-handover.ts`                                                                                                                                                                                                                                                                                                                                                                                                                     | `beginSubmissionHandover` → `dispatch` (:68 journaled body, :125-146)                                                                                                                                          |
| Handoff                                                         | `src/main/native-chat/harness-switch/harness-switch-handoff-delivery.ts`                                                                                                                                                                                                                                                                                                                                                                                                                           | `leadsWithNativeCommand` (:174), `isConversationalHandoffSend` (:187), `withHandoffText` (:203), `attachHarnessHandoff` (:238, direct commands read :250)                                                      |
| Send body                                                       | `src/shared/structured-agent-session-send-mutation.ts`, `src/shared/rpc-contract/structured-agent-session-message-params.ts` (:25-45), `src/shared/agent-session-journal-types.ts` (:113, :127), `src/shared/agent-session-create-capabilities.ts` (:24)                                                                                                                                                                                                                                           | `structuredAgentSessionSendBody` (:103), `pickedSkillsInText` (:124), `textNamesSkill` (:138), `SendSkillRef`, `MAX_SKILL_REFS`, `AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY`                                |
| Journal union and projection                                    | `src/shared/agent-session-journal-types.ts` (:375), `agent-session-journal-schemas.ts`, `structured-agent-session-projection.ts` (:86)                                                                                                                                                                                                                                                                                                                                                             | `AgentJournalItemBody`, `KnownItemBody`, `v1ChatItemText`                                                                                                                                                      |
| Item precedent                                                  | `src/shared/agent-session-switch-item.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                          | arm, identity, downgrade text                                                                                                                                                                                  |
| Capabilities                                                    | `src/shared/agent-session-runtime-capabilities.ts` (:118, :161); client declarations `src/main/ipc/desktop-renderer-runtime-capabilities.ts`, `src/renderer/src/web/web-runtime-client-capabilities.ts`, `src/shared/remote-runtime-client-capabilities.ts`, `mobile/src/transport/mobile-runtime-client-capabilities.ts`; host-advertised read `src/renderer/src/runtime/structured-agent-session-host-capability.ts` (:29), `mobile/src/session/mobile-structured-agent-session-host-support.ts` |                                                                                                                                                                                                                |
| Bounded file read precedent                                     | `src/main/native-chat/native-chat-visual-file-read.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                             |                                                                                                                                                                                                                |
| Mobile RPC allowlist                                            | `src/main/runtime/runtime-rpc/runtime-rpc-mobile-agent-session-methods.ts` (:22)                                                                                                                                                                                                                                                                                                                                                                                                                   |                                                                                                                                                                                                                |
| Desktop menu and pills                                          | `src/renderer/src/components/chat/composer/SuggestionList.tsx` (:70), `Composer.tsx` (:342), `composer-commands.ts` (:12), `editor/types.ts` (:8), `editor/pills.ts` (:20, :92)                                                                                                                                                                                                                                                                                                                    |                                                                                                                                                                                                                |
| Desktop send                                                    | `src/renderer/src/components/chat/session/ChatSessionComposer.tsx` (:281), `src/renderer/src/components/native-chat/use-structured-agent-session-sends.ts` (:62-66, :104-125)                                                                                                                                                                                                                                                                                                                      |                                                                                                                                                                                                                |
| Desktop transcript                                              | `src/renderer/src/components/chat/chat-turns.ts` (:38, :364), `chat/turn/Turn.tsx` (:176, :210, :264), `chat/turn/SwitchRow.tsx`                                                                                                                                                                                                                                                                                                                                                                   |                                                                                                                                                                                                                |
| Skills page                                                     | `src/renderer/src/components/skills/SkillRow.tsx` (:177, :221), `SkillsList.tsx`, `SkillsPage.tsx` (:95)                                                                                                                                                                                                                                                                                                                                                                                           |                                                                                                                                                                                                                |
| Phone                                                           | `mobile/src/session/mobile-native-chat-composer-menu.ts` (:35-110), `MobileNativeChatComposerMenu.tsx`, `use-mobile-structured-session-commands.ts`, `mobile-structured-agent-session-send.ts` (:45), `use-mobile-structured-send-with-outcome.ts` (:147-165), `MobileNativeChatNoticeRow.tsx`                                                                                                                                                                                                     |                                                                                                                                                                                                                |
| Picker rules                                                    | `src/shared/native-chat-agent-profiles.ts` (`skillPrefix` :44), `native-chat-picker-items.ts` (:82), `native-chat-reported-skill.ts`                                                                                                                                                                                                                                                                                                                                                               |                                                                                                                                                                                                                |

### New files

| Path                                                                                 | Unit | Holds                                                    |
| ------------------------------------------------------------------------------------ | ---- | -------------------------------------------------------- |
| `src/shared/native-chat-shared-skills.ts`                                            | 1    | shared types and constants                               |
| `src/shared/agent-session-skill-use-item.ts`                                         | 1    | `skill-use` item type, zod arm, identity, downgrade text |
| `src/main/native-chat/shared-skills/engine-native-roots.ts`                          | 2    | native roots per engine                                  |
| `src/main/native-chat/shared-skills/codex-enabled-plugins.ts`                        | 2    | `readEnabledCodexPlugins`                                |
| `src/main/native-chat/shared-skills/shared-skill-inventory.ts`                       | 2    | `buildSharedSkillInventory`                              |
| `src/main/native-chat/shared-skills/shared-skill-engine-view.ts`                     | 2    | `sharedSkillEngineView`, engine naming                   |
| `src/main/native-chat/shared-skills/shared-skill-bundle.ts`                          | 3    | bundle, snapshot, sweep                                  |
| `src/main/native-chat/shared-skills/shared-skill-session-registry.ts`                | 3    | per-session `{view, bundle, snapshot, deliveryRefused}`  |
| `src/main/native-chat/shared-skills/shared-skill-catalog.ts`                         | 4    | `mergeSharedSkillCatalog`, `projectSharedSkillCatalog`   |
| `src/main/native-chat/shared-skills/shared-skill-send.ts`                            | 4    | `translateSharedSkillSend`                               |
| `src/main/native-chat/shared-skills/shared-skill-use-detection.ts`                   | 4    | `detectSkillUse`                                         |
| `src/main/runtime/rpc/methods/structured-agent-session-skill-use-item-capability.ts` | 4    | downgrade projection                                     |
| `src/renderer/src/components/chat/turn/SkillUseRow.tsx`                              | 5    | Used skill row                                           |
| `src/renderer/src/components/chat/turn/SkillFileDialog.tsx`                          | 5    | SKILL.md viewer                                          |
| `mobile/src/session/MobileNativeChatSkillUseRow.tsx`                                 | 6    | phone row and sheet                                      |

## Contracts and interfaces

### Inventory (unit 2)

Back-link: [Conceptual model](logic.md#conceptual-model), [Decisions Locked: Which skills are shared, Duplicates](logic.md#decisions-locked).

CONTRACT:

```ts
// src/main/native-chat/shared-skills/shared-skill-inventory.ts
buildSharedSkillInventory(input: {
  homeDir: string
  workspacePath: string | null
  homes: SharedSkillEngineHomes        // see below
  unsharedSkillPaths: readonly string[]
  quirkySkillsRoot: string | null      // resolveNativeChatVisualsSkillLocation()?.skillsRoot when visuals are on, else null
}): Promise<SharedSkillInventory>       // never rejects
```

- **Homes:** `SharedSkillEngineHomes = { claude: string; codex: string; pi: string; grok: string }`. For the chat's own engine, the record's account home (`basis.record.accountHome`; Claude via `resolveClaudeStructuredLaunchHome`); for the others, the host process env (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `PI_CODING_AGENT_DIR`, `GROK_HOME`) or the default (`~/.claude`, `~/.codex`, `~/.pi/agent`, `~/.grok`).
- **Sources:**
  - With a workspace: `discoverSkills({ homeDir, cwd: workspacePath, includeCwd: true, providerRootOverrides: { claude: <homes.claude>/skills, codex: homes.codex } })`.
  - Without one: the same with `includeCwd: false` and no `cwd`, so Quirky's process cwd is never scanned; Claude plugin skills are then not in the inventory (discovery loads plugin roots only with a cwd), which is a known limit for workspace-less chats.
  - Every SKILL.md under `quirkySkillsRoot`, source `quirky`.
- **Discovery changes this needs** (internal functions, not the `skills.discover` RPC):
  - `buildSkillDiscoverySources` honors a new `providerRootOverrides.codex` (a Codex home) for the `home-codex` (`<home>/skills`) and `codex-plugin-cache` (`<home>/plugins/cache`) roots. Absent means today's `~/.codex`.
  - `discoverClaudePluginSkillSources` and its metadata paths (`claude-plugin-skill-sources.ts:28-42`) take an optional Claude home (default `<homeDir>/.claude`); `discoverSkills` passes the `claude` override's parent when set.
- **Filters:** Claude plugin skills only from enabled plugins (existing). Codex plugin-cache skills only when `<plugin>@<marketplace>` (path segments 0 and 1 under the cache root) is in `readEnabledCodexPlugins(homes.codex)`; a missing or unparsable `config.toml` enables none. `sourceKind: 'bundled'` (`.system`) is excluded.
- **Duplicates:** discovery merges by realpath. Then entries with equal sha256 of the whole SKILL.md (read once, ≤256 KiB like `readSkillSummary`) merge; `copies` lists every SKILL.md realpath, canonical first.
- **Precedence** (canonical copy, and clash winner when the engine has no native copy): Quirky; workspace roots; `~/.agents/skills`; `<homes.claude>/skills`; `<homes.codex>/skills`; other home roots by root id; plugins by plugin name.
- **Source tag:** `quirky` → `Quirky`; workspace roots → `Project`; home roots → `Personal`; plugin roots → `plugin` with the plugin name as label.
- **Display name:** `<plugin>:<frontmatter name>` for plugin skills, else the skill folder basename.
- **Unshared:** each `unsharedSkillPaths` entry is realpath-resolved at build; an entry is `shared: false` when any copy matches.
- **Errors:** a root that fails is skipped and logged once; never rejects.

### Engine view and naming (unit 2)

Back-link: [Conceptual model](logic.md#conceptual-model), [Key decisions 2 and 3](logic.md#key-decisions-and-why).

CONTRACT:

```ts
// src/main/native-chat/shared-skills/shared-skill-engine-view.ts
sharedSkillEngineView(inventory: SharedSkillInventory, engine: NativeChatSkillEngine,
  channel: SharedSkillChannel, homes: SharedSkillEngineHomes, workspacePath: string | null): SharedSkillEngineView  // pure
```

- **native:** some copy's realpath is under a root `engineNativeRoots(engine, homeDir, homes, workspacePath)` returns, or (Claude, Codex) the skill comes from that engine's enabled plugins. Native ignores the share switch.
- **Clash:** entries with the same display name and different content. Per name, the engine's native entry wins, else the first by precedence. Losers are absent. The winner carries `clash.paths` (canonical path of every clashing entry).
- **delivered:** not native, `shared`, `channel !== 'none'`. **pickToUse:** not native, `shared`, `channel === 'none'`. Not native and not shared: absent.
- **Quirky entries:** state `delivered` when `quirkySkillsRoot` was non-null and the channel is not `none`, else `pickToUse`. They are delivered by the existing Quirky path (see launch wiring), never by the bundle.
- **engineName** (what the engine lists and accepts), set on every entry:

| Engine                                                 | native                                                      | delivered standalone                                       | delivered plugin skill                                               | Quirky                        |
| ------------------------------------------------------ | ----------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------- |
| claude                                                 | folder basename, or `<plugin>:<folder>` for its own plugins | `<link name>` (bundle `claude/.claude/skills/<link name>`) | `<plugin>:<folder>` (generated plugin named after the source plugin) | `quirky-native-chat:<folder>` |
| codex                                                  | frontmatter name                                            | frontmatter name                                           | frontmatter name                                                     | frontmatter name              |
| pi                                                     | `skill:<frontmatter name>`                                  | same                                                       | same                                                                 | same                          |
| opencode, opencode2, grok, omp, antigravity, acp-other | frontmatter name                                            | frontmatter name                                           | frontmatter name                                                     | frontmatter name              |

- **enginePath:** Codex only, the realpath of the copy Codex loads (the native copy, else the canonical copy, which is what Codex reports through a bundle link).
- ACP names are a best guess; the catalog and send treat an ACP entry as natively invocable only when the engine's own command list contains `engineName` (see send).

`engineNativeRoots` (unit 2):

| Engine              | Native roots                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| claude              | `<homes.claude>/skills`, `<ws>/.claude/skills`, enabled Claude plugins                                                                     |
| codex               | `~/.agents/skills`, `<ws>/.agents/skills`, `<homes.codex>/skills`, enabled Codex plugins                                                   |
| pi                  | `<homes.pi>/skills`, `~/.agents/skills`, `<ws>/.pi/skills`, `<ws>/.agents/skills`                                                          |
| opencode, opencode2 | `~/.config/opencode/skills`, `~/.claude/skills`, `~/.agents/skills`, `<ws>/.opencode/skills`, `<ws>/.claude/skills`, `<ws>/.agents/skills` |
| grok                | `<homes.grok>/skills`                                                                                                                      |
| omp                 | `~/.omp/agent/skills`                                                                                                                      |
| antigravity         | `~/.gemini/config/skills`                                                                                                                  |
| acp-other           | none                                                                                                                                       |

### Bundle, snapshot and session registry (unit 3)

Back-link: [Key decision 1](logic.md#key-decisions-and-why), [Conceptual model: Launch snapshot](logic.md#conceptual-model).

CONTRACT:

```ts
// src/main/native-chat/shared-skills/shared-skill-bundle.ts
materializeSharedSkillBundle(input: { stateDirectory: string; sessionId: string; view: SharedSkillEngineView }):
  Promise<SharedSkillBundle | null>     // null when no delivered non-Quirky entry; never rejects (logs, returns null)
readSharedSkillLaunchSnapshot(stateDirectory: string, sessionId: string): Promise<SharedSkillLaunchSnapshot | null>
sweepSharedSkillBundles(stateDirectory: string, liveSessionIds: ReadonlySet<string>): Promise<void>

// src/main/native-chat/shared-skills/shared-skill-session-registry.ts
class SharedSkillSessionRegistry {
  set(sessionId: string, launch: SharedSkillLaunch): void     // replaces; emits change
  get(sessionId: string): SharedSkillLaunch | undefined       // sync
  markDeliveryRefused(sessionId: string): void                // Codex refused extraRoots
  onChange(listener: (sessionId: string) => void): () => void
  delete(sessionId: string): void
}
```

- **Location:** `<stateDirectory>/native-chat-skill-bundles/<sessionId>/`, mode 0o700, built in a sibling temp dir then renamed over the old one. Never inside the chat's scratch folder.
- **Layout** (symlinks to each delivered skill's canonical directory, never to a SKILL.md):
  - `roots/<link name>/`: flat root for Codex `extraRoots`, OpenCode skill paths, pi `--skill`.
  - `claude/.claude/skills/<link name>/`: standalone delivered skills for Claude `additionalDirectories`.
  - `claude-plugins/<plugin>/.claude-plugin/plugin.json` + `skills/<folder>/`: one generated plugin per source plugin of a delivered plugin skill.
  - `plugin/.claude-plugin/plugin.json` (name `quirky-shared`) + `skills/<link name>/`: Grok and OMP `--plugin-dir`.
  - `snapshot.json`: the launch snapshot (every view entry's key, contentHash and state, including native and Quirky entries).
- **Link name:** display name with `:` replaced by `--`; collisions get `-2`, `-3`.
- **Claude plugin-name collision:** a delivered plugin skill whose plugin name equals an enabled Claude plugin's name is not put in `claude-plugins/` and is `pickToUse` in Claude's view (computed before materializing).
- **Registry:** one instance owned by the host runtime, passed to launch sources (unit 3) and to client delivery, send and detection (unit 4). `SharedSkillLaunch = { view; bundle: SharedSkillBundle | null; snapshot: SharedSkillLaunchSnapshot; deliveryRefused: boolean }`. Deleted when the session is deleted.
- **Sweep:** next to the visuals sweep; removes bundles whose session no longer exists.

### Launch wiring (unit 3)

Back-link: [How data flows: Engine start, Handover](logic.md#how-data-flows), [SC-5, SC-9, SC-13](logic.md#behavior-and-scenarios).

CONTRACT:

```ts
// structured-agent-launch-composition.ts
// StructuredAgentLaunchSources gains:
prepareSharedSkills?: (input: { record: AgentSessionRecord; launchDirectory: string | null;
  channel: SharedSkillChannel; quirkySkillsRoot: string | null }) => Promise<SharedSkillLaunch | null>
// StructuredAgentLaunchBasis gains (memoized per channel with a Map, not once()):
sharedSkills(channel: SharedSkillChannel): Promise<SharedSkillLaunch | null>
```

- `structuredAgentLaunchSources` builds `prepareSharedSkills` when `deps.nativeChatSharedSkills` is set. That new dep, added in `workspace-process-listing.ts` beside `nativeChatVisuals`, is `{ unsharedSkillPaths: () => readonly string[]; registry: SharedSkillSessionRegistry }` reading `getSettings().nativeChatUnsharedSkills ?? []` at call time.
- `prepareSharedSkills` computes homes, builds the inventory, the view, the bundle and the snapshot, stores the launch in the registry, and returns it. Any failure returns `null` and leaves the engine to start without shared skills.
- `quirkySkillsRoot` is `(await basis.visuals())?.skill.skillsRoot ?? null`.

Per engine (each resolver picks its channel, then calls `basis.sharedSkills(channel)`):

| Engine                 | Channel                                                                                                                                                                                   | Handover                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Unsupported             |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| Claude                 | `claude` when `CLAUDE_PLUGIN_DIR_FLAG` is supported                                                                                                                                       | `additionalDirectories += bundle.claudeAddDir`; `plugins = [Quirky plugin dir (existing), ...bundle.claudePluginDirs]`                                                                                                                                                                                                                                                                                                                                                                        | `none`                  |
| Codex                  | `codex-roots`                                                                                                                                                                             | `quirkySkillRoots` returns `[visuals skillsRoot if any, bundle.skillRoot if any]`; `prepareCodexThreadForVisuals` sends `skills/extraRoots/set` whenever that list is non-empty (not only with visuals). On refusal (the existing catch in `setSkillRoots`) call `registry.markDeliveryRefused(sessionId)`. The scratch writable-roots part still runs only with visuals.                                                                                                                     | refusal handled at send |
| pi                     | `pi-skill` when the pi version supports `--skill` (the implementer checks pi's changelog for the first version and records it as a constant beside `piRpcVersionSupported`; 1.5.2 has it) | set `extraArgs` on the `launch` object `piRpcLaunchPart` returns (`PiRpcResolvedLaunch` already includes `PiRpcLaunchOptions.extraArgs`): `['--skill', bundle.skillRoot]` when a bundle exists, plus `['--skill', quirkySkillsRoot]` when visuals are on. Visuals on: set `QUIRKY_CHAT_SCRATCH_DIR` via `withNativeChatVisualsEnv` and leave it out of `inheritedEnvToDelete`; visuals off: keep stripping it (same conditional as Codex at `codex-structured-launch-resolution.ts:119-122`). | `none`                  |
| OpenCode, opencode2    | `opencode-paths` when the existing 2.0.14 gate passes and the inline config parses                                                                                                        | `withOpenCodeSkillsPath` takes a list: `[Quirky skillsRoot?, bundle.skillRoot?]`                                                                                                                                                                                                                                                                                                                                                                                                              | `none`                  |
| Grok (≥ 1.0.44), OMP   | `plugin-dir`                                                                                                                                                                              | `args({ fullAccess, pluginDirs })` takes a list and emits one `--plugin-dir` per dir (Quirky plugin dir, `bundle.pluginDir`). If the implementer finds a repeated flag is not honored, it links Quirky's skills into `bundle.pluginDir/skills` and passes only that dir.                                                                                                                                                                                                                      | `none`                  |
| Antigravity, acp-other | `none`                                                                                                                                                                                    | nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |                         |

- ACP version probes that today run only when visuals exist also run when the view has delivered entries.
- Codex at rest needs no change: the catalog merge lists view entries the at-rest report lacks.

### Catalog (unit 4)

Back-link: [How data flows: Catalog](logic.md#how-data-flows), [SC-6, SC-7, SC-8, SC-11, SC-12, SC-16](logic.md#behavior-and-scenarios).

CONTRACT:

```ts
// src/main/native-chat/shared-skills/shared-skill-catalog.ts
mergeSharedSkillCatalog(engineCommands: readonly AgentSessionSlashCommand[] | null,
  launch: SharedSkillLaunch | undefined): readonly AgentSessionSlashCommand[] | null   // pure, memoized
projectSharedSkillCatalog(commands: readonly AgentSessionSlashCommand[] | null,
  clientSupportsCatalog: boolean): readonly AgentSessionSlashCommand[] | null          // pure, memoized
```

- **Merge** (capability-independent):
  - `launch` undefined: return `engineCommands` unchanged (same identity).
  - Each engine row, whatever its `kind` (ACP emits skills as `command`; Claude and pi may emit `kindUnspecified`), is replaced by the unified row of the view entry it matches: Codex by `path` equal to `enginePath` or any copy realpath; every other engine by `name === engineName`. Unmatched engine rows pass through unchanged.
  - Every view entry with no matching engine row gets a unified row (pick-to-use entries, delivered skills an at-rest list lacks).
  - **Unified row:** `kind: 'skill'`, `name` = display name, `description`, `source`, `path` (Codex: `enginePath`; otherwise the canonical `skillFilePath`), `clash` when set, `pickToUse: true` for `pickToUse` entries.
  - **Pending:** compare the registry launch's snapshot to a freshly computed view (see refresh). An entry in the fresh view and not in the snapshot gets `pending: 'added'`; a snapshot entry missing from the fresh view (or with a different contentHash) is listed with `pending: 'removed'`.
  - Order: engine command rows first (engine order), then skills by display name.
  - **Memoization:** return the same array instance while `engineCommands`, the launch and the fresh view are identical, so `buildSubscriberFrame`'s identity check doesn't resend commands on every batch.
- **Projection** (per subscriber or caller): with `clientSupportsCatalog === false`, drop `pending: 'added'` rows and strip `pending` from removed rows. Applied in `structured-agent-session.ts` where `projectSwitchItemEvent` is applied to subscribe frames (`commands` field) and in the `agentSession.commands` handler, using the caller's declared client capabilities.
- **Call sites:** `StructuredAgentSessionClientDelivery.readCommands` and `readCommandsSettled` return `mergeSharedSkillCatalog(<current result>, registry.get(sessionId))`. `attachHarnessHandoff`'s direct read at `harness-switch-handoff-delivery.ts:250` goes through `readCommands` instead.
- **Refresh:** `readCommands` stays sync. The delivery keeps a per-session fresh view, recomputed asynchronously (inventory cached per (workspace, homes) for 5 minutes) when the at-rest catalog refreshes, when `nativeChatUnsharedSkills` changes, and when the registry changes; on completion it calls `republishCommands()`. For a chat that has never started (no registry entry), the delivery builds the same view (channel from the engine's static capability: `none` for Antigravity and acp-other, otherwise the engine's channel) and stores it under the session in a delivery-local cache, so at-rest menus show shared skills too.

### Send translation (unit 4)

Back-link: [How data flows: Send](logic.md#how-data-flows), [SC-1, SC-2, SC-8, SC-9, SC-15](logic.md#behavior-and-scenarios).

CONTRACT:

```ts
// src/main/native-chat/shared-skills/shared-skill-send.ts
translateSharedSkillSend(input: {
  engine: NativeChatSkillEngine
  body: AgentJournalMessageBody                    // journaled; never mutated
  launch: SharedSkillLaunch | undefined            // registry.get(sessionId)
  engineCommands: readonly AgentSessionSlashCommand[] | null   // the engine's own unmerged list
  mustPrependContext: boolean                      // handoff or stopped history will be prepended
}): { body: AgentJournalMessageBody; used: SharedSkillUse[] }   // pure
```

- **Client input:** the unified pill text `/<display name> …` plus `skills: [{ name: <display name>, path: <row.path> }]`. `pickedSkillsInText` / `textNamesSkill` accept a leading `/<name>` token as well as `$<name>`.
- For each ref, the matching view entry is found by `path` (any copy, or `enginePath`). A ref matching no entry is left as is.
- **Slash form** (Claude, pi; ACP only when `engineCommands` has a row named `engineName`): rewrite the leading token to `/<engineName>` (pi `engineName` already starts with `skill:`).
- **Codex form** (Codex, `deliveryRefused === false`): rewrite the leading token to `$<engineName>` and set the ref's `path` to `enginePath`, so `turnInputFor` adds the `{type:'skill'}` item (`hasSkillPath` is exact-match and Codex reports realpaths).
- **Pointer form** (any `pickToUse` entry; Codex with `deliveryRefused`; ACP without a matching command; and the slash form whenever `mustPrependContext` is true, because a prepended block would stop the engine expanding the slash): remove the leading token and append a text block only the agent receives, naming the skill and its absolute SKILL.md path and telling the agent to read and follow it.
- **Call order in `beginSubmissionHandover`'s dispatch:** compute `mustPrependContext` (stopped history is being carried, or a harness handoff is pending for this engine); `translated = translateSharedSkillSend(...)`; then `withStoppedHistory(translated.body, …)` when carried; then `attachHarnessHandoff(ctx, key, body, delivered)` as today. A slash-form send still makes `isConversationalHandoffSend` skip the handoff, as native commands do today, and the handoff then rides the next conversational send. The journal keeps `body`.
- `used` holds one entry per ref that matched a view entry.

### Skill-use item and detection (units 1, 4)

Back-link: [How data flows: Skill use](logic.md#how-data-flows), [SC-10](logic.md#behavior-and-scenarios), [Amendments](logic.md#status--amendments).

CONTRACT:

```ts
// src/main/native-chat/shared-skills/shared-skill-use-detection.ts
detectSkillUse(input: {
  engine: NativeChatSkillEngine
  item: AgentJournalItemBody            // a tool-call item as journaled
  launch: SharedSkillLaunch | undefined
}): SharedSkillUse | null                // pure
```

- **Picked:** after dispatch, the host appends one `skill-use` item (`origin: 'picked'`) per `used` entry, at the point the owner's message is dispatched (a queued message gets its items when it dispatches). Identity `provider: 'quirky'`, `clientMessageId: 'skill-use:<submission clientMessageId>:<n>'`, so a re-dispatch of the same submission is idempotent.
- **Agent, Claude:** a tool-call named `Skill` whose input names a skill: match that name against the view's `engineName` values; found → `skill-use` with the entry's path and source (`origin: 'agent'`); not found → keep the generic tool row.
- **Agent, every other engine:** a tool-call whose input (command string or path field, serialized) contains the absolute path of a SKILL.md in the view (any copy, `enginePath`, or the bundle link path `<bundle>/roots/<link>/SKILL.md`) → `skill-use` (`origin: 'agent'`).
- At most one agent `skill-use` per (turn, skill), and none for a skill already recorded as picked in the same turn. Agent items get identity `provider: 'quirky'`, `clientMessageId: 'skill-use:<tool-call identity>'`.
- The check runs host-side where adapter items are appended to the journal (the implementer locates the single append path in `structured-agent-session-host` / journal writer and calls `detectSkillUse` for tool-call bodies once, on the item's first append, not on streaming updates). The tool-call item itself is kept for Codex, pi and ACP; for a matched Claude `Skill` call the `skill-use` item replaces it.
- **Downgrade:** clients without `AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY` get a `status` row `Used skill <name>`, projected like the switch item at `structured-agent-session.ts:240` and `:279`.

### SKILL.md read (unit 4)

Back-link: [How data flows: Skill use](logic.md#how-data-flows), [Screens](logic.md#screens).

CONTRACT:

```ts
// RPC agentSession.readSkillFile — permission as agentSession.commands; added to the mobile allowlist
params: { sessionId: string; path: string }
result: { name: string; path: string; source?: SharedSkillSource; content: string; truncated: boolean }
error:  not_found — path is not a SKILL.md (any copy, enginePath or bundle link) in the session's current view, or unreadable
```

- Content capped at 256 KiB (`truncated: true` beyond), bounds as in `native-chat-visual-file-read.ts`. Never reads a path outside the view.
- Regenerate `src/shared/rpc-contract/rpc-params-catalog.generated.ts` with `pnpm generate:rpc-params-catalog`.

### Share switch (units 1, 5)

Back-link: [Key decision 7](logic.md#key-decisions-and-why), [SC-11](logic.md#behavior-and-scenarios).

- `GlobalSettings.nativeChatUnsharedSkills?: string[]`: SKILL.md paths. Absent or empty means everything shared. Normalized on load in `normalize-loaded-global-settings.ts` (strings only, deduped, ≤ 2,000).
- Remote-writable: added to `RuntimeClientSettingsUpdate` and `SettingsUpdate` like `nativeChatPermissionMode`.
- **Skills page:** each row's switch reads and writes `DiscoveredSkill.skillFilePath` in the list for the page's runtime target (local: `updateSettings`; remote: that runtime's `settings.update`). The inventory realpath-resolves entries, so any copy's path works.
- **Hint copy:** "Applies to native chats on their next start." When off, name the engines that keep loading it from `DiscoveredSkill.providers`: `claude` → "Claude chats", `codex` → "Codex chats", `agent-skills` → "engines that read this folder". Plugin and Quirky rows show the switch too.

### Clients (units 5, 6)

Back-link: [Screens](logic.md#screens), [SC-15, SC-16](logic.md#behavior-and-scenarios).

- **Host capability:** the host advertises `AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY` when it merges and translates. Clients read it like `send-skills.v1`.
- **Supported host:**
  - Desktop: a skill row inserts a pill `{ kind: 'skill'; name; path }` (new `Pill` arm), serialized by `pillText` as `/<name> ` and parsed back by `parsePills` from a leading `/<name>` that matches a catalog skill row. `ChatSessionComposer` passes `skills: [{ name, path }]` for every skill pill in the text through the existing `StructuredAgentSessionSendRequest`.
  - Phone: the skill token is `/<name>` for every engine; the send passes `skills` refs (today `mobile-structured-agent-session-send.ts:45` passes none).
  - Both render `source` tags, the clash marker (with `clash.paths` in a tooltip / long-press), the pick-to-use note and markers, and the pending note built from `pending` rows, per the mock.
- **Unsupported host:** today's behavior (desktop `/name`, phone `$name` for Codex), no tags, no refs beyond what is sent today.
- **Client declarations:** desktop, web and remote declare `AGENT_SESSION_SHARED_SKILL_CATALOG_CAPABILITY` and `AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY` (unit 5); the phone declares both (unit 6).
- **Used skill row:** desktop `SkillUseRow` (a `ChatBlock` arm and `Turn.tsx` cases, like `SwitchRow`) and phone `MobileNativeChatSkillUseRow` show name, source tag, and "agent's choice" for `origin: 'agent'`; opening calls `agentSession.readSkillFile` and shows the content in `SkillFileDialog` (desktop) or a sheet (phone); `not_found` shows "This skill is no longer available".
- The phone keeps using `buildNativeChatPickerItems`; rows with `source` are unified rows and are not re-deduped against scanned skills.

## Data models / schemas

SCHEMA: `src/shared/native-chat-shared-skills.ts`

```ts
export type NativeChatSkillEngine =
  | 'claude'
  | 'codex'
  | 'pi'
  | 'opencode'
  | 'opencode2'
  | 'grok'
  | 'omp'
  | 'antigravity'
  | 'acp-other'
export type SharedSkillSourceKind = 'personal' | 'project' | 'plugin' | 'quirky'
export type SharedSkillSource = { kind: SharedSkillSourceKind; label: string }
export type SharedSkillEngineHomes = { claude: string; codex: string; pi: string; grok: string }
export type SharedSkill = {
  key: string // stablePathId(canonical SKILL.md realpath)
  displayName: string
  frontmatterName: string
  description: string
  source: SharedSkillSource
  pluginName?: string
  directoryPath: string // canonical copy (realpath)
  skillFilePath: string // canonical copy (realpath)
  copies: string[] // every SKILL.md realpath with identical bytes, canonical first
  contentHash: string // sha256 hex of SKILL.md
  shared: boolean
}
export type SharedSkillInventory = { skills: SharedSkill[]; builtAt: number }
export type SharedSkillChannel =
  | 'claude'
  | 'codex-roots'
  | 'pi-skill'
  | 'opencode-paths'
  | 'plugin-dir'
  | 'none'
export type SharedSkillState = 'native' | 'delivered' | 'pickToUse'
export type SharedSkillViewEntry = {
  skill: SharedSkill
  state: SharedSkillState
  engineName: string
  enginePath?: string // codex only
  nativePath?: string // the engine's own copy when native
  linkName?: string // bundle link name when delivered by the bundle
  clash?: { paths: string[] }
}
export type SharedSkillEngineView = {
  engine: NativeChatSkillEngine
  channel: SharedSkillChannel
  entries: SharedSkillViewEntry[]
}
export type SharedSkillLaunchSnapshot = {
  builtAt: number
  entries: { key: string; contentHash: string; state: SharedSkillState }[]
}
export type SharedSkillBundle = {
  root: string
  skillRoot: string
  claudeAddDir: string
  claudePluginDirs: string[]
  pluginDir: string
}
export type SharedSkillLaunch = {
  view: SharedSkillEngineView
  bundle: SharedSkillBundle | null
  snapshot: SharedSkillLaunchSnapshot
  deliveryRefused: boolean
}
export type SharedSkillUse = {
  name: string
  path: string
  source: SharedSkillSource
  origin: 'picked' | 'agent'
}

export const AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY = 'agent-session.shared-skills.v1' // host-advertised
export const AGENT_SESSION_SHARED_SKILL_CATALOG_CAPABILITY = 'agent-session.shared-skill-catalog.v1' // client-declared
export const AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY = 'agent-session.skill-use-item.v1' // client-declared
```

The host capability joins `AGENT_SESSION_RUNTIME_CAPABILITIES`; the two client capabilities join the client-declared set in `agent-session-runtime-capabilities.ts`.

SCHEMA: `AgentSessionSlashCommand` additions (`src/shared/agent-session-wire.ts`), all optional:

```ts
source?: SharedSkillSource
clash?: { paths: string[] }
pickToUse?: true
pending?: 'added' | 'removed'
```

SCHEMA: `src/shared/agent-session-skill-use-item.ts`

```ts
export type AgentJournalSkillUseItem = {
  kind: 'skill-use'
  name: string
  path: string
  source?: SharedSkillSource
  origin: 'picked' | 'agent'
}
```

Added to `AgentJournalItemBody`, `KnownItemBody` (zod arm), `v1ChatItemText` (`Used skill <name>`), and `journal-closed-sets.test.ts`.

SCHEMA: `GlobalSettings` addition: `nativeChatUnsharedSkills?: string[]`.

## DO-NOT-CHANGE fences

- **The journaled `body` in `beginSubmissionHandover`** (`structured-agent-session-handover.ts:68`): never rewritten; the journal keeps what the owner typed ([SC-8](logic.md#behavior-and-scenarios)). Translation changes only what is delivered.
- **Engine-owned folders** (`~/.claude`, `~/.agents`, `~/.codex`, `~/.pi`, plugin caches, workspace skill folders): nothing writes, links into, or deletes there ([Key decision 1](logic.md#key-decisions-and-why)). Bundles live only under `<stateDirectory>/native-chat-skill-bundles/`.
- **The terminal launch path** (`src/main/ipc/pty/**` and terminal agent launch builders): terminal agents are a non-goal ([Scope](logic.md#scope-and-non-goals)).
- **`skills.discover`, `skills.delete`, `skills.previewDelete` RPC shapes** (`src/main/runtime/rpc/methods/skills.ts`): the Skills page's scan contract is unchanged; only internal discovery functions gain optional overrides.
- **`SendSkillRef` and `MAX_SKILL_REFS`**: older hosts validate the body strictly, so clients send only `{name, path}` refs and only when `send-skills.v1` is advertised.
- **One Codex `extraRoots` call:** the method replaces the whole list (`codex-structured-visuals.ts:31-35`), so Quirky's root and the bundle root go in the same request.
- **Inline visuals off:** Quirky's skills and the scratch folder stay off, as today; shared skills still flow.

## Always / Ask / Never

**Always**

- Resolve everything on the host running the agent ([SC-14](logic.md#behavior-and-scenarios)).
- Symlink skill folders, never SKILL.md files.
- Keep new wire fields optional and new items capability-gated with a status-row downgrade.
- Treat any inventory, bundle or snapshot failure as "no shared skills for this launch": log once, never fail the engine start.
- Route every catalog read through the merge in client delivery.

**Ask** (stop and raise with the orchestrator)

- A pinned shape in `native-chat-shared-skills.ts` doesn't fit what an engine actually reports.
- An engine refuses repeated plugin dirs or skill roots in a way that would drop Quirky's own skills.
- A change would alter the journaled message body or an existing item kind.

**Never**

- Write a skill index into prompts, system prompts or AGENTS.md.
- Translate Claude-only skill syntax.
- Read a file outside the session's view through `agentSession.readSkillFile`.
- Add Windows or Linux branches.

## Cross-cutting

- **Security:** `agentSession.readSkillFile` is allowlisted to the view; bundles are 0o700; the pointer names only a path already in the owner's inventory.
- **Mixed versions:** new host + old client: catalog fields ignored (desktop has no schema; phone parses `z.looseObject`), `pending: 'added'` rows withheld by projection, skill-use downgraded to status rows. Old host + new client: no host capability, so clients keep today's syntax and send no new refs.
- **Folder workspaces:** `workspacePath` is the workspace folder for git worktrees and plain folders alike.
- **Observability:** one `[shared-skills]` log line per engine start (engine, channel, counts per state, bundle path); one per skipped root, failed bundle, or Codex refusal.
- **Rollback:** deleting `native-chat-skill-bundles/` is always safe (rebuilt at the next start); turning every switch off returns engines to native-only.
- **Performance:** discovery's 10 s root cache absorbs repeated starts; the catalog's view refresh is async and never blocks `readCommands`.

## Testing strategy

One file at a time locally (`QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts <file>`); the PR runs the rest.

- **Inventory** (`shared-skill-inventory.test.ts`): each source; symlink and identical-copy collapse; different-content clash kept; disabled Claude plugin excluded; Codex `config.toml` filter, missing and malformed; plugin display names; null workspace scans no cwd; folder workspace without `.git`; unreadable root skipped; unshared by any copy.
- **Engine view** (`shared-skill-engine-view.test.ts`): native wins clash (SC-7 on Claude and Codex); precedence tie-break; unshared + native stays native; unshared + not native absent; channel `none` → pick-to-use; `engineName` table; Claude plugin-name collision.
- **Bundle and registry** (`shared-skill-bundle.test.ts`, `shared-skill-session-registry.test.ts`): layout, link names, atomic replace, snapshot round trip, sweep, change events.
- **Launch:** update `structured-agent-launch-parity.test.ts` snapshot; `claude-structured-launch-visuals.test.ts`, `codex-structured-visuals.test.ts` (roots sent without visuals, refusal marks registry), `acp-visuals-skill.test.ts` (path lists, repeated plugin dirs), `rpc-launch-resolution.test.ts` (`--skill`, conditional scratch env), discovery override tests (`skill-discovery-sources` / `claude-plugin-skill-sources` tests).
- **Catalog** (`shared-skill-catalog.test.ts`; `structured-agent-session-command-publication.test.ts`): match by path and by name for every engine including ACP `command` rows and `kindUnspecified`; pick-to-use rows; pending added/removed; projection for old clients; identity memoization; handoff reads the merged list.
- **Send** (`shared-skill-send.test.ts`; handover tests after `structured-agent-session-handover-harness-switch.test.ts`): per-engine forms, Codex path swap, refusal → pointer, `mustPrependContext` → pointer, journal body unchanged, `used`.
- **Skill use** (`shared-skill-use-detection.test.ts`, `agent-session-skill-use-item.test.ts`, `journal-closed-sets.test.ts`, downgrade test after `structured-agent-session-switch-item-capability.test.ts`): Claude `Skill` mapping, Codex command naming a SKILL.md, pi read tool path, unrelated file ignored, once per turn, picked suppresses agent.
- **RPC:** `readSkillFile` allowlist and truncation; `mobile-rpc-allowlist.test.ts`; `pnpm verify:rpc-params-catalog`.
- **Capabilities:** `runtime-client-capabilities.test.ts` (both), `web-runtime-client.test.ts`, `websocket-transport.test.ts`, `mobile-runtime-client-capabilities.test.ts`; check `mobile/rpc-foundation/goldens` create-support goldens if they record capability lists.
- **Desktop:** `Composer.test.tsx`, `composer-commands.test.ts`, pills tests, `ChatSessionComposer.test.tsx`, `use-structured-agent-session-sends.test.tsx`, new `SkillUseRow` test, `SkillsPage.test.tsx`: each composer-menu and transcript state from [Screens](logic.md#screens).
- **Phone:** `mobile-native-chat-composer-menu.test.ts`, `use-mobile-structured-agent-session-send.test.tsx`, new row test.
- **Gates:** typecheck per touched project (`pnpm typecheck:node`, `typecheck:web`, `cd mobile && pnpm typecheck`), `pnpm run check:code-quality:changed`, the design-system changed-lines gate, mobile formatted with `cd mobile && pnpm exec oxfmt`.

Acceptance bar: SC-1 to SC-16 each covered by a test above, and every Screens acceptance item matches the mock.

## Non-goals

The logic spec's [Scope and non-goals](logic.md#scope-and-non-goals), plus:

- No live reload of a running engine's skills.
- No change to how the Skills page scans, deletes or updates skills, apart from the share switch.
- No persistence of the launch snapshot in the agent-session record; it lives in the bundle folder.
- No Claude plugin skills in workspace-less chats' inventory.
