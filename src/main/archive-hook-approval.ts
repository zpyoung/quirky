import { createHash } from 'node:crypto'
import { resolveHookCommandSourcePolicy } from '../shared/hook-command-source-policy'
import type { Repo } from '../shared/repo-types'
import { getEffectiveHooksFromConfig } from './effective-hook-config'
import { loadHooks } from './hooks'

export function captureApprovedArchive(repo: Repo, approvedHash: string) {
  const yaml = loadHooks(repo.path)
  const command = getEffectiveHooksFromConfig(repo, yaml)?.scripts.archive
  const shared = yaml?.scripts.archive?.trim()
  const sourcePolicy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(repo.hookSettings?.scripts.archive?.trim())
  })
  return {
    command,
    approved:
      !shared ||
      sourcePolicy === 'local-only' ||
      createHash('sha256').update(shared).digest('hex') === approvedHash
  }
}

export function archiveCommandReview(script: string | undefined) {
  const command = script?.trim() || null
  return {
    script: command,
    hash: command ? createHash('sha256').update(command).digest('hex') : ''
  }
}
