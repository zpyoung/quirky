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
  repo: Repo,
  worktreePath: string,
  portBlock?: WorktreePortBlock | null
): Record<string, string> {
  return {
    QUIRKY_ROOT_PATH: repo.path,
    QUIRKY_WORKTREE_PATH: worktreePath,
    QUIRKY_WORKSPACE_NAME: getRuntimePathBasename(worktreePath),
    // Compat with conductor.json users
    CONDUCTOR_ROOT_PATH: repo.path,
    GHOSTX_ROOT_PATH: repo.path,
    ...portBlockEnv(portBlock)
  }
}

export function getSetupRunnerEnvVars(
  repo: Repo,
  worktreePath: string,
  portBlock?: WorktreePortBlock | null
): Record<string, string> {
  return {
    ...getSetupEnvVars(repo, worktreePath, portBlock),
    // Why: the Setup terminal is unattended automation, so force the credential guard regardless of user opt-out.
    [TERMINAL_GIT_CREDENTIAL_GUARD_POLICY_ENV]: 'guard'
  }
}
