import { THIS_HOST, partitionKey, type IndexRequest } from '../refresh/index-request'
import type { IndexStatus } from '../refresh/refresh-sessions'
import type { GenerationRecord } from '../store/index-generation'
import type { IndexStore } from '../store/index-store'
import type { FlowInput, FlowResult } from './flow-contract'

/** One generation a question reads, and where the store keeps its modules. */
export type PinnedIndex = NonNullable<ReturnType<IndexStore['generation']>>

export function lookUp(
  store: IndexStore,
  projectKey: string,
  index: FlowInput['index']
): PinnedIndex | null {
  if ('generationId' in index) {
    return store.generation(THIS_HOST, projectKey, index.generationId)
  }
  const { workspaceId, tree, base, within } = index
  return store.published(
    partitionKey({ projectKey, workspaceId, tree, base, within, overlays: [] })
  )
}

export function described({
  id,
  source,
  coverage
}: GenerationRecord): NonNullable<FlowResult['generation']> {
  return { id, source, complete: coverage.complete }
}

/** The request that would build an index again. Unsaved buffers are gone, so theirs is never current. */
export function requestOf(
  projectKey: string,
  { source, within, pin }: GenerationRecord
): IndexRequest {
  const { workspaceId, tree, baseCommit } = source
  return {
    projectKey,
    workspaceId,
    tree,
    ...(tree === 'base' && baseCommit ? { base: baseCommit } : {}),
    ...(pin ? { pin } : {}),
    ...(within === null ? {} : { within }),
    overlays: []
  }
}

/** Why a generation no longer describes its workspace, or null when it still does. */
export async function outdated(
  record: GenerationRecord,
  projectKey: string,
  status: (request: IndexRequest) => Promise<IndexStatus>
): Promise<{ status: 'stale' | 'unavailable'; reason: string } | null> {
  const now = await status(requestOf(projectKey, record))
  if (now.status === 'unavailable' || now.status === 'cancelled') {
    return {
      status: 'unavailable',
      reason: now.status === 'cancelled' ? 'cancelled' : now.reason
    }
  }
  return now.status === 'current' && now.generation.id === record.id
    ? null
    : { status: 'stale', reason: 'workspace_changed' }
}
