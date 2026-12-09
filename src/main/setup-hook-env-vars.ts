import { getRuntimePathBasename } from '../shared/cross-platform-path'
import { TERMINAL_GIT_CREDENTIAL_GUARD_POLICY_ENV } from '../shared/terminal-git-credential-guard'
import type { Repo } from '../shared/repo-types'
import type { WorktreePortBlock } from '../shared/worktree/port-block-types'
import { portBlockEnv } from './ports/worktree-port-blocks'

// Why: kept in sync with pty/wsl-quirky-env.ts, which path-translates the same keys for WSL.
// QUIRKY_WORKSPACE_NAME is a display name and the credential-guard policy is an enum — never paths.
export const SETUP_RUNNER_PATH_ENV_KEYS = [
  'QUIRKY_ROOT_PATH',
  'QUIRKY_WORKTREE_PATH',
  'CONDUCTOR_ROOT_PATH',
  'GHOSTX_ROOT_PATH'
] as const

export function getSetupEnvVars(
  repo: Pick<Repo, 'path'>,
  worktreePath: string,
  portBlock?: WorktreePortBlock | null,
  workspace?: { id: string; name: string; path: string }
): Record<string, string> {
  return {
    QUIRKY_ROOT_PATH: repo.path,
    QUIRKY_WORKTREE_PATH: workspace?.path ?? worktreePath,
    QUIRKY_WORKSPACE_NAME: workspace?.name ?? getRuntimePathBasename(worktreePath),
    ...(workspace ? { QUIRKY_WORKTREE_ID: workspace.id, QUIRKY_WORKSPACE_ID: workspace.id } : {}),
    // Compat with conductor.json users
    CONDUCTOR_ROOT_PATH: repo.path,
    GHOSTX_ROOT_PATH: repo.path,
    ...portBlockEnv(portBlock)
  }
}

export function getSetupRunnerEnvVars(
  repo: Pick<Repo, 'path'>,
  worktreePath: string,
  portBlock?: WorktreePortBlock | null,
  workspace?: { id: string; name: string; path: string }
): Record<string, string> {
  return {
    ...getSetupEnvVars(repo, worktreePath, portBlock, workspace),
    // Why: the Setup terminal is unattended automation, so force the credential guard regardless of user opt-out.
    [TERMINAL_GIT_CREDENTIAL_GUARD_POLICY_ENV]: 'guard'
  }
}
