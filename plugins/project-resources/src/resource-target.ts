import type { ProjectCatalog } from '@quirky/plugin-sdk'
import { resourceIdentity } from '@quirky/plugin-sdk/live-resources'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { holdsCredential } from './address-credentials'
import { ReferenceRefusal } from './reference-refusal'
import { normalizeRelativePath } from './relative-path'
import { liveAddressSchema, OWNING_HOST, type ResourceSource } from './resource-entry'
import { readTrackerItem, TRACKER_PROVIDERS, type TrackerItem } from './tracker-item'
import { normalizeWebAddress } from './web-address'

const MAX_NAME_LENGTH = 200

export const resourceTargetSchema = z.discriminatedUnion('kind', [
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
  /** The same path in whichever checkout of the project is in use. */
  z.strictObject({ kind: z.literal('project-path'), path: z.string() }),
  /** A path in one exact worktree or folder. */
  z.strictObject({
    kind: z.literal('workspace-path'),
    workspaceKey: z.string().regex(/^(worktree|folder):./),
    path: z.string()
  })
])
export type ResourceTarget = z.infer<typeof resourceTargetSchema>

function belongsToScope(catalog: ProjectCatalog, projectKey: string, workspaceKey: string) {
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
      if (holdsCredential(address.key)) {
        throw new ReferenceRefusal('credentials_refused')
      }
      return { kind: 'live', identity: resourceIdentity(address), name: address.key, address }
    }
    case 'project-path': {
      const path = normalizeRelativePath(target.path)
      return {
        kind: 'project-path',
        identity: JSON.stringify(['project-path', path]),
        name: path.slice(-MAX_NAME_LENGTH),
        path
      }
    }
    case 'workspace-path': {
      if (!belongsToScope(catalog, projectKey, target.workspaceKey)) {
        throw new ReferenceRefusal('unknown_workspace')
      }
      const path = normalizeRelativePath(target.path)
      const workspace = createHash('sha256').update(target.workspaceKey).digest('hex')
      return {
        kind: 'workspace-path',
        identity: JSON.stringify(['workspace-path', workspace, path]),
        name: path.slice(-MAX_NAME_LENGTH),
        path,
        workspaceKey: target.workspaceKey
      }
    }
  }
}
