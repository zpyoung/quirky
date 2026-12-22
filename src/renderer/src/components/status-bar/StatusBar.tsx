import React from 'react'
import { StatusBarSurface } from './StatusBarSurface'

export {
  buildCodexStatusSwitchTargets,
  getCodexStatusActiveId,
  resolveCodexStatusAccountState
} from './status-bar-codex-accounts'
export {
  buildClaudeStatusSwitchTargets,
  getClaudeStatusActiveId,
  resolveClaudeStatusAccountState
} from './status-bar-claude-accounts'
export type { ClaudeStatusSwitchTarget, CodexStatusSwitchTarget } from './status-bar-switch-targets'
export { ClaudeSwitcherMenu } from './ClaudeSwitcherMenu'
export { CodexSwitcherMenu } from './CodexSwitcherMenu'
export { InlineUsageBars } from './InlineProviderUsage'
export { ProviderDetailsMenu } from './ProviderDetailsMenu'
export { ProviderSegment } from './StatusBarProviderSegment'

export const StatusBar = React.memo(StatusBarSurface)
