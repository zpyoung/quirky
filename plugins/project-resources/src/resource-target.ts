import type { ProjectCatalog } from '@quirky/plugin-sdk'
import { resourceIdentity } from '@quirky/plugin-sdk/live-resources'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { ReferenceRefusal } from './reference-refusal'
import { normalizeRelativePath } from './relative-path'
import {
  fileItemSchema,
  liveAddressSchema,
  OWNING_HOST,
  savedLinesSchema,
  type ResourceEntry,
  type ResourceSource,
  type SavedLines
} from './resource-entry'
import { readTrackerItem, TRACKER_PROVIDERS, type TrackerItem } from './tracker-item'
import { refuseCredentials, snippetTextSchema } from './user-text'
import { normalizeWebAddress } from './web-address'

const MAX_NAME_LENGTH = 200
const MAX_SNIPPET_NAME_LENGTH = 80

const pathFields = {
  path: z.string(),
  /** What the user chose. Saving then checks that it is there, with any lines unchanged. */
  item: fileItemSchema.optional(),
  lines: savedLinesSchema.optional()
}
const targets = {
  /** The same path in whichever checkout of the project is in use. */
  projectPath: z.strictObject({ kind: z.literal('project-path'), ...pathFields }),
  /** A path in one exact worktree or folder. */
  workspacePath: z.strictObject({
    kind: z.literal('workspace-path'),
    workspaceKey: z.string().regex(/^(worktree|folder):./),
    ...pathFields
  }),
  /** Something outside the project, by the handle its host made when the user chose it. */
  externalItem: z.strictObject({
    kind: z.literal('external-item'),
    handle: z
      .string()
      .regex(/^[A-Za-z0-9_-]+$/)
      .max(8192),
    name: z.string().min(1).max(1024),
    item: fileItemSchema
  })
}
const linesNeedFile = (target: { kind: string; item?: string; lines?: SavedLines }) =>
  target.lines === undefined || target.item === 'file'

export const fileTargetSchema = z
  .discriminatedUnion('kind', [targets.projectPath, targets.workspacePath, targets.externalItem])
  .refine(linesNeedFile)
export type FileTarget = z.infer<typeof fileTargetSchema>

export const resourceTargetSchema = z
  .discriminatedUnion('kind', [
    /** Saved as a tracker item when the address is exactly one, otherwise as a link. */
    z.strictObject({ kind: z.literal('url'), url: z.string() }),
    /** Always the tracker item, whichever of its pages the address shows. */
    z.strictObject({
      kind: z.literal('tracker'),
      url: z.string(),
      provider: z.enum(TRACKER_PROVIDERS).optional()
    }),
    /** Only the address. What it shows is read from its provider each time. */
    z.strictObject({ kind: z.literal('live'), address: liveAddressSchema }),
    z.strictObject({ kind: z.literal('snippet'), text: snippetTextSchema }),
    targets.projectPath,
    targets.workspacePath,
    targets.externalItem
  ])
  .refine(linesNeedFile)
export type ResourceTarget = z.infer<typeof resourceTargetSchema>

export function belongsToScope(
  catalog: ProjectCatalog,
  projectKey: string,
  workspaceKey: string
): boolean {
  if (projectKey.startsWith('folder:')) {
    return workspaceKey === projectKey
  }
  const project = catalog.projects.find(({ id }) => `project:${id}` === projectKey)
  return catalog.worktrees.some(
    ({ id, repoId, projectId }) =>
      project !== undefined &&
      `worktree:${id}` === workspaceKey &&
      (projectId === null ? project.sourceRepoIds.includes(repoId) : projectId === project.id)
  )
}

function linkSource(url: URL): ResourceSource {
  const path = url.pathname === '/' ? '' : url.pathname
  return {
    kind: 'link',
    identity: JSON.stringify(['url', url.href]),
    name: `${url.host}${path}${url.search}${url.hash}`.slice(0, MAX_NAME_LENGTH),
    url: url.href
  }
}

function trackerSource(item: TrackerItem, url: string): ResourceSource {
  const { identity, provider, itemType } = item
  return {
    kind: 'tracker',
    identity,
    name: item.name.slice(0, MAX_NAME_LENGTH),
    url,
    provider,
    itemType
  }
}

type PathTarget = Extract<FileTarget, { path: string }>

/** The fields every saved path has. `place` is what tells it apart from the same path elsewhere. */
function pathSource(target: PathTarget, place: string[], root: string) {
  const { item, lines } = target
  const path = normalizeRelativePath(target.path)
  const range = lines && (lines.start === lines.end ? lines.start : `${lines.start}-${lines.end}`)
  return {
    identity: JSON.stringify([
      target.kind,
      ...place,
      path,
      ...(lines ? [lines.start, lines.end] : [])
    ]),
    name: `${path === '.' ? root : path}${range ? `:${range}` : ''}`.slice(-MAX_NAME_LENGTH),
    path,
    ...(item ? { item } : {}),
    ...(lines ? { lines } : {})
  }
}

/** The same resource with another path or other lines in its project or checkout. */
export function atPath(
  { source, scope: { projectKey } }: ResourceEntry,
  change: { path: string } | { lines: SavedLines | undefined },
  catalog: ProjectCatalog
): ResourceSource {
  if (!('path' in source)) {
    throw new ReferenceRefusal('invalid_argument')
  }
  const { path, item, lines } = { ...source, ...change }
  const target = { path, ...(item ? { item } : {}), ...(lines ? { lines } : {}) }
  if (source.kind === 'project-path') {
    return resolveTarget({ kind: 'project-path', ...target }, catalog, projectKey)
  }
  if (source.workspaceKey === undefined) {
    throw new ReferenceRefusal('unknown_workspace')
  }
  const { workspaceKey } = source
  return resolveTarget({ kind: 'workspace-path', workspaceKey, ...target }, catalog, projectKey)
}

type RecordFields = Omit<Extract<ResourceSource, { kind: 'record' }>, 'kind' | 'identity'>

export const recordSource = (record: RecordFields): ResourceSource => ({
  kind: 'record',
  identity: JSON.stringify(['record', record.pluginKey, record.recordType, record.recordId]),
  ...record
})

const scopeName = ({ projects, folders }: ProjectCatalog, projectKey: string) =>
  projects.find(({ id }) => `project:${id}` === projectKey)?.displayName ??
  folders.find(({ id }) => `folder:${id}` === projectKey)?.name ??
  '.'

export function resolveTarget(
  target: ResourceTarget,
  catalog: ProjectCatalog,
  projectKey: string
): ResourceSource {
  switch (target.kind) {
    case 'url': {
      const url = normalizeWebAddress(target.url)
      const item = url.search || url.hash ? null : readTrackerItem(url)
      return item?.whole ? trackerSource(item, url.href) : linkSource(url)
    }
    case 'tracker': {
      const item = readTrackerItem(normalizeWebAddress(target.url), target.provider)
      if (!item) {
        throw new ReferenceRefusal('unsupported_tracker')
      }
      return trackerSource(item, item.url)
    }
    case 'live': {
      const { address } = target
      if (address.projectKey !== projectKey || address.hostId !== OWNING_HOST) {
        throw new ReferenceRefusal('invalid_argument')
      }
      refuseCredentials(address.key)
      return { kind: 'live', identity: resourceIdentity(address), name: address.key, address }
    }
    case 'project-path':
      return {
        kind: 'project-path',
        ...pathSource(target, [], scopeName(catalog, projectKey))
      }
    case 'workspace-path': {
      const { workspaceKey } = target
      if (!belongsToScope(catalog, projectKey, workspaceKey)) {
        throw new ReferenceRefusal('unknown_workspace')
      }
      const workspace = createHash('sha256').update(workspaceKey).digest('hex')
      return {
        kind: 'workspace-path',
        ...pathSource(target, [workspace], scopeName(catalog, projectKey)),
        workspaceKey
      }
    }
    case 'external-item': {
      const { handle, name, item } = target
      refuseCredentials(name)
      return {
        kind: 'external-item',
        identity: JSON.stringify([
          'external-item',
          createHash('sha256').update(handle).digest('hex')
        ]),
        name: name.slice(-MAX_NAME_LENGTH),
        item,
        handle
      }
    }
    case 'snippet': {
      const { text } = target
      refuseCredentials(text)
      const firstLine = text.split('\n').find((line) => line.trim() !== '') ?? text
      return {
        kind: 'snippet',
        identity: JSON.stringify(['snippet', createHash('sha256').update(text).digest('hex')]),
        name: [...firstLine.trim()].slice(0, MAX_SNIPPET_NAME_LENGTH).join(''),
        text
      }
    }
  }
}
