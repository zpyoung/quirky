import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { GlobalSettings } from '../../shared/global-settings-types'
import { getDefaultWorkspaceDir } from '../../shared/constants'
import { normalizeRuntimePathForComparison } from '../../shared/cross-platform-path'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { getEffectiveHostSetting } from '../../shared/host-setting-overrides'

/**
 * Where Create project suggests new projects on this host. Ignores the seeded workspaceDir
 * (treating it as user intent nests projects inside the worktree root) and repo-relative ones
 * like .quirky/worktrees, which name no folder until there is a repo.
 */
export function getDefaultCreateProjectParent(
  settings: Pick<GlobalSettings, 'hostSettingOverrides'> & { workspaceDir?: string }
): string {
  const home = homedir()
  const configured = getEffectiveHostSetting(
    settings,
    LOCAL_EXECUTION_HOST_ID,
    'defaultWorktreeLocation',
    settings.workspaceDir ?? ''
  ).trim()
  const isUntouchedDefault =
    normalizeRuntimePathForComparison(configured) ===
    normalizeRuntimePathForComparison(getDefaultWorkspaceDir(home))
  if (configured && isAbsolute(configured) && !isUntouchedDefault) {
    return configured
  }
  return join(home, 'quirky', 'projects')
}
