import { z } from 'zod'
import { digestSchema } from '../content-digest'
import { requestOf } from '../flow/pinned-index'
import { approvalOf } from '../project-approval'
import { THIS_HOST } from '../refresh/index-request'
import { indexView, relativePath } from '../refresh/index-view'
import type { GenerationRecord } from '../store/index-generation'
import {
  explorerCommand,
  panelCaller,
  projectKey,
  requestId,
  unavailable,
  withGeneration,
  type ExplorerContext
} from './explorer-scope'
import { runningRequests } from './running-requests'

export type IndexSummary = {
  generationId: string
  workspaceId: string
  tree: 'working' | 'head' | 'base' | 'pinned'
  headCommit: string | null
  baseCommit: string | null
  within: string | null
  publishedAt: number
  complete: boolean
  files: number
}

export function summaryOf(record: GenerationRecord): IndexSummary {
  const { id, source, within, publishedAt, coverage } = record
  const { workspaceId, tree, headCommit, baseCommit } = source
  const { complete } = coverage
  const { files } = coverage.source
  return {
    generationId: id,
    workspaceId,
    tree,
    headCommit,
    baseCommit,
    within,
    publishedAt,
    complete,
    files
  }
}

/** The projects this caller can explore. It opens no index, so opening the panel stays cheap. */
export async function listProjects(context: ExplorerContext) {
  const { projectKeys } = panelCaller(context)
  const catalog = await context.projects.catalog()
  const approved = approvalOf(catalog)
  const scopes = [
    ...catalog.projects.map(({ id, displayName }) => ({
      key: `project:${id}`,
      label: displayName
    })),
    ...catalog.folders.map(({ id, name }) => ({ key: `folder:${id}`, label: name }))
  ]
  return {
    projects: scopes.filter(({ key }) => approved.has(key) && projectKeys.includes(key))
  }
}

export const listIndexes = explorerCommand(
  z.strictObject({
    projectKey,
    generationId: digestSchema.optional(),
    /** A slot can name anything, and that must not keep the panel from opening. */
    workspaceId: indexView.workspaceId.optional().catch(undefined)
  }),
  ({ input, approval, index }) => ({
    status: 'ok',
    /** Whether the index someone is looking at is still there. The list leaves some of them out. */
    kept:
      input.generationId === undefined ||
      index.store.generation(THIS_HOST, input.projectKey, input.generationId) !== null,
    /** The workspace someone came for, named as in the list below. */
    ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
    workspaces: [...(approval.get(input.projectKey) ?? [])],
    indexes: index.store.generationsOf(THIS_HOST, input.projectKey).map(summaryOf)
  })
)

/** Compares one index with the workspace. Only the open panel asks this, never the start of the app. */
export const checkIndex = explorerCommand(
  z.strictObject({ projectKey, generationId: digestSchema }),
  withGeneration(async ({ context, input, index }, { record }) => {
    const now = await index.sessions.status(context, requestOf(input.projectKey, record))
    if (now.status !== 'current' && now.status !== 'outdated') {
      return now.status === 'unavailable' ? now : unavailable(now.status)
    }
    return { status: now.generation.id === record.id ? now.status : 'outdated' }
  })
)

export const refreshIndex = explorerCommand(
  z.strictObject({
    projectKey,
    operationId: requestId,
    workspaceId: indexView.workspaceId,
    tree: z.enum(['working', 'head']),
    within: relativePath.optional()
  }),
  async ({ context, input, approval, index }) => {
    const { operationId, ...view } = input
    if (!approval.get(input.projectKey)?.has(input.workspaceId)) {
      throw new Error('scope_denied')
    }
    await index.sessions.endIdle(context)
    const result = await index.sessions.advance(context, { ...view, overlays: [] }, operationId)
    return result.status === 'ready'
      ? { status: 'ready', index: summaryOf(result.generation) }
      : result
  }
)

/** Stops a question or a refresh. The last published index stays. */
export const cancelRequest = explorerCommand(
  z.strictObject({ projectKey, target: requestId }),
  async ({ context, caller, input, index }) => {
    const { cancelled } = await index.sessions.cancel(context, input.projectKey, input.target)
    return { status: 'ok', cancelled: runningRequests.cancel(caller, input.target) || cancelled }
  }
)
