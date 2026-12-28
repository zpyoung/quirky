import type { GlobalSettings } from '../../shared/global-settings-types'
import {
  computerAwakeSettingsForMode,
  normalizeComputerAwakeMode
} from '../../shared/computer-awake-mode'
import { resolveAiVaultSearchSettings } from '../../shared/ai-vault-search-settings'
import { normalizeTerminalLineHeight } from '../../shared/terminal-line-height-settings'
import { sanitizeFloatingWorkspaceDirectorySetting } from '../ipc/floating-workspace-directory'
import { sanitizeNetworkSettings } from '../ipc/network-settings-sanitization'

/** Each has a reviewed writer of its own: consent dialogs, the directory picker, the server picker. */
const SETTINGS_WITH_THEIR_OWN_WRITER = [
  'pluginConsents',
  'pluginConsentSnapshots',
  'disabledPlugins',
  'pluginProjectGrants',
  'pluginFutureProjectExclusions',
  'pluginProjectWithdrawals',
  'pluginApprovals',
  'pluginViewsOff',
  'activeRuntimeEnvironmentId',
  'floatingTerminalTrustedCwds'
] as const satisfies readonly (keyof GlobalSettings)[]

/** What this machine's window may write; persistence normalizes every other field for all writers. */
export async function sanitizeOwnWindowSettingsUpdate(
  store: Parameters<typeof sanitizeFloatingWorkspaceDirectorySetting>[0],
  updates: Partial<GlobalSettings>
): Promise<Partial<GlobalSettings>> {
  const sanitized = { ...updates }
  for (const key of SETTINGS_WITH_THEIR_OWN_WRITER) {
    delete sanitized[key]
  }
  if ('computerAwakeMode' in updates || 'keepComputerAwakeWhileAgentsRun' in updates) {
    Object.assign(
      sanitized,
      computerAwakeSettingsForMode(
        'computerAwakeMode' in updates
          ? normalizeComputerAwakeMode(
              updates.computerAwakeMode,
              updates.keepComputerAwakeWhileAgentsRun
            )
          : updates.keepComputerAwakeWhileAgentsRun
            ? 'auto'
            : 'off'
      )
    )
  }
  if (typeof updates.floatingTerminalCwd === 'string') {
    sanitized.floatingTerminalCwd = await sanitizeFloatingWorkspaceDirectorySetting(
      store,
      updates.floatingTerminalCwd
    )
  }
  sanitizeNetworkSettings(updates, sanitized)
  if ('aiVaultSearch' in updates) {
    sanitized.aiVaultSearch = resolveAiVaultSearchSettings(updates)
  }
  if ('terminalLineHeight' in updates) {
    sanitized.terminalLineHeight = normalizeTerminalLineHeight(updates.terminalLineHeight)
  }
  return sanitized
}
