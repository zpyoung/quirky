import type { ProjectGroupingModel } from '../../../shared/project-section-grouping'
import type { PluginHostListEntry } from '../../../preload/api-types'
import type { Repo } from '../../../shared/repo-types'

export type SettingsNavigationBuildOptions = {
  isMac: boolean
  isWindows: boolean
  isLocalWindowsHost: boolean
  isWindowsTerminalHost: boolean
  isWebClient: boolean
  hostQueuesMessages: boolean
  managedBrowserCreationEnabled: boolean
  mobileEmulatorCreationEnabled: boolean
  showWorkspaceCardLayout: boolean
  isDev: boolean
  isLinearConnected: boolean
  plugins?: readonly PluginHostListEntry[]
  repos: readonly Repo[]
  projectGrouping?: ProjectGroupingModel
}
