import { scenariosIn } from '@quirky/plugin-sdk/scenario-text'
import { z } from 'zod'
import { digestOf } from '../content-digest'
import { questionOf, type OpenIndex } from '../flow-provider'
import { pageOf } from '../flow/pinned-answer'
import { hostRefusal } from '../mapping/mapping-answer'
import type { IndexContext } from '../refresh/index-context'
import { indexView, relativePath } from '../refresh/index-view'
import { readWorkspaceFile, WorkspaceFileUnreadable } from '../refresh/workspace-file'
import { RefreshCancelled, RefreshStopped } from '../refresh/workspace-source'

const MAX_FILE_BYTES = 1024 * 1024
const PAGE_BYTES = 40 * 1024
const PAGE_ROWS = 25

/** How text becomes something that can be linked. Only the owner can approve it. */
const TO_APPROVE = 'quirky heimdall propose-requirements'

export const scenariosInput = z.strictObject({
  workspaceId: indexView.workspaceId,
  path: relativePath.regex(/\.(?:md|mdx|markdown)$/i, 'Only a Markdown file has scenarios'),
  cursor: z
    .string()
    .regex(/^[a-f0-9]{32}\.[a-f0-9]{32}$/)
    .optional()
})

function reasonOf(error: unknown): string {
  if (error instanceof WorkspaceFileUnreadable) {
    return error.reason === 'unavailable' ? 'file_unavailable' : error.reason
  }
  if (error instanceof RefreshStopped) {
    return error.reason
  }
  return error instanceof RefreshCancelled ? 'cancelled' : 'file_unavailable'
}

/**
 * Scenarios that one file of a workspace seems to hold. Finding one approves nothing, so none of them
 * has an ID that a link accepts, and nothing about them is kept.
 */
export async function listScenarios(
  context: IndexContext,
  open: OpenIndex,
  { workspaceId, path, cursor }: z.output<typeof scenariosInput>
): Promise<object> {
  const { projectKey, index } = questionOf(context, open)
  await index.confirm(workspaceId)
  let file: Awaited<ReturnType<typeof readWorkspaceFile>>
  try {
    file = await readWorkspaceFile(
      context,
      projectKey,
      workspaceId,
      { relativePath: path },
      MAX_FILE_BYTES
    )
  } catch (error) {
    const refusal = hostRefusal(error)
    if (refusal) {
      throw new Error(refusal)
    }
    return { status: 'unavailable', reason: reasonOf(error) }
  }
  await index.confirm(workspaceId)
  const page = digestOf([workspaceId, path, file.contentDigest])
  const [asked = page, last] = cursor?.split('.') ?? []
  if (asked !== page) {
    return { status: 'stale', reason: 'source_changed' }
  }
  const all = scenariosIn(file.text).map((scenario, at) => ({
    id: digestOf(at),
    row: { ...scenario, approval: 'none' as const }
  }))
  const from = last === undefined ? 0 : all.findIndex(({ id }) => id === last) + 1
  if (last !== undefined && from === 0) {
    return { status: 'stale', reason: 'source_changed' }
  }
  const shown = pageOf(all.slice(from, from + PAGE_ROWS), undefined, PAGE_BYTES)!.rows
  const end = from + shown.length
  return {
    status: 'ok',
    path,
    contentDigest: file.contentDigest,
    scenarios: shown.map(({ row }) => row),
    total: all.length,
    cursor: end < all.length ? `${page}.${shown.at(-1)!.id}` : null,
    toApprove: TO_APPROVE
  }
}
