import { z } from 'zod'
import type { PartitionKey } from '../store/index-generation'

type Overlay = { relativePath: string; version: string; content: string }

/** One workspace seen one way. Two requests for the same view share a line of generations. */
export type IndexRequest = {
  projectKey: string
  workspaceId: string
  tree: 'working' | 'head' | 'base'
  base?: string
  within?: string
  overlays: Overlay[]
}

/** The host answers every snapshot as `local`, whichever machine it runs on. */
export const THIS_HOST = 'local'

export function partitionKey(request: IndexRequest): PartitionKey {
  const { projectKey, workspaceId, tree, base, within, overlays } = request
  return {
    hostId: THIS_HOST,
    projectKey,
    workspaceId,
    // An index with unsaved buffers must never take the place of the one for saved files.
    view: JSON.stringify([tree, base ?? null, within ?? null, overlays.length > 0])
  }
}

const savedView = z.tuple([
  z.enum(['working', 'head', 'base']),
  z.string().nullable(),
  z.string().nullable(),
  z.boolean()
])

/**
 * The request that would build an index again. Its base is the key's, since a generation has only the
 * merge base. Unsaved buffers are gone, so theirs is never current.
 */
export function requestOf({ projectKey, workspaceId, view }: PartitionKey): IndexRequest {
  const [tree, base, within] = savedView.parse(JSON.parse(view))
  return {
    projectKey,
    workspaceId,
    tree,
    ...(base === null ? {} : { base }),
    ...(within === null ? {} : { within }),
    overlays: []
  }
}
