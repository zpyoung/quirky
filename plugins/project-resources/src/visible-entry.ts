import type { Invocation } from '@quirky/plugin-sdk'
import { isFile } from './file-reference-state'
import type { ResourceEntry, ResourceSource } from './resource-entry'
import { assumedHealth, healthForReader } from './source-health'
import type { HealthStore } from './store/health-store'

/**
 * A worktree key holds its absolute path and a handle opens a file, so both stay on the desktop. So
 * does a digest, which would let a device check its guesses at a short secret.
 */
function sourceFor(caller: Invocation, source: ResourceSource) {
  if (caller.kind === 'desktop') {
    return source
  }
  if (source.kind === 'workspace-path' || source.kind === 'project-path') {
    const { workspaceKey: _hostPath, lines, ...visible } = { workspaceKey: null, ...source }
    return { ...visible, ...(lines ? { lines: { start: lines.start, end: lines.end } } : {}) }
  }
  if ('handle' in source) {
    const { handle: _handle, ...visible } = source
    return visible
  }
  return source
}

/** A binding with the source it was made for. */
export const bindingFor = <Binding extends ResourceEntry['binding']>(
  caller: Invocation,
  binding: Binding,
  source: ResourceSource
) => ({
  binding:
    caller.kind !== 'desktop' && isFile(source) ? { ...binding, sourceRevision: null } : binding,
  source: sourceFor(caller, source)
})

export const visibleTo = (caller: Invocation, entry: ResourceEntry) => ({
  ...entry,
  ...bindingFor(caller, entry.binding, entry.source)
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
