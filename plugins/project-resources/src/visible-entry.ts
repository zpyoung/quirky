import type { Invocation } from '@quirky/plugin-sdk'
import type { ResourceEntry, ResourceSource } from './resource-entry'
import { assumedHealth, healthForReader } from './source-health'
import type { HealthStore } from './store/health-store'

/** A worktree key holds its absolute path and a handle opens a file, so both stay on the desktop. */
export function sourceFor(caller: Invocation, source: ResourceSource): ResourceSource {
  if (caller.kind === 'desktop') {
    return source
  }
  if (source.kind === 'workspace-path') {
    const { workspaceKey: _hostPath, ...visible } = source
    return visible
  }
  if ('handle' in source) {
    const { handle: _handle, ...visible } = source
    return visible
  }
  return source
}

export const visibleTo = (caller: Invocation, entry: ResourceEntry): ResourceEntry => ({
  ...entry,
  source: sourceFor(caller, entry.source)
})

/** What the last check found, without asking anyone again. */
export function healthOfEntries(
  { caller, health }: { caller: Invocation; health: HealthStore },
  entries: ResourceEntry[]
) {
  const stored = health.of(entries.map(({ id }) => id))
  return entries.map((entry) => {
    const known = stored.get(entry.id) ?? assumedHealth(entry)
    return { id: entry.id, ...(caller.kind === 'desktop' ? known : healthForReader(known)) }
  })
}
