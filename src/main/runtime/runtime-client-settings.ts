import { isDeepStrictEqual } from 'node:util'
import { getAppEnvironment } from '../../shared/app-environment'
import { applyPRBotAuthorOverride } from '../../shared/pr-bot-author-overrides'
import { TASK_PROVIDERS } from '../../shared/task-providers'
import {
  applyTerminalQuickCommandMutation,
  assertTerminalQuickCommandMutationWithinLimit,
  type TerminalQuickCommandMutation
} from '../../shared/terminal-quick-commands'
import { haveSameDisabledTuiAgents } from '../../shared/tui-agent-selection'
import { normalizeSourceControlAiSettings } from '../../shared/source-control-ai'
import { SOURCE_CONTROL_LAUNCH_ACTION_IDS } from '../../shared/source-control-ai-actions'
import type { GlobalSettings } from '../../shared/global-settings-types'
import { projectHostOwnedSettings } from '../../shared/host-owned-settings'
import {
  resolveConsultBudgetPerMessage,
  resolveDebateDefaultRounds
} from '../../shared/consult/consult-limits'
import { sparseDelegationRoutingPreferences } from '../../shared/delegation/delegation-model-routing'
import { applyNativeChatSessionOptionSettingsMutation } from '../../shared/native-chat-session-option-defaults'
import type { NativeChatSessionOptionSettingsMutation } from '../../shared/native-chat-session-options'
import { getHostDisplayLabelOverrides } from '../../shared/host-setting-overrides'
import { getDefaultWorkspaceCleanupRules } from '../../shared/workspace-cleanup-policy'
import type { TerminalQuickCommand } from '../../shared/terminal-quick-command-types'
import { applyAgentStatusHooksEnabled } from '../agent-hooks/managed-agent-hook-controls'
import { isAgentStatusHooksEnabledForAgent } from '../../shared/agent-status-hooks-setting'
import {
  PUBLIC_SETTING_KEYS,
  type PublicSettingKey
} from '../../shared/rpc-contract/client-settings-params'
import { sanitizeOwnWindowSettingsUpdate } from './own-window-settings-update'
import type { RuntimeStore } from './runtime-store-contract'
import {
  agentLaunchSettingsMutationUpdates,
  projectAgentLaunchSettings,
  type AgentLaunchSettings,
  type AgentLaunchSettingsMutation
} from '../../shared/agent-launch-settings'
import { agentLaunchSettingsRollbackUpdates } from './agent-launch-settings-rollback'
import type {
  RuntimeClientSettings,
  RuntimeClientSettingsUpdate,
  RuntimeClientSourceControlAi,
  RuntimeHostDisplayLabelOverrides
} from './runtime-client-settings-shape'

/** What a saved setting changes in the app around this runtime; a headless server has none. */
export type SettingsWriteEffects = {
  /** Called before the save; the returned step runs once it is stored. */
  beginWrite: () => (updates: Partial<GlobalSettings>) => Promise<void>
}

type HostSettings = ReturnType<RuntimeStore['getSettings']>

export class RuntimeClientSettingsController {
  private reconciliationGeneration = 0
  private reconciliationTail: Promise<void> = Promise.resolve()

  constructor(
    private readonly store: Pick<
      RuntimeStore,
      'getSettings' | 'updateSettings' | 'updateSettingsAndFlush' | 'runDurableMutation'
    > | null,
    private readonly notifyReposChanged: (() => void) | undefined = undefined,
    private effects: SettingsWriteEffects | undefined = undefined
  ) {}

  setEffects(effects: SettingsWriteEffects): void {
    this.effects = effects
  }

  get(): RuntimeClientSettings {
    if (!this.store?.getSettings) {
      throw new Error('runtime_unavailable')
    }
    const settings = this.store.getSettings()
    return {
      ...projectHostOwnedSettings(settings),
      defaultTuiAgent: settings.defaultTuiAgent ?? null,
      newWorkspaceSetupOnly: false,
      disabledTuiAgents: settings.disabledTuiAgents ?? [],
      agentCmdOverrides: settings.agentCmdOverrides ?? {},
      agentDefaultArgs: settings.agentDefaultArgs ?? {},
      agentDefaultEnv: settings.agentDefaultEnv ?? {},
      ...(settings.agentLaunchDefaults
        ? { agentLaunchDefaults: settings.agentLaunchDefaults }
        : {}),
      agentStatusHooksEnabled: settings.agentStatusHooksEnabled !== false,
      // Why projected: mobile's terminal Copy honours this, and a host predating
      // the setting sends no key, which the client reads as on (#19770).
      terminalCopyTrimsGutter: settings.terminalCopyTrimsGutter !== false,
      ...(settings.terminalScrollbackRows !== undefined
        ? { terminalScrollbackRows: settings.terminalScrollbackRows }
        : {}),
      ...(settings.terminalWordSeparator !== undefined
        ? { terminalWordSeparator: settings.terminalWordSeparator }
        : {}),
      defaultTaskSource: settings.defaultTaskSource ?? 'github',
      defaultTaskViewPreset: settings.defaultTaskViewPreset ?? 'issues',
      visibleTaskProviders: settings.visibleTaskProviders ?? [...TASK_PROVIDERS],
      defaultRepoSelection: settings.defaultRepoSelection ?? null,
      // Persisted settings can violate the paired client's string-array contract.
      defaultLinearTeamSelection: Array.isArray(settings.defaultLinearTeamSelection)
        ? settings.defaultLinearTeamSelection.filter((id): id is string => typeof id === 'string')
        : null,
      githubProjects: settings.githubProjects,
      experimentalNewWorktreeCardStyle: settings.experimentalNewWorktreeCardStyle === true,
      // COMPAT(released clients): released phones and web builds read these two to keep their chat
      // paths, and a false would send them to terminals; the host has no chat switch left.
      experimentalNativeChat: true,
      // Older clients use this key to fall back to terminal-backed chat. Keep their default terminal.
      openAgentTabsInChatByDefault: false,
      experimentalStructuredNativeChat: true,
      defaultAgentOpensChat: settings.defaultAgentOpensChat === true,
      ...(settings.newChatEngine ? { newChatEngine: settings.newChatEngine } : {}),
      compactWorktreeCards: settings.compactWorktreeCards === true,
      minimaxGroupId: settings.minimaxGroupId ?? '',
      minimaxUsageModels: settings.minimaxUsageModels ?? 'general',
      minimaxEndpoint: settings.minimaxEndpoint ?? 'overseas',
      zcodePlanSite: settings.zcodePlanSite ?? 'zai',
      prBotAuthorOverrides: settings.prBotAuthorOverrides ?? [],
      worktreeVisibilityDefaults: settings.worktreeVisibilityDefaults ?? { external: 'hide' },
      workspaceCleanupPolicy: settings.workspaceCleanupPolicy ?? getDefaultWorkspaceCleanupRules(),
      deleteAgentTranscriptsWithWorkspace: settings.deleteAgentTranscriptsWithWorkspace === true,
      machineName: settings.machineName ?? '',
      // Why projected: a web client's Settings → Chat edits this host's new-chat default.
      ...(settings.nativeChatPermissionMode
        ? { nativeChatPermissionMode: settings.nativeChatPermissionMode }
        : {}),
      nativeChatAutoName: settings.nativeChatAutoName !== false,
      nativeChatViewReplies: settings.nativeChatViewReplies !== false,
      nativeChatQueueFollowUps: settings.nativeChatQueueFollowUps !== false,
      // Why projected: the Skills page of a paired client edits this host's share switches.
      ...(settings.nativeChatUnsharedSkills
        ? { nativeChatUnsharedSkills: settings.nativeChatUnsharedSkills }
        : {}),
      ...(settings.agentNativeChatPermissionModes
        ? { agentNativeChatPermissionModes: settings.agentNativeChatPermissionModes }
        : {}),
      // Why projected: the phone's @@ picker lists this host's saved peers.
      consultPeers: settings.consultPeers ?? [],
      consultBudgetPerMessage: resolveConsultBudgetPerMessage(settings.consultBudgetPerMessage),
      debateDefaultRounds: resolveDebateDefaultRounds(settings.debateDefaultRounds),
      ...(sparseDelegationRoutingPreferences(settings.delegationRouting)
        ? { delegationRouting: sparseDelegationRoutingPreferences(settings.delegationRouting) }
        : {}),
      // Why projected: a paired client's AI buttons start these actions' agents, and must honour
      // the agent saved for each one as the desktop does. Absent on older hosts.
      sourceControlAi: projectSourceControlLaunchRecipes(settings),
      hostSettingOverrides: Object.fromEntries(
        [
          ...getHostDisplayLabelOverrides({ hostSettingOverrides: settings.hostSettingOverrides })
        ].map(([hostId, displayLabel]) => [hostId, { displayLabel }])
      ) as RuntimeHostDisplayLabelOverrides
    }
  }

  async update(
    updates: RuntimeClientSettingsUpdate,
    recordChangedSettings?: (keys: readonly PublicSettingKey[]) => void
  ): Promise<RuntimeClientSettings> {
    const { newChatEngine, ...otherUpdates } = updates
    // Legacy clients can select an agent or a shell, but cannot select None.
    const { before, after } = await this.write({
      ...otherUpdates,
      ...(newChatEngine !== undefined ? { newChatEngine: newChatEngine ?? undefined } : {}),
      ...(updates.nativeChatPermissionMode !== undefined
        ? { agentNativeChatPermissionModes: {} }
        : {}),
      ...(updates.defaultTuiAgent !== undefined ? { newWorkspaceSetupOnly: false } : {})
    })
    const changed = PUBLIC_SETTING_KEYS.filter(
      (key) => Object.hasOwn(updates, key) && !isDeepStrictEqual(before[key], after[key])
    )
    if (changed.length > 0) {
      recordChangedSettings?.(changed)
    }
    return this.get()
  }

  /** This machine's window: every setting but those with a writer of their own; returns them all. */
  async updateFromOwnWindow(
    updates: Partial<GlobalSettings>,
    originWebContentsId: number | undefined
  ): Promise<HostSettings> {
    if (!this.store?.getSettings) {
      throw new Error('runtime_unavailable')
    }
    await this.write(await sanitizeOwnWindowSettingsUpdate(this.store, updates), {
      userInitiated: true,
      originWebContentsId
    })
    return this.store.getSettings()
  }

  /** The one write every caller goes through, with what a saved setting changes on this host. */
  private async write(
    updates: Partial<GlobalSettings>,
    source: { userInitiated?: true; originWebContentsId?: number } = {}
  ): Promise<{ before: HostSettings; after: HostSettings }> {
    if (!this.store?.getSettings || !this.store.updateSettings) {
      throw new Error('runtime_unavailable')
    }
    const before = this.store.getSettings()
    const applyEffects = this.effects?.beginWrite()
    const options = {
      notifyListeners: true,
      ...(source.originWebContentsId === undefined
        ? {}
        : { originWebContentsId: source.originWebContentsId })
    }
    const mustBeOnDisk =
      'alwaysForceDeleteWorktrees' in updates || 'alwaysForceDeletePreservedBranches' in updates
    if (mustBeOnDisk && this.store.updateSettingsAndFlush) {
      await this.store.updateSettingsAndFlush(updates, options)
    } else {
      this.store.updateSettings(updates, options)
    }
    const after = this.store.getSettings()
    // nesting moves the worktree roots the base-directory watcher follows
    if (updates.worktreeVisibilityDefaults !== undefined || updates.nestWorkspaces !== undefined) {
      this.notifyReposChanged?.()
    }
    await applyEffects?.(updates)
    if (
      ('agentStatusHooksEnabled' in updates &&
        (before.agentStatusHooksEnabled !== false) !== (after.agentStatusHooksEnabled !== false)) ||
      ('disabledTuiAgents' in updates &&
        !haveSameDisabledTuiAgents(before.disabledTuiAgents, after.disabledTuiAgents))
    ) {
      const reconciled = this.reconcileManagedAgentHooks(source.userInitiated)
      await (source.userInitiated
        ? reconciled.catch((error: unknown) =>
            console.warn('[settings] failed to reconcile managed agent hooks:', error)
          )
        : reconciled)
    }
    return { before, after }
  }

  getTerminalQuickCommands(): TerminalQuickCommand[] {
    if (!this.store?.getSettings) {
      throw new Error('runtime_unavailable')
    }
    return this.store.getSettings().terminalQuickCommands ?? []
  }

  getAgentLaunch(): AgentLaunchSettings {
    if (!this.store?.getSettings) {
      throw new Error('runtime_unavailable')
    }
    return projectAgentLaunchSettings(this.store.getSettings())
  }

  async mutateAgentLaunch(mutation: AgentLaunchSettingsMutation): Promise<AgentLaunchSettings> {
    const store = this.store
    if (!store?.getSettings || !store.updateSettings || !store.runDurableMutation) {
      throw new Error('runtime_unavailable')
    }
    const applySettings = store.updateSettings.bind(store)
    const committed = await store.runDurableMutation(() => {
      const before = store.getSettings()
      const updates = agentLaunchSettingsMutationUpdates(before, mutation)
      applySettings(updates, { notifyListeners: true })
      const applied = store.getSettings()
      return {
        value: {
          settings: projectAgentLaunchSettings(applied),
          reconcileHooks:
            updates.disabledTuiAgents !== undefined &&
            !haveSameDisabledTuiAgents(before.disabledTuiAgents, applied.disabledTuiAgents)
        },
        rollback: () => {
          const rollback = agentLaunchSettingsRollbackUpdates(
            before,
            applied,
            store.getSettings(),
            updates
          )
          if (Object.keys(rollback).length > 0) {
            applySettings(rollback, { notifyListeners: true })
          }
        }
      }
    })
    if (committed.reconcileHooks) {
      void this.reconcileManagedAgentHooks().catch((error) => {
        console.error(
          '[agent-hooks] Failed to reconcile managed hooks after saving launch settings:',
          error
        )
      })
    }
    return committed.settings
  }

  updateTerminalQuickCommands(mutation: TerminalQuickCommandMutation): TerminalQuickCommand[] {
    if (!this.store?.getSettings || !this.store.updateSettings) {
      throw new Error('runtime_unavailable')
    }
    const current = this.getTerminalQuickCommands()
    assertTerminalQuickCommandMutationWithinLimit(current, mutation)
    const next = applyTerminalQuickCommandMutation(current, mutation)
    this.store.updateSettings({ terminalQuickCommands: next }, { notifyListeners: true })
    return this.getTerminalQuickCommands()
  }

  updatePRBotAuthorOverride(args: { author: string; isBot: boolean }): RuntimeClientSettings {
    if (!this.store?.getSettings || !this.store.updateSettings) {
      throw new Error('runtime_unavailable')
    }
    const current = this.store.getSettings().prBotAuthorOverrides
    this.store.updateSettings(
      { prBotAuthorOverrides: applyPRBotAuthorOverride(current, args.author, args.isBot) },
      { notifyListeners: true }
    )
    return this.get()
  }

  updateNativeChatSessionOptions(mutation: NativeChatSessionOptionSettingsMutation): void {
    if (!this.store?.getSettings || !this.store.updateSettings) {
      throw new Error('runtime_unavailable')
    }
    const next = applyNativeChatSessionOptionSettingsMutation(
      this.store.getSettings().nativeChatSessionOptions,
      mutation
    )
    if (next) {
      this.store.updateSettings({ nativeChatSessionOptions: next }, { notifyListeners: true })
    }
  }

  private reconcileManagedAgentHooks(userInitiated?: true): Promise<void> {
    const generation = ++this.reconciliationGeneration
    const reconciliation = this.reconciliationTail.then(async () => {
      if (generation !== this.reconciliationGeneration) {
        return
      }
      const settings = this.store?.getSettings()
      if (!settings) {
        return
      }
      await applyAgentStatusHooksEnabled(settings.agentStatusHooksEnabled !== false, settings, {
        ...(userInitiated ? { userInitiated } : {}),
        shouldHydrateShellPath: getAppEnvironment().isPackaged(),
        shouldContinue: (agent) => {
          const current = this.store?.getSettings()
          return current !== undefined && isAgentStatusHooksEnabledForAgent(current, agent)
        }
      })
    })
    this.reconciliationTail = reconciliation.catch(() => {})
    return reconciliation
  }
}

function projectSourceControlLaunchRecipes(
  settings: Partial<Pick<GlobalSettings, 'sourceControlAi' | 'commitMessageAi'>>
): RuntimeClientSourceControlAi {
  const { actions } = normalizeSourceControlAiSettings(
    settings.sourceControlAi,
    settings.commitMessageAi
  )
  return {
    actions: Object.fromEntries(
      SOURCE_CONTROL_LAUNCH_ACTION_IDS.flatMap((actionId) => {
        const recipe = actions?.[actionId]
        return recipe ? [[actionId, recipe]] : []
      })
    )
  }
}
