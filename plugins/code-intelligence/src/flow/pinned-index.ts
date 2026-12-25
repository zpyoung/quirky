import { EXTRACTOR_VERSION } from '../extraction/module-facts'
import { THIS_HOST, partitionKey, requestOf, type IndexRequest } from '../refresh/index-request'
import type { IndexStatus } from '../refresh/refresh-sessions'
import { INDEX_SCHEMA_VERSION } from '../store/index-db'
import type { GenerationRecord } from '../store/index-generation'
import type { IndexStore, PublishedIndex } from '../store/index-store'
import type { FlowInput, FlowResult } from './flow-contract'

/** One generation a question reads, and where the store keeps its modules. */
export type PinnedIndex = PublishedIndex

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

/** The latest index of an earlier commit to compare one with, of the same workspace and folder. */
export function baselineOf(
  store: IndexStore,
  projectKey: string,
  { source: { tree, workspaceId }, within }: GenerationRecord
): GenerationRecord | undefined {
  return tree === 'base'
    ? undefined
    : store
        .generationsOf(THIS_HOST, projectKey)
        .find(
          ({ source, within: folder }) =>
            source.tree === 'base' && source.workspaceId === workspaceId && folder === within
        )
}

export function described({
  id,
  source,
  coverage
}: GenerationRecord): NonNullable<FlowResult['generation']> {
  return { id, source, complete: coverage.complete }
}

/** Whether this version of the analyzer made an index. No other can be compared with a new one. */
export function isOfThisAnalyzer({ extractorVersion, schemaVersion }: GenerationRecord): boolean {
  return extractorVersion === EXTRACTOR_VERSION && schemaVersion === INDEX_SCHEMA_VERSION
}

/**
 * Whether the store still holds what a question read. Two bases that HEAD left at one commit give
 * indexes with the same ID, so only the key says which of them this is.
 */
export function stillPublished(
  store: IndexStore,
  { key, partition, record }: PinnedIndex
): boolean {
  const now = store.published(key)
  return now?.partition === partition && now.record.id === record.id
}

/** Why a generation no longer describes its workspace, or null when it still does. */
export async function outdated(
  { key, record }: PinnedIndex,
  status: (request: IndexRequest) => Promise<IndexStatus>
): Promise<{ status: 'stale' | 'unavailable'; reason: string } | null> {
  const now = await status(requestOf(key))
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
