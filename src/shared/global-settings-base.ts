import type { ClaudeAccountSwitchSettings } from './claude-account-switch-settings'
import type { NativeChatGlobalSettings } from './native-chat-appearance-settings'
import type { WorktreeDeletionPreferences } from './worktree-deletion-preferences'
import type { OrchestrationHeartbeatSettings } from './orchestration-heartbeat'
import type { OrchestrationRunRetentionSettings } from './orchestration-run-retention'

/** Settings groups owned by their feature modules and composed into GlobalSettings. */
export type GlobalSettingsBase = NativeChatGlobalSettings &
  WorktreeDeletionPreferences &
  ClaudeAccountSwitchSettings &
  OrchestrationHeartbeatSettings &
  OrchestrationRunRetentionSettings
