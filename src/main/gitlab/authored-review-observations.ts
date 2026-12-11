import { z } from 'zod'
import type { GlabExecOptions } from '../git/command-runner/glab-exec-file'
import {
  AUTHORED_REVIEW_MAX_PAGES,
  AUTHORED_REVIEW_PAGE_SIZE,
  isReviewHead,
  type AuthoredReview,
  type AuthoredReviewPage
} from '../source-control/authored-review-observation'
import { acquire, glabExecFileAsync, release, type ProjectRef } from './gl-utils'
import { derivePipelineStatus } from './mappers'
import { encodedProject } from './project-path-encoding'

const positiveId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const author = z.object({ id: positiveId })
const projectSchema = z.object({ id: positiveId, path_with_namespace: z.string() })
const pipeline = z.object({ sha: z.string().optional(), status: z.string().optional() }).nullish()
const mergeRequest = z.object({
  iid: positiveId,
  target_project_id: positiveId,
  author: author.nullable(),
  state: z.enum(['opened', 'closed', 'merged', 'locked']),
  draft: z.boolean().optional(),
  work_in_progress: z.boolean().optional(),
  sha: z.string().nullish(),
  detailed_merge_status: z.string().nullish(),
  has_conflicts: z.boolean().nullish(),
  head_pipeline: pipeline,
  pipeline
})

export async function readGitLabAuthoredReviewPage(
  project: ProjectRef,
  options: GlabExecOptions,
  cursor: string | null,
  signal: AbortSignal
): Promise<AuthoredReviewPage> {
  const page = cursor === null ? 1 : Number(cursor)
  const exec = { ...options, signal, idempotent: false, timeout: 8_000 }
  const get = async (path: string): Promise<unknown> =>
    JSON.parse((await glabExecFileAsync(['api', '--hostname', project.host, path], exec)).stdout)
  await acquire()
  try {
    const account = author.parse(await get('user'))
    const info = projectSchema.parse(await get(`projects/${encodedProject(project.path)}`))
    if (info.path_with_namespace !== project.path) {
      throw new Error('GitLab returned a different project')
    }
    const base = `projects/${info.id}/merge_requests`
    const rows = z
      .array(z.unknown())
      .max(AUTHORED_REVIEW_PAGE_SIZE)
      .parse(
        await get(
          `${base}?scope=created_by_me&author_id=${account.id}&page=${page}` +
            `&per_page=${AUTHORED_REVIEW_PAGE_SIZE}&order_by=updated_at&sort=desc`
        )
      )
    const sameProjectAndAuthor = (mr: z.infer<typeof mergeRequest>): boolean =>
      mr.target_project_id === info.id && mr.author?.id === account.id
    const reviews: AuthoredReview[] = []
    for (const raw of rows) {
      const listed = mergeRequest.safeParse(raw)
      if (!listed.success || !sameProjectAndAuthor(listed.data) || listed.data.state === 'locked') {
        continue
      }
      // The list omits pipelines. Use the detail endpoint only for open MRs and verify its identity again.
      const mr =
        listed.data.state === 'opened'
          ? mergeRequest.parse(await get(`${base}/${listed.data.iid}`))
          : listed.data
      if (mr.iid !== listed.data.iid || !sameProjectAndAuthor(mr) || mr.state === 'locked') {
        continue
      }
      const head = isReviewHead(mr.sha) ? mr.sha : null
      const currentPipeline = mr.head_pipeline ?? mr.pipeline
      const checks =
        currentPipeline?.sha === head ? derivePipelineStatus(currentPipeline?.status) : null
      reviews.push({
        number: mr.iid,
        state:
          mr.state === 'opened' ? ((mr.draft ?? mr.work_in_progress) ? 'draft' : 'open') : mr.state,
        head,
        checks: checks === 'success' ? 'green' : checks === 'failure' ? 'red' : null,
        conflict:
          mr.detailed_merge_status === 'conflict' || mr.has_conflicts === true
            ? true
            : mr.detailed_merge_status === 'mergeable'
              ? false
              : null,
        changesRequested: null
      })
    }
    if (reviews.length > 0 && author.parse(await get('user')).id !== account.id) {
      throw new Error('GitLab account changed during the review read')
    }
    return {
      provider: 'gitlab',
      host: project.host,
      project: project.path,
      projectId: String(info.id),
      accountId: String(account.id),
      reviews,
      next:
        rows.length === AUTHORED_REVIEW_PAGE_SIZE && page < AUTHORED_REVIEW_MAX_PAGES
          ? String(page + 1)
          : null
    }
  } finally {
    release()
  }
}
