import { z } from 'zod'
import type { GenerationRecord, PartitionKey } from '../store/index-generation'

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

const savedView = z.tuple([
  z.enum(['working', 'head', 'base', 'pinned']),
  z.string().nullable(),
  z.string().nullable(),
  z.boolean()
])

/**
 * The request that would build an index again. Its base is the key's, since a generation has only the
 * merge base. Unsaved buffers are gone, so theirs is never current.
 */
export function requestOf({ projectKey, workspaceId, view }: PartitionKey): IndexRequest {
  const [tree, from, within] = savedView.parse(JSON.parse(view))
  return {
    projectKey,
    workspaceId,
    tree,
    ...(from === null ? {} : tree === 'pinned' ? { pin: from } : { base: from }),
    ...(within === null ? {} : { within }),
    overlays: []
  }
}

/**
 * The request that reads the files an index was made from. It names the merge base itself, since the
 * commit that was asked for can lead somewhere else once HEAD has moved.
 */
export function sourceOf({ source, pin }: GenerationRecord): IndexRequest {
  const { projectKey, workspaceId, tree, baseCommit } = source
  return {
    projectKey,
    workspaceId,
    tree,
    ...(tree === 'base' && baseCommit ? { base: baseCommit } : {}),
    ...(pin ? { pin } : {}),
    overlays: []
  }
}
