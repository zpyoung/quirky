import { z } from 'zod'
import { digestOf, digestSchema } from '../content-digest'
import { flowInput } from '../flow/flow-contract'
import type { OpenIndex } from '../flow-provider'
import { approvalOf } from '../project-approval'
import type { IndexContext } from '../refresh/index-context'
import { partitionKey, THIS_HOST } from '../refresh/index-request'
import { indexView } from '../refresh/index-view'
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
  const [project, ...others] = context.invocation?.projectKeys ?? []
  if (project === undefined || others.length > 0) {
    throw new Error('scope_denied')
  }
  const input = reviewContext.safeParse(raw)
  if (!input.success) {
    throw new Error('invalid_argument')
  }
  const { store } = await open()
  const approval = approvalOf(await context.projects.catalog())
  store.purge(approval)
  const workspaces = approval.get(project)
  const { index } = input.data
  if (!workspaces || ('workspaceId' in index && !workspaces.has(index.workspaceId))) {
    throw new Error('scope_denied')
  }
  const id = digestOf([project, input.data])
  store.contexts.save(project, id, JSON.stringify(input.data), Date.now())
  return { resourceId: `context:${id}` }
}

/** Reads a context again each time the panel is shown, because its index or its grant can be gone. */
export const readContext = explorerCommand(
  z.strictObject({ projectKey, contextId: digestSchema }),
  ({ input, approval, index: { store } }) => {
    const stored = reviewContext.safeParse(store.contexts.read(input.projectKey, input.contextId))
    if (!stored.success) {
      return unavailable('context_unavailable')
    }
    const { kind, label = null, index, starts, query = null } = stored.data
    if ('workspaceId' in index && !approval.get(input.projectKey)?.has(index.workspaceId)) {
      return unavailable('context_unavailable')
    }
    const found =
      'generationId' in index
        ? store.generation(THIS_HOST, input.projectKey, index.generationId)
        : store.published(partitionKey({ ...index, projectKey: input.projectKey, overlays: [] }))
    return {
      status: 'ok',
      kind,
      label,
      workspaceId:
        found?.record.source.workspaceId ?? ('workspaceId' in index ? index.workspaceId : null),
      /** What to build when there is no index. A base only comes from whoever asked for it. */
      tree: 'tree' in index && index.tree === 'head' ? 'head' : 'working',
      index: found ? summaryOf(found.record) : null,
      starts,
      query
    }
  }
)
