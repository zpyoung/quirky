import { createHash } from 'node:crypto'
import { getRepoExecutionHostId } from '../shared/execution-host'
import { hashQuirkyHookTrustContent } from './created-worktree-setup-trust'
import { resolveHookCommandSourcePolicy } from '../shared/hook-command-source-policy'
import type { PersistedTrustedQuirkyHooks, QuirkyHooks } from '../shared/quirky-yaml-hook-types'
import type { Repo } from '../shared/repo-types'
import { getDefaultTabCommandTrustContent } from './effective-hook-config'

export function sharedSetupIsApproved(args: {
  repo: Repo
  yaml: QuirkyHooks | null
  contentHash?: string
  trusted?: PersistedTrustedQuirkyHooks
  explicit?: boolean
}): boolean {
  const { repo, yaml, contentHash, trusted, explicit } = args
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(repo.hookSettings?.scripts.setup?.trim())
  })
  if (explicit || policy === 'local-only') {
    return true
  }
  const contents = getDefaultTabCommandTrustContent(yaml)
  if (!contents) {
    return true
  }
  const grant = trusted?.[repo.id]
  return (
    Boolean(grant?.all) ||
    createHash('sha256').update(contents).digest('hex') ===
      (contentHash ?? grant?.setup?.contentHash)
  )
}

export function withRememberedAutomationSetupHash<T extends { hooks: QuirkyHooks | null }>(
  inspected: T,
  repo: Repo,
  trusted: PersistedTrustedQuirkyHooks | undefined
): T & { approvedAutomationSetupHash?: string } {
  const hashes = trusted?.[repo.id]?.automationSetupByHost?.[getRepoExecutionHostId(repo)]
  if (!Array.isArray(hashes) || hashes.length === 0) {
    return inspected
  }
  const hash = hashQuirkyHookTrustContent(getDefaultTabCommandTrustContent(inspected.hooks))
  return hashes.includes(hash) ? { ...inspected, approvedAutomationSetupHash: hash } : inspected
}

export function preserveAutomationSetupApprovals(
  current: PersistedTrustedQuirkyHooks | undefined,
  update: PersistedTrustedQuirkyHooks
): PersistedTrustedQuirkyHooks {
  const next: PersistedTrustedQuirkyHooks = Object.create(null)
  for (const [repoId, grant] of Object.entries(update)) {
    if (grant && typeof grant === 'object') {
      const { automationSetupByHost: _automationSetup, ...manualApproval } = grant
      next[repoId] = manualApproval
    }
  }
  for (const [repoId, grant] of Object.entries(current ?? {})) {
    if (grant?.automationSetupByHost) {
      next[repoId] = { ...next[repoId], automationSetupByHost: grant.automationSetupByHost }
    }
  }
  return next
}
