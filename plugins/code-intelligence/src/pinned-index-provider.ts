import { z } from 'zod'
import { EXTRACTOR_VERSION } from './extraction/module-facts'
import { grantedIndex, projectOf, questionOf, type OpenIndex } from './flow-provider'
import type { IndexContext } from './refresh/index-context'
import { partitionKey, type IndexRequest } from './refresh/index-request'
import { indexView, relativePath } from './refresh/index-view'
import type { RefreshProgress } from './refresh/index-refresh'
import type { RefreshResult } from './refresh/refresh-sessions'
import { INDEX_SCHEMA_VERSION } from './store/index-db'
import type { GenerationRecord } from './store/index-generation'

/** Both sides of a few comparisons. Turns make new ones all day, and the explorer needs the room. */
const PINNED_PER_WORKSPACE = 8

const pinnedInput = z.strictObject({
  /** The same ID goes on with the same build. */
  operationId: z.string().min(1).max(128),
  workspaceId: indexView.workspaceId,
  /** A tree the host pinned. It means nothing outside this project and workspace. */
  pin: z.string().regex(/^[a-f0-9]{64}$/),
  within: relativePath.optional(),
  /** Stops the build this operation started. */
  cancel: z.literal(true).optional()
})

const savedInput = z.strictObject({ workspaceId: indexView.workspaceId })

type ReadyIndex = {
  generationId: string
  complete: boolean
  publishedAt: number
}

export type PinnedIndexResult =
  | ({ status: 'ready' } & ReadyIndex)
  | ({ status: 'building' } & RefreshProgress)
  | { status: 'cancelled' }
  | Extract<RefreshResult, { status: 'unavailable' }>

function ready({ id, coverage, publishedAt }: GenerationRecord): ReadyIndex {
  return { generationId: id, complete: coverage.complete, publishedAt }
}

/** Parses first, so an invalid request opens nothing and learns nothing. */
async function scoped<Input extends { workspaceId: string }>(
  schema: z.ZodType<Input>,
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
) {
  projectOf(context)
  const input = schema.safeParse(raw)
  if (!input.success) {
    throw new Error('invalid_argument')
  }
  const granted = await grantedIndex(context, open)
  const { projectKey, index } = questionOf(context, granted)
  await index.confirm(input.data.workspaceId)
  return { input: input.data, projectKey, ...granted }
}

/** Indexes a tree the host pinned, a part in each call, or answers with the index it already has. */
export async function providePinnedIndex(
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
): Promise<PinnedIndexResult> {
  const { input, projectKey, store, sessions } = await scoped(pinnedInput, context, raw, open)
  const { operationId, workspaceId, pin, within, cancel } = input
  if (cancel) {
    await sessions.cancel(context, projectKey, operationId)
    return { status: 'cancelled' }
  }
  const request: IndexRequest = {
    projectKey,
    workspaceId,
    tree: 'pinned',
    pin,
    ...(within === undefined ? {} : { within }),
    overlays: []
  }
  const key = partitionKey(request)
  const known = store.published(key)?.record
  // A pinned tree never changes, so only a newer analyzer can make its index out of date.
  if (
    known?.extractorVersion === EXTRACTOR_VERSION &&
    known.schemaVersion === INDEX_SCHEMA_VERSION
  ) {
    return { status: 'ready', ...ready(known) }
  }
  await sessions.endIdle(context)
  const result = await sessions.advance(context, request, operationId)
  if (result.status === 'ready') {
    store.keepPinned(key, PINNED_PER_WORKSPACE)
    return { status: 'ready', ...ready(result.generation) }
  }
  if (result.status === 'building') {
    const { phase, done, total } = result
    return { status: 'building', phase, done, total }
  }
  return result
}

/**
 * The two indexes a workspace without revisions can have: the one an agent made from the earlier
 * texts of its files, and the one of its saved files. It builds neither and claims nothing about when
 * the texts are from.
 */
export async function provideSavedIndexes(
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
): Promise<{ baseline: ReadyIndex | null; current: ReadyIndex | null }> {
  const { input, projectKey, store } = await scoped(savedInput, context, raw, open)
  const saved = (withBuffers: boolean) => {
    const found = store.published(
      partitionKey(
        { projectKey, workspaceId: input.workspaceId, tree: 'working', overlays: [] },
        withBuffers
      )
    )
    return found && ready(found.record)
  }
  return { baseline: saved(true), current: saved(false) }
}
