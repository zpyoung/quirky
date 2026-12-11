import { createHash } from 'node:crypto'
import { resolveHookCommandSourcePolicy } from '../shared/hook-command-source-policy'
import { getSetupTrustContent } from '../shared/quirky-hook-setup-config'
import type { QuirkyHooks } from '../shared/quirky-yaml-hook-types'
import type { Repo } from '../shared/repo-types'
import type { PersistedUIState } from '../shared/persisted-ui-state-types'
import type { SetupDecision, SetupTrustMismatch } from '../shared/worktree/create-types'
import type { WorktreeDefaultTabsLaunch } from '../shared/worktree/launch-types'
import { shouldRunSetupForCreate } from './effective-hook-config'
import type { RuntimeStore } from './runtime/runtime-store-contract'

/** Same digest as the renderer's hashQuirkyHookScript, so host and prompt hashes compare. */
export function hashQuirkyHookTrustContent(content: string): string {
  return createHash('sha256').update(content.trim()).digest('hex')
}

const NO_SHARED_SETUP_APPROVAL = hashQuirkyHookTrustContent('')

/** Non-interactive create may reuse a saved, exact approval on the owning host. */
export function savedWorktreeSetupApproval(
  store: Pick<RuntimeStore, 'getRepos'> & {
    getUI?: () => Pick<PersistedUIState, 'trustedQuirkyHooks'>
  },
  repoId: string
): string {
  const grant = store.getUI?.().trustedQuirkyHooks?.[repoId]?.setup?.contentHash
  if (
    grant &&
    /^[a-f0-9]{64}$/.test(grant) &&
    store.getRepos().filter((repo) => repo.id === repoId).length === 1
  ) {
    return grant
  }
  return NO_SHARED_SETUP_APPROVAL
}

/**
 * Compare the created worktree's shared setup commands with what the client approved.
 * Undefined means run as decided: no approval was sent (older client), nothing shared would run, or it matches.
 */
export function checkCreatedWorktreeSetupTrust(
  repo: Repo,
  createdYamlHooks: QuirkyHooks | null,
  decision: SetupDecision | undefined,
  approvedSetupHash: string | undefined
): SetupTrustMismatch | undefined {
  if (approvedSetupHash === undefined) {
    return undefined
  }
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(repo.hookSettings?.scripts.setup?.trim())
  })
  const scriptContent = getSetupTrustContent(createdYamlHooks)
  if (policy === 'local-only' || !scriptContent || !wouldRunSetup(repo, decision)) {
    return undefined
  }
  const contentHash = hashQuirkyHookTrustContent(scriptContent)
  return contentHash === approvedSetupHash ? undefined : { contentHash, scriptContent }
}

function wouldRunSetup(repo: Repo, decision: SetupDecision | undefined): boolean {
  try {
    return shouldRunSetupForCreate(repo, decision)
  } catch {
    return false
  }
}

type DefaultTabsLaunch = WorktreeDefaultTabsLaunch | undefined

/** A skipped create opens only the command-less default tabs; an approved run adds the rest. */
export function defaultTabsWithoutCommands(defaultTabs: DefaultTabsLaunch): DefaultTabsLaunch {
  return filterDefaultTabs(defaultTabs, false)
}

export function defaultTabsWithCommands(defaultTabs: DefaultTabsLaunch): DefaultTabsLaunch {
  return filterDefaultTabs(defaultTabs, true)
}

function filterDefaultTabs(
  defaultTabs: DefaultTabsLaunch,
  withCommand: boolean
): DefaultTabsLaunch {
  const tabs = (defaultTabs?.tabs ?? []).filter(
    (tab) => Boolean(tab.command?.trim()) === withCommand
  )
  return defaultTabs && tabs.length > 0 ? { ...defaultTabs, tabs } : undefined
}
