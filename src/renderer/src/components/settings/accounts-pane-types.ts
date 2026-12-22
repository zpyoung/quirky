import type { Dispatch, ReactNode, SetStateAction } from 'react'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../shared/managed-account-types'
import type {
  ProviderRateLimits,
  RateLimitState,
  RateLimitRuntimeTarget
} from '../../../../shared/rate-limit-types'
import type { CodexConfigSyncStatus } from '../../../../shared/codex-config-sync-types'
import type { FeatureInteractionId } from '../../../../shared/feature-interaction-catalog'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { SettingsHostScope } from './settings-host-scope'

export type AccountsPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  hostScope: SettingsHostScope
}

export type CodexAccountAction =
  | 'idle'
  | 'adding'
  | `reauth:${string}`
  | `remove:${string}`
  | `select:${string}`
  | `presentation:${string}`

export type ClaudeAccountAction = CodexAccountAction

export type CodexAccountActionRunner = (
  action: CodexAccountAction,
  operation: () => Promise<CodexRateLimitAccountsState>
) => Promise<void>

export type ClaudeAccountActionRunner = (
  action: ClaudeAccountAction,
  operation: () => Promise<ClaudeRateLimitAccountsState>
) => Promise<void>

export type AccountsPaneSectionModel = {
  settings: GlobalSettings
  /** Host whose accounts the pane lists and mutates. */
  accountOwner: RuntimeClientTarget
  canEditPresentation: boolean
  accountUsage: RateLimitState | null
  updateSettings: (updates: Partial<GlobalSettings>) => void
  searchQuery: string
  recordFeatureInteraction: (featureId: FeatureInteractionId) => void
  localAccountRuntimeSentenceLabel: string
  isRemoteAccountScope: boolean
  remoteServerName: string | null
  remoteAccountScopeNotice: ReactNode
  accountRuntimeLabel: string
  accountRuntimeSentenceLabel: string
  claudeAccounts: ClaudeRateLimitAccountsState
  claudeAction: ClaudeAccountAction
  systemClaudeActive: boolean
  setRemoveClaudeAccountId: Dispatch<SetStateAction<string | null>>
  runClaudeAccountAction: ClaudeAccountActionRunner
  codexAccounts: CodexRateLimitAccountsState
  codexAction: CodexAccountAction
  systemCodexActive: boolean
  systemCodexNeedsSignIn: boolean
  systemCodexMissingSignIn: boolean
  systemCodexIdentity: CodexRateLimitAccountsState['systemDefault']
  activeCodexAuthWarning: 'missing-sign-in' | 'stale-sign-in' | null
  activeCodexAccountId: string | null
  codexConfigSync: CodexConfigSyncStatus | null
  codexConfigSyncWarning:
    | 'managed-home-unavailable'
    | 'missing-source'
    | 'blank-source'
    | 'unreadable-source'
    | null
  codexRateLimits: ProviderRateLimits | null
  codexRateLimitTarget: RateLimitRuntimeTarget
  setRemoveCodexAccountId: Dispatch<SetStateAction<string | null>>
  runCodexAccountAction: CodexAccountActionRunner
  recordOpenCodeSettingEdit: (field: 'cookie' | 'workspaceId' | 'apiKey') => void
}
