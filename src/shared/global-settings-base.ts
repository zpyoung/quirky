import type { BrowserLinkOpeningSettings } from './browser-link-opening-settings'
import type { EmulatorOpeningSettings } from './emulator-opening-preferences'
import type { ClaudeAccountSwitchSettings } from './claude-account-switch-settings'
import type { NativeChatGlobalSettings } from './native-chat-appearance-settings'
import type { WorktreeDeletionPreferences } from './worktree-deletion-preferences'
import type { OrchestrationHeartbeatSettings } from './orchestration-heartbeat'
import type { OrchestrationRunRetentionSettings } from './orchestration-run-retention'

/** Settings groups owned by their feature modules and composed into GlobalSettings. */
export type GlobalSettingsBase = EmulatorOpeningSettings &
  NativeChatGlobalSettings &
  WorktreeDeletionPreferences &
  ClaudeAccountSwitchSettings &
  BrowserLinkOpeningSettings &
  OrchestrationHeartbeatSettings &
  OrchestrationRunRetentionSettings
