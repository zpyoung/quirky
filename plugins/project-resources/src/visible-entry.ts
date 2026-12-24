import type { Invocation } from '@quirky/plugin-sdk'
import type { ResourceEntry } from './resource-entry'

/** A worktree key holds its absolute path, so only the owning host's desktop app reads it. */
export function visibleTo(caller: Invocation, entry: ResourceEntry): ResourceEntry {
  if (caller.kind === 'desktop' || entry.source.kind !== 'workspace-path') {
    return entry
  }
  const { workspaceKey: _hostPath, ...source } = entry.source
  return { ...entry, source }
}
