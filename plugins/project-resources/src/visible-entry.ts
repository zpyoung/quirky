import type { Invocation } from '@quirky/plugin-sdk'
import type { ResourceEntry } from './resource-entry'

/** A worktree key holds its absolute path and a handle opens a file, so both stay on the desktop. */
export function visibleTo(caller: Invocation, entry: ResourceEntry): ResourceEntry {
  if (caller.kind === 'desktop') {
    return entry
  }
  if (entry.source.kind === 'workspace-path') {
    const { workspaceKey: _hostPath, ...source } = entry.source
    return { ...entry, source }
  }
  if (entry.source.kind === 'external-item') {
    const { handle: _handle, ...source } = entry.source
    return { ...entry, source }
  }
  return entry
}
