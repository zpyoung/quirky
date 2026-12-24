import { nativeTheme } from 'electron'
import type { Store } from '../persistence'
import type { GlobalSettings } from '../../shared/global-settings-types'
import type { SettingsWriteEffects } from '../runtime/runtime-client-settings'
import { setMainUiLanguage } from '../i18n/main-i18n'
import { rebuildAppMenu } from '../menu/register-app-menu'
import { rebuildSystemTrayMenu } from '../tray/system-tray'
import type { AgentAwakeService } from '../agent-awake-service'
import { applyElectronProxySettings } from '../network/proxy-settings'
import { applyBrowserSessionProxies } from '../browser/browser-session-proxy'
import { browserSessionRegistry } from '../browser/browser-session-registry'
import { applyAppIcon } from '../app-icon'
import { repaintAllWindowBackgrounds } from '../window/window-background'
import { prepareLocalWorktreeRootsForRepos } from '../worktree-root-preparation'
import { scheduleCurrentWorktreeBaseDirectoryWatcherSync } from './worktree-base-directory-watcher'
import { normalizeComputerAwakeMode } from '../../shared/computer-awake-mode'
import { applySessionSearchSettingsChange } from '../ai-vault-search/session-search-enablement'

// Why: fields that appear in the View > Appearance submenu need the menu
// rebuilt after any update so the checkbox `checked` state stays in sync
// with the persisted value. Electron doesn't reactively re-render menu
// items when the backing state changes.
const APPEARANCE_MENU_KEYS: readonly (keyof GlobalSettings)[] = [
  'showTasksButton',
  'showAutomationsButton',
  'showMobileButton',
  'showTitlebarAppName'
]

/** What a saved setting changes in this desktop app, whoever saved it. */
export function createDesktopSettingsEffects(
  store: Store,
  agentAwakeService?: AgentAwakeService
): SettingsWriteEffects {
  return {
    beginWrite: () => {
      const before = store.getSettings()
      return async (updates) => {
        const result = store.getSettings()
        if ('theme' in updates && result.theme !== before.theme) {
          nativeTheme.themeSource = result.theme
        }
        if (
          result.theme !== before.theme ||
          result.appThemeLight !== before.appThemeLight ||
          result.appThemeDark !== before.appThemeDark ||
          ((result.appThemeLight === 'match-terminal' ||
            result.appThemeDark === 'match-terminal') &&
            (result.terminalThemeDark !== before.terminalThemeDark ||
              result.terminalUseSeparateLightTheme !== before.terminalUseSeparateLightTheme ||
              result.terminalThemeLight !== before.terminalThemeLight ||
              result.terminalCustomThemes !== before.terminalCustomThemes ||
              result.terminalColorOverrides !== before.terminalColorOverrides))
        ) {
          repaintAllWindowBackgrounds(result)
        }
        const proxySettingsChanged =
          ('httpProxyUrl' in updates && before.httpProxyUrl !== result.httpProxyUrl) ||
          ('httpProxyBypassRules' in updates &&
            before.httpProxyBypassRules !== result.httpProxyBypassRules)
        if (proxySettingsChanged) {
          // Start both authorities before yielding so requests cannot enter between their barriers.
          const defaultSessionApply = applyElectronProxySettings(result)
          const browserSessionsApply = applyBrowserSessionProxies(
            browserSessionRegistry.listProfiles(),
            result
          )
          const [defaultSessionResult, browserSessionsResult] = await Promise.allSettled([
            defaultSessionApply,
            browserSessionsApply
          ])
          if (defaultSessionResult.status === 'rejected') {
            console.warn('[settings] failed to apply network proxy settings')
          }
          if (browserSessionsResult.status === 'rejected') {
            console.warn('[settings] failed to apply network proxy settings to browser sessions')
          }
        }
        if ('computerAwakeMode' in updates || 'keepComputerAwakeWhileAgentsRun' in updates) {
          agentAwakeService?.setMode(
            normalizeComputerAwakeMode(
              result.computerAwakeMode,
              result.keepComputerAwakeWhileAgentsRun
            )
          )
        }
        if ('uiLanguage' in updates && before.uiLanguage !== result.uiLanguage) {
          await setMainUiLanguage(result.uiLanguage)
          rebuildAppMenu()
          rebuildSystemTrayMenu()
        }
        if (
          ('workspaceDir' in updates && before.workspaceDir !== result.workspaceDir) ||
          ('nestWorkspaces' in updates && before.nestWorkspaces !== result.nestWorkspaces)
        ) {
          void prepareLocalWorktreeRootsForRepos(store)
          scheduleCurrentWorktreeBaseDirectoryWatcherSync()
        }
        if (APPEARANCE_MENU_KEYS.some((key) => key in updates)) {
          rebuildAppMenu()
        }
        if ('appIcon' in updates && before.appIcon !== result.appIcon) {
          applyAppIcon(result.appIcon)
        }
        if ('aiVaultSearch' in updates) {
          applySessionSearchSettingsChange(before, result)
        }
      }
    }
  }
}
