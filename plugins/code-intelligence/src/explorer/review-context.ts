import { withoutHostPaths } from '@quirky/plugin-sdk/paired-text'
import { z } from 'zod'
import { behaviorInput } from '../behavior/behavior-contract'
import { digestOf, digestSchema } from '../content-digest'
import { flowInput } from '../flow/flow-contract'
import { lookUp } from '../flow/pinned-index'
import { grantedIndex, projectOf, questionOf, type OpenIndex } from '../flow-provider'
import type { IndexContext } from '../refresh/index-context'
import { indexView } from '../refresh/index-view'
import type { IndexStore } from '../store/index-store'
import { capabilityQuery } from './capability-list'
import { explorerCommand, projectKey, unavailable } from './explorer-scope'
import { summaryOf } from './explorer-indexes'

const { workspaceId, tree, base, within } = indexView

/** What a turn, a review, a range or an owner points the explorer at. It holds no source text. */
const reviewContext = z.strictObject({
  kind: z.enum(['turn', 'review', 'range', 'owner']),
  /** The caller's own ID of the turn, review, range or owner. The panel shows no more than its kind. */
  subject: z.string().min(1).max(500),
  label: z.string().trim().min(1).max(200).optional(),
  index: z.union([
    z.strictObject({ generationId: digestSchema }),
    z.strictObject({ workspaceId, tree, base, within })
  ]),
  /** The index of the version before. With it, the panel starts with what behaves differently. */
  before: z.strictObject({ generationId: digestSchema }).optional(),
  /** The only files to compare, for two captures that can hold other edits. */
  paths: behaviorInput.shape.paths,
  /** The code to start from. Without any, the query says what to look for. */
  starts: z.array(flowInput.shape.start).max(50).default([]),
  /** A question someone, or a model, already put into this index's terms. */
  query: capabilityQuery.optional()
})

/** Keeps a context for a caller that opens the panel with the ID it gets back. */
export async function openContext(
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
): Promise<{ resourceId: string }> {
  const project = projectOf(context)
  const input = reviewContext.safeParse(raw)
  if (!input.success) {
    throw new Error('invalid_argument')
  }
  const granted = await grantedIndex(context, open)
  const { index } = input.data
  if ('workspaceId' in index) {
    await questionOf(context, granted).index.confirm(index.workspaceId)
  }
  const id = digestOf([project, input.data])
  granted.store.contexts.save(project, id, JSON.stringify(input.data), Date.now())
  return { resourceId: `context:${id}` }
}

/** A context as it was kept, or null when there is none for this project. */
export function storedContext(store: IndexStore, project: string, id: string) {
  return reviewContext.safeParse(store.contexts.read(project, id)).data ?? null
}

/** Reads a context again each time the panel is shown, because its index or its grant can be gone. */
export const readContext = explorerCommand(
  z.strictObject({ projectKey, contextId: digestSchema }),
  ({ caller, input, approval, index: { store } }) => {
    const stored = storedContext(store, input.projectKey, input.contextId)
    if (!stored) {
      return unavailable('context_unavailable')
    }
    const { kind, label = null, index, before, starts, query = null } = stored
    if ('workspaceId' in index && !approval.get(input.projectKey)?.has(index.workspaceId)) {
      return unavailable('context_unavailable')
    }
    const found = lookUp(store, input.projectKey, index)
    // One version can't stand in for the other, so losing either ends the comparison.
    if (before && (!found || !lookUp(store, input.projectKey, before))) {
      return unavailable('context_unavailable')
    }
    return {
      status: 'ok',
      kind,
      /** Whoever opened the context can have written a path in it. */
      label: label && caller.kind === 'paired-device' ? withoutHostPaths(label) : label,
      workspaceId:
        found?.record.source.workspaceId ?? ('workspaceId' in index ? index.workspaceId : null),
      /** What to build when there is no index. A base only comes from whoever asked for it. */
      tree: 'tree' in index && index.tree === 'head' ? 'head' : 'working',
      index: found ? summaryOf(found.record) : null,
      compares: before !== undefined,
      starts,
      query
    }
  }
)
