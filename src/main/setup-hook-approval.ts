import { createHash } from 'node:crypto'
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
