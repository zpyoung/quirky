import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { uniqueWorkstreamSlug } from '../../shared/fork-workstreams/workstream-slug'
import type { TrackerRef, WorkstreamDocKind } from '../../shared/fork-workstreams/workstream-types'

/** Ticket text a brief is seeded from beyond the ref's own title. */
export type TrackerBriefDetails = {
  description?: string
  acceptanceCriteria?: string
  /** one `Label: value` line each, listed under the title */
  facts?: string[]
}

/** The `code` of a failed file operation, without asserting the thrown value's shape. */
export function fileErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return typeof error.code === 'string' ? error.code : undefined
  }
  return undefined
}

const DOC_FILE_NAMES: Record<WorkstreamDocKind, string> = {
  brief: 'brief.md',
  plan: 'plan.md',
  log: 'log.md'
}

/** Derived from the workspace directory setting, never from `~`, so an isolated profile stays isolated. */
export function workstreamsRootForWorkspaceDir(workspaceDir: string): string {
  return join(dirname(workspaceDir), 'workstreams')
}

export function workstreamDocPath(folderPath: string, doc: WorkstreamDocKind): string {
  return join(folderPath, DOC_FILE_NAMES[doc])
}

async function existingFolderNames(root: string): Promise<string[]> {
  try {
    return await readdir(root)
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') {
      return []
    }
    throw error
  }
}

/**
 * Creates the workstream's folder under the root. A slug already used by another record or by a
 * folder on disk gets `-2`, `-3`…; the directory is created without `recursive` so a concurrent
 * claim of the same name falls through to the next suffix instead of sharing the folder.
 */
export async function createWorkstreamFolder(args: {
  workspaceDir: string
  slug: string
  takenSlugs: ReadonlySet<string>
}): Promise<{ slug: string; folderPath: string }> {
  const root = workstreamsRootForWorkspaceDir(args.workspaceDir)
  await mkdir(root, { recursive: true })
  const taken = new Set([...args.takenSlugs, ...(await existingFolderNames(root))])
  for (;;) {
    const slug = uniqueWorkstreamSlug(args.slug, taken)
    const folderPath = join(root, slug)
    try {
      await mkdir(folderPath)
      return { slug, folderPath }
    } catch (error) {
      if (fileErrorCode(error) !== 'EEXIST') {
        throw error
      }
      taken.add(slug)
    }
  }
}

/** Chooses a folder name and path the way `createWorkstreamFolder` would, without making the folder. */
export async function planWorkstreamFolder(args: {
  workspaceDir: string
  slug: string
  takenSlugs: ReadonlySet<string>
}): Promise<{ slug: string; folderPath: string }> {
  const root = workstreamsRootForWorkspaceDir(args.workspaceDir)
  await mkdir(root, { recursive: true })
  const taken = new Set([...args.takenSlugs, ...(await existingFolderNames(root))])
  const slug = uniqueWorkstreamSlug(args.slug, taken)
  return { slug, folderPath: join(root, slug) }
}

/** Makes a folder chosen earlier, accepting one a crashed attempt already made. */
export async function ensureWorkstreamFolder(folderPath: string): Promise<void> {
  await mkdir(folderPath, { recursive: true })
}

function briefText(args: {
  name: string
  tracker: TrackerRef | null
  details: TrackerBriefDetails | null
}): string {
  const lines = [`# ${args.name}`, '']
  if (args.tracker) {
    const { key, url, title } = args.tracker
    lines.push(url ? `Ticket: ${key} (${url})` : `Ticket: ${key}`, '', `Title: ${title}`, '')
  }
  const facts = args.details?.facts ?? []
  if (facts.length > 0) {
    lines.push(...facts, '')
  }
  const description = args.details?.description?.trim()
  if (description) {
    lines.push('## Description', '', description, '')
  }
  const criteria = args.details?.acceptanceCriteria?.trim()
  if (criteria) {
    lines.push('## Acceptance criteria', '', criteria, '')
  }
  return `${lines.join('\n').trimEnd()}\n`
}

/** Writes the three docs; an existing file is left as the user or orchestrator wrote it. */
export async function seedWorkstreamDocs(args: {
  folderPath: string
  name: string
  tracker: TrackerRef | null
  details: TrackerBriefDetails | null
}): Promise<void> {
  const seeds: Record<WorkstreamDocKind, string> = {
    brief: briefText(args),
    plan: '# Plan\n\nThe orchestrator keeps the plan here.\n',
    log: '# Log\n\nAppend-only: one line per decision.\n'
  }
  for (const doc of ['brief', 'plan', 'log'] as const) {
    try {
      await writeFile(workstreamDocPath(args.folderPath, doc), seeds[doc], { flag: 'wx' })
    } catch (error) {
      if (fileErrorCode(error) !== 'EEXIST') {
        throw error
      }
    }
  }
}

export async function appendWorkstreamLog(
  folderPath: string,
  text: string,
  at: string
): Promise<void> {
  const line = text.replace(/\s*\n\s*/g, ' ').trim()
  await appendFile(workstreamDocPath(folderPath, 'log'), `- ${at} ${line}\n`)
}

/** The doc's text, or an empty string when the file is not there. */
export async function readWorkstreamDoc(
  folderPath: string,
  doc: WorkstreamDocKind
): Promise<string> {
  try {
    return await readFile(workstreamDocPath(folderPath, doc), 'utf8')
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') {
      return ''
    }
    throw error
  }
}
