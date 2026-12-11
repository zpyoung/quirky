import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { writeFileAtomically } from '../codex-accounts/fs-utils'
import { readClaudeProfileObject } from './claude-profile-paths'
import { lstatIfPresent } from './claude-profile-prompt-history'
import {
  ClaudeProfileSurfaceError,
  type ClaudeProfileSurfaceOutcome
} from './claude-profile-report'

const PRIVATE_CLAUDE_SETTINGS = {
  env: true,
  apiKeyHelper: true,
  awsCredentialExport: true,
  awsAuthRefresh: true,
  gcpAuthRefresh: true
}

export function syncClaudeProfileSettings(
  source: string,
  target: string,
  baselinePath: string
): ClaudeProfileSurfaceOutcome {
  if (lstatIfPresent(target)?.isSymbolicLink() || lstatIfPresent(baselinePath)?.isSymbolicLink()) {
    return 'user-owned'
  }
  const input = readClaudeProfileObject(source)
  const current = readClaudeProfileObject(target)
  const baseline = readClaudeProfileObject(baselinePath)
  if (
    input.kind === 'unavailable' ||
    current.kind === 'unavailable' ||
    baseline.kind === 'unavailable'
  ) {
    throw new ClaudeProfileSurfaceError('unreadable', 'Claude profile settings could not be read')
  }
  if (input.kind === 'absent' && current.kind === 'absent' && baseline.kind === 'absent') {
    return 'absent'
  }
  const defaults = input.kind === 'present' ? input.value : {}
  const currentValues = current.kind === 'present' ? current.value : {}
  const previous = baseline.kind === 'present' ? baseline.value : {}
  // The baseline stores digests so existing copies can be reconciled without storing values twice.
  const next = new Map(Object.entries(currentValues))
  const digests = new Map<string, string>()
  for (const [key, value] of Object.entries(defaults)) {
    if (Object.hasOwn(PRIVATE_CLAUDE_SETTINGS, key)) {
      continue
    }
    const digest = createHash('sha256').update(JSON.stringify(value)).digest('hex')
    digests.set(key, digest)
    if (
      current.kind === 'absent' ||
      (digest !== previous[key] &&
        (baseline.kind === 'present' ||
          !next.has(key) ||
          (key !== 'model' && key !== 'effortLevel')))
    ) {
      next.set(key, value)
    }
  }
  for (const key of Object.keys(previous)) {
    if (!digests.has(key)) {
      // Leave local edits in place; remove only a private value still matching the old sync.
      if (
        Object.hasOwn(PRIVATE_CLAUDE_SETTINGS, key) &&
        (!Object.hasOwn(currentValues, key) ||
          createHash('sha256').update(JSON.stringify(currentValues[key])).digest('hex') !==
            previous[key])
      ) {
        continue
      }
      next.delete(key)
    }
  }
  const nextSettings = JSON.stringify(Object.fromEntries(next), null, 2)
  let outcome: ClaudeProfileSurfaceOutcome = 'unchanged'
  if (next.size === 0 && input.kind === 'absent' && current.kind === 'present') {
    rmSync(target)
    outcome = 'synced'
  } else if (nextSettings !== JSON.stringify(currentValues, null, 2)) {
    writeFileAtomically(target, `${nextSettings}\n`, { mode: 0o600 })
    outcome = 'synced'
  }
  const nextBaseline = JSON.stringify(Object.fromEntries(digests))
  if (nextBaseline !== JSON.stringify(previous)) {
    writeFileAtomically(baselinePath, `${nextBaseline}\n`, { mode: 0o600 })
  }
  return outcome
}
