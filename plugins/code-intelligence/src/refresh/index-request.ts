import type { PartitionKey } from '../store/index-generation'

type Overlay = { relativePath: string; version: string; content: string }

/** One workspace seen one way. Two requests for the same view share a line of generations. */
export type IndexRequest = {
  projectKey: string
  workspaceId: string
  tree: 'working' | 'head' | 'base' | 'pinned'
  base?: string
  /** What the host calls a pinned tree. Only the host can make one. */
  pin?: string
  within?: string
  overlays: Overlay[]
}

/** The host answers every snapshot as `local`, whichever machine it runs on. */
export const THIS_HOST = 'local'

export function partitionKey(
  request: IndexRequest,
  withBuffers = request.overlays.length > 0
): PartitionKey {
  const { projectKey, workspaceId, tree, base, pin, within } = request
  return {
    hostId: THIS_HOST,
    projectKey,
    workspaceId,
    // An index with unsaved buffers must never take the place of the one for saved files.
    view: JSON.stringify([tree, base ?? pin ?? null, within ?? null, withBuffers])
  }
}
