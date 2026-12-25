import { createHash } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { WorkstreamsDb } from '../store/workstreams-db'
import { allocateMemberBranch, uniqueWorkstreamSlug } from './workstream-types'

const MAX_HOME_FOLDER_ATTEMPTS = 1000

type Workspaces = Context['workspaces']
type FolderRequest = Parameters<Workspaces['createFolder']>[0]
type FolderResult = Awaited<ReturnType<Workspaces['createFolder']>>
type WorktreeRequest = Parameters<Workspaces['createWorktree']>[0]
type WorktreeResult = Awaited<ReturnType<Workspaces['createWorktree']>>

const savedHomeSchema = z.object({
  slug: z.string(),
  folder: z.object({
    status: z.literal('created'),
    workspaceId: z.string(),
    hostId: z.string(),
    path: z.string(),
    createdFiles: z.array(z.string())
  })
})

/** Short because the host caps operation ids at 128 characters. */
function operationSuffix(params: unknown): string {
  return createHash('sha256').update(JSON.stringify(params)).digest('hex').slice(0, 8)
}

/** Creates the home folder under a free slug, or returns the one an interrupted attempt made. */
export async function createHomeFolder(
  db: WorkstreamsDb,
  workspaces: Workspaces,
  nowMs: () => number,
  input: Pick<FolderRequest, 'operationId' | 'projectKey' | 'seedFiles'> & {
    name: string
    takenSlugs: ReadonlySet<string>
  }
): Promise<{ slug: string; folder: FolderResult }> {
  const { operationId, projectKey, seedFiles } = input
  const receiptId = `workstream.home:${operationId}:${operationSuffix(seedFiles)}`
  const receipt = db.getReceipt(projectKey, receiptId)
  const saved = receipt && savedHomeSchema.parse(receipt.result)
  const taken = new Set(input.takenSlugs)
  let slug = saved?.slug ?? uniqueWorkstreamSlug(input.name, taken, nowMs)
  let folder = await workspaces.createFolder({
    operationId: `${operationId}:home`,
    projectKey,
    name: slug,
    seedFiles
  })
  if (saved && folder.status === 'refused' && folder.code === 'already_exists') {
    return saved
  }
  // the host keeps every project's home folders in one place, so another project can hold the name.
  for (
    let attempt = 2;
    folder.status === 'refused' &&
    folder.code === 'already_exists' &&
    attempt <= MAX_HOME_FOLDER_ATTEMPTS;
    attempt += 1
  ) {
    taken.add(slug)
    slug = uniqueWorkstreamSlug(input.name, taken, nowMs)
    folder = await workspaces.createFolder({
      operationId: `${operationId}:home:${attempt}`,
      projectKey,
      name: slug,
      seedFiles
    })
  }
  if (folder.status === 'created') {
    db.saveReceipt(projectKey, receiptId, 'workstream.home', { slug, folder }, nowMs())
  }
  return { slug, folder }
}

/** Creates one member worktree, taking the next branch name when the first is in use. */
export async function createMemberWorktree(
  workspaces: Workspaces,
  input: Omit<WorktreeRequest, 'branch'> & {
    branchPrefix: string
    slug: string
    usedBranches: Set<string>
  }
): Promise<WorktreeResult> {
  const { branchPrefix, slug, usedBranches, operationId, ...request } = input
  const create = (branch: string) =>
    workspaces.createWorktree({
      ...request,
      branch,
      // the host refuses an id reused for another repo or branch, and a retry can change either.
      operationId: `${operationId}:wt:${operationSuffix([request.repoId, branch, request.baseRef])}`
    })
  const branch = allocateMemberBranch(branchPrefix, slug, usedBranches)
  let result = await create(branch)
  if (result.status === 'refused' && result.code === 'branch_exists') {
    usedBranches.add(branch)
    result = await create(allocateMemberBranch(branchPrefix, slug, usedBranches))
  }
  if (result.status === 'created') {
    usedBranches.add(result.branch)
  }
  return result
}
