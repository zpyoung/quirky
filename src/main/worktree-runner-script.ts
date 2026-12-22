import { mkdirSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname } from 'node:path'
import { shouldWaitForSetupBeforeAgentStartup } from '../shared/setup-agent-startup-policy'
import { gitExecFileSync } from './git/runner'
import { getSetupRunnerEnvVars } from './setup-hook-env-vars'
import { buildPosixRunnerScript } from './setup-runner-script-text'
import type { Repo } from '../shared/repo-types'
import type { WorktreePortBlock } from '../shared/worktree/port-block-types'
import type { WorktreeSetupLaunch } from '../shared/worktree/launch-types'
import type { SetupAgentStartupPolicy } from '../shared/quirky-yaml-hook-types'

function getGitPath(cwd: string, relativePath: string): string {
  return gitExecFileSync(['rev-parse', '--git-path', relativePath], {
    cwd
  }).trim()
}

export function createSetupRunnerScript(
  repo: Repo,
  worktreePath: string,
  script: string,
  projectStartupPolicy?: SetupAgentStartupPolicy,
  portBlock?: WorktreePortBlock | null
): WorktreeSetupLaunch {
  return createWorktreeRunnerScript({
    repo,
    worktreePath,
    script,
    runnerBaseName: 'setup-runner',
    waitForAgentStartup: shouldWaitForSetupBeforeAgentStartup(
      repo.hookSettings?.setupAgentStartupPolicy,
      projectStartupPolicy
    ),
    portBlock
  })
}

export function createIssueCommandRunnerScript(
  repo: Repo,
  worktreePath: string,
  command: string
): WorktreeSetupLaunch {
  // Why: writing long commands into a runner script avoids the PTY line editor wrapping/truncating them.
  return createWorktreeRunnerScript({
    repo,
    worktreePath,
    script: command,
    runnerBaseName: 'issue-command-runner'
  })
}

function createWorktreeRunnerScript(args: {
  repo: Repo
  worktreePath: string
  script: string
  runnerBaseName: 'setup-runner' | 'issue-command-runner'
  waitForAgentStartup?: boolean
  portBlock?: WorktreePortBlock | null
}): WorktreeSetupLaunch {
  const { repo, worktreePath, script, runnerBaseName, waitForAgentStartup, portBlock } = args
  const envVars = getSetupRunnerEnvVars(repo, worktreePath, portBlock)
  // Why: linked worktrees use a `.git` file, so resolve the real per-worktree gitdir via git rev-parse --git-path.
  const runnerScriptPath = getGitPath(worktreePath, `quirky/${runnerBaseName}.sh`)

  mkdirSync(dirname(runnerScriptPath), { recursive: true })

  writeFileSync(runnerScriptPath, buildPosixRunnerScript(script), 'utf-8')
  chmodSync(runnerScriptPath, 0o755)

  return {
    runnerScriptPath,
    envVars,
    ...(waitForAgentStartup === true ? { waitForAgentStartup: true } : {})
  }
}
