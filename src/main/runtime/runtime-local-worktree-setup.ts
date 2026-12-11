import type {
  CreateWorktreeResult,
  SetupDecision,
  SetupTrustMismatch
} from '../../shared/worktree/create-types'
import type { Repo } from '../../shared/repo-types'
import type { WorktreePortBlock } from '../../shared/worktree/port-block-types'
import { loadHooks, runResolvedHook } from '../hooks'
import { createSetupRunnerScript, resolveSetupRunnerShell } from '../worktree-runner-script'
import {
  checkCreatedWorktreeSetupTrust,
  defaultTabsWithoutCommands
} from '../created-worktree-setup-trust'
import {
  getDefaultTabsLaunch,
  getEffectiveHooksFromConfig,
  shouldRunSetupForCreate
} from '../effective-hook-config'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { RuntimeStore } from './runtime-store-contract'
import type { PersistedTrustedQuirkyHooks } from '../../shared/quirky-yaml-hook-types'
import { sharedSetupIsApproved } from '../setup-hook-approval'

/** Why one place: the pre-add refusal and the post-add setup must read the same decision, or a
 *  create the first allowed could fail the second with the worktree already on disk. */
export function resolveRuntimeSetupDecision(
  request: Pick<RuntimeManagedWorktreeCreateArgs, 'runHooks' | 'setupDecision'>
): SetupDecision {
  return request.runHooks ? 'run' : (request.setupDecision ?? 'inherit')
}

export async function prepareRuntimeLocalWorktreeSetup(args: {
  request: RuntimeManagedWorktreeCreateArgs
  repo: Repo
  worktreePath: string
  settings: ReturnType<RuntimeStore['getSettings']>
  runtimeTarget: { wslDistro?: string } | undefined
  shouldUseSetupRunner: boolean
  warning?: string
  portBlock?: WorktreePortBlock | null
  trusted?: PersistedTrustedQuirkyHooks
}): Promise<{
  setup?: CreateWorktreeResult['setup']
  defaultTabs?: CreateWorktreeResult['defaultTabs']
  warning?: string
  effectiveDecision: SetupDecision
  setupTrustMismatch?: SetupTrustMismatch
  hookFound: boolean
  shouldRunSetup: boolean
  didStartInProcessSetupHook: boolean
}> {
  const { request, repo, worktreePath, settings } = args
  let warning = args.warning
  let setup: CreateWorktreeResult['setup']
  const yamlHooks = loadHooks(worktreePath)
  const hooks = getEffectiveHooksFromConfig(repo, yamlHooks)
  const requested = resolveRuntimeSetupDecision(request)
  const approvedSetupHash = request.unattendedWorkerSetup ? undefined : request.approvedSetupHash
  const setupTrustMismatch = checkCreatedWorktreeSetupTrust(
    repo,
    yamlHooks,
    requested,
    approvedSetupHash
  )
  const approved =
    !setupTrustMismatch &&
    (requested === 'skip' ||
      sharedSetupIsApproved({
        repo,
        yaml: yamlHooks,
        contentHash: approvedSetupHash,
        trusted: request.unattendedWorkerSetup ? undefined : args.trusted,
        explicit:
          !request.unattendedWorkerSetup &&
          (request.runHooks ||
            (request.cliProvenance?.kind === 'created-by-cli' && requested === 'run'))
      }))
  const effectiveDecision = approved ? requested : 'skip'
  if (!approved) {
    const skipped = 'Setup did not run: the checked-out quirky.yaml has unapproved commands.'
    warning = warning ? `${warning} ${skipped}` : skipped
  }
  let defaultTabs: CreateWorktreeResult['defaultTabs']
  try {
    const launch = getDefaultTabsLaunch(yamlHooks, repo, effectiveDecision)
    // Approving the branch's commands opens the command tabs later.
    defaultTabs =
      setupTrustMismatch || (request.unattendedWorkerSetup && !launch?.runCommands)
        ? defaultTabsWithoutCommands(launch)
        : launch
  } catch (error) {
    console.warn(`[hooks] default tab commands skipped for ${worktreePath}:`, error)
    defaultTabs = yamlHooks?.defaultTabs
      ? { tabs: yamlHooks.defaultTabs, runCommands: false }
      : undefined
    if (request.unattendedWorkerSetup) {
      defaultTabs = defaultTabsWithoutCommands(defaultTabs)
    }
  }
  let shouldRunSetup = false
  if (hooks?.scripts.setup) {
    try {
      shouldRunSetup = shouldRunSetupForCreate(repo, effectiveDecision)
    } catch {
      // Why: the new branch may add a setup hook the caller never decided on; the worktree exists,
      // so skip setup rather than fail the create, as the desktop create does. The skipped-hook
      // branch below logs and returns the warning.
    }
  }
  let didStartInProcessSetupHook = false
  if (shouldRunSetup && hooks?.scripts.setup) {
    if (args.shouldUseSetupRunner) {
      try {
        setup = createSetupRunnerScript(
          repo,
          worktreePath,
          hooks.scripts.setup,
          args.runtimeTarget,
          resolveSetupRunnerShell(settings),
          yamlHooks?.setupAgentStartupPolicy,
          args.portBlock
        )
      } catch (error) {
        console.error(`[hooks] Failed to prepare setup runner for ${worktreePath}:`, error)
      }
    } else {
      didStartInProcessSetupHook = true
      void runResolvedHook('setup', worktreePath, repo, hooks.scripts.setup, {
        portBlock: args.portBlock
      }).then((result) => {
        if (!result.success) {
          console.error(`[hooks] setup hook failed for ${worktreePath}:`, result.output)
        }
      })
    }
  } else if (hooks?.scripts.setup && effectiveDecision !== 'skip') {
    const skipped = `quirky.yaml setup hook skipped for ${worktreePath}; pass --setup run to run it.`
    warning = warning ? `${warning} Also ${skipped}` : skipped
    console.warn(`[hooks] ${skipped}`)
  }
  return {
    ...(setup ? { setup } : {}),
    ...(defaultTabs ? { defaultTabs } : {}),
    ...(warning ? { warning } : {}),
    effectiveDecision,
    ...(setupTrustMismatch ? { setupTrustMismatch } : {}),
    hookFound: Boolean(hooks?.scripts.setup),
    shouldRunSetup,
    didStartInProcessSetupHook
  }
}
