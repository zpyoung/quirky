import { isFolderRepo } from '../../shared/repo-kind'
import type { RunApprovedWorktreeSetupResult } from '../../shared/worktree/create-types'
import type { Worktree } from '../../shared/worktree/types'
import { getDefaultTabsLaunch, getEffectiveHooksFromConfig } from '../effective-hook-config'
import { loadHooks } from '../hooks'
import {
  checkCreatedWorktreeSetupTrust,
  defaultTabsWithCommands
} from '../created-worktree-setup-trust'
import { createSetupRunnerScript, resolveSetupRunnerShell } from '../worktree-runner-script'
import { getLocalProjectWorktreeGitOptions } from '../project-runtime-git-options'
import type { RuntimeStore } from './runtime-store-contract'
import type { WorktreeTerminalProvisioningArgs } from './runtime-worktree-terminal-provisioning'

type ApprovedSetupRuntime = {
  showManagedWorktree: (selector: string) => Promise<Pick<Worktree, 'id' | 'repoId' | 'path'>>
  requireStore: () => Pick<RuntimeStore, 'getRepo' | 'getSettings'>
  provisionManagedWorktreeTerminals: (args: WorktreeTerminalProvisioningArgs) => Promise<unknown>
}

/**
 * Start setup and default-tab commands a create skipped, once the user approved this worktree's
 * own content. Re-hashes first, so only the approved bytes run.
 */
export async function runApprovedCreatedWorktreeSetup(
  runtime: ApprovedSetupRuntime,
  worktreeSelector: string,
  approvedSetupHash: string
): Promise<RunApprovedWorktreeSetupResult> {
  const worktree = await runtime.showManagedWorktree(worktreeSelector)
  const store = runtime.requireStore()
  const repo = store.getRepo(worktree.repoId)
  if (!repo || isFolderRepo(repo)) {
    return { status: 'not_configured' }
  }
  const yamlHooks = loadHooks(worktree.path)
  const mismatch = checkCreatedWorktreeSetupTrust(repo, yamlHooks, 'run', approvedSetupHash)
  if (mismatch) {
    return { status: 'mismatch', setupTrustMismatch: mismatch }
  }
  const setupScript = getEffectiveHooksFromConfig(repo, yamlHooks)?.scripts.setup
  const setup = setupScript
    ? createSetupRunnerScript(
        repo,
        worktree.path,
        setupScript,
        getLocalProjectWorktreeGitOptions(store, repo),
        resolveSetupRunnerShell(store.getSettings()),
        yamlHooks?.setupAgentStartupPolicy
      )
    : undefined
  // The create already opened the command-less default tabs.
  const defaultTabs = defaultTabsWithCommands(getDefaultTabsLaunch(yamlHooks, repo, 'run'))
  if (!setup && !defaultTabs) {
    return { status: 'not_configured' }
  }
  await runtime.provisionManagedWorktreeTerminals({
    worktreeSelector: `id:${worktree.id}`,
    worktreeId: worktree.id,
    worktreePath: worktree.path,
    ...(setup ? { setup } : {}),
    ...(defaultTabs ? { defaultTabs } : {}),
    hasStartupTerminal: true,
    setupCommandPlatform: 'posix'
  })
  return { status: 'started' }
}
