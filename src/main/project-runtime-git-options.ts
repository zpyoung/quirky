import type { Repo } from '../shared/repo-types'

export type LocalProjectGitExecOptions = {
  cwd: string
}

export type LocalProjectGhExecOptions = {
  ghAccount?: Repo['ghAccount']
}

export function getLocalProjectGitExecOptions(repo: Repo): LocalProjectGitExecOptions {
  return { cwd: repo.path }
}

/**
 * Execution options for repo-scoped gh calls: the repo's account binding.
 *
 * Why: every gh call site must resolve options through here, or it silently runs as the ambient
 * login.
 */
export function getLocalProjectGhExecOptions(repo: Repo): LocalProjectGhExecOptions {
  return repo.ghAccount ? { ghAccount: repo.ghAccount } : {}
}
