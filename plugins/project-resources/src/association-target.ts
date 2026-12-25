import type { Invocation, ProjectCatalog } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { ResourceContext } from './approved-projects'
import {
  HOST_NAMESPACE,
  WORKSTREAMS,
  type Association,
  type AssociationTarget,
  type TargetKind
} from './association'
import { ReferenceRefusal } from './reference-refusal'
import { OWNING_HOST } from './resource-entry'
import { belongsToScope } from './resource-target'

const PAGE_SIZE = 100
const MAX_PAGES = 5

const workstreamSchema = z.object({
  hostId: z.string().min(1).max(256),
  id: z.string().min(1).max(256),
  name: z.string().trim().min(1),
  status: z.enum(['active', 'stopped', 'closing', 'archived']),
  /** When it last changed, in epoch milliseconds. Older providers never say. */
  updatedAt: z.number().nonnegative().optional()
})
export type Workstream = z.infer<typeof workstreamSchema>
const pageSchema = z.object({
  items: z.array(workstreamSchema).max(PAGE_SIZE),
  nextCursor: z.string().nullable()
})

/** `unavailable` says that its owner didn't answer, never that the target is gone. */
export type TargetState = Workstream['status'] | 'missing' | 'unavailable'

/** Null when Workstreams is off, too old, or not shared with this project. */
async function readWorkstreams(
  { requests }: ResourceContext,
  projectKey: string,
  input: Record<string, unknown>
): Promise<z.infer<typeof pageSchema> | null> {
  const request = { pluginKey: WORKSTREAMS, projectKey, name: 'workstreams.list', version: 1 }
  const answer = await requests.send({ ...request, input }).catch(() => null)
  const page = answer?.available ? pageSchema.safeParse(answer.result) : null
  return page?.success ? page.data : null
}

/** Those that aren't closed, or null when Workstreams didn't answer. */
export async function openWorkstreams(
  context: ResourceContext,
  projectKey: string
): Promise<{ items: Workstream[]; isComplete: boolean } | null> {
  const found: Workstream[] = []
  let cursor: string | null = null
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer: z.infer<typeof pageSchema> | null = await readWorkstreams(context, projectKey, {
      limit: PAGE_SIZE,
      ...(cursor ? { cursor } : {})
    })
    if (!answer) {
      return null
    }
    found.push(...answer.items.filter(isOpen))
    cursor = answer.nextCursor
    if (!cursor) {
      break
    }
  }
  return { items: found, isComplete: cursor === null }
}

const isOpen = ({ status }: Workstream) => status === 'active' || status === 'stopped'

/** Answers a refusal instead of throwing, so a retry can ignore it. */
export async function workstreamTarget(
  context: ResourceContext,
  projectKey: string,
  id: string
): Promise<AssociationTarget | ReferenceRefusal> {
  const answer = await readWorkstreams(context, projectKey, { ids: [id] })
  if (!answer) {
    return new ReferenceRefusal('target_unavailable')
  }
  const workstream = answer.items.find((item) => item.id === id)
  if (!workstream) {
    return new ReferenceRefusal('target_missing')
  }
  const { hostId, name } = workstream
  return isOpen(workstream)
    ? { hostId, namespace: WORKSTREAMS, kind: 'workstream', id, name }
    : new ReferenceRefusal('target_closed')
}

/** A worktree is called what its folder is called. */
const folderName = (worktreeId: string) =>
  worktreeId.split('/').findLast((part) => part !== '') ?? worktreeId

/** The whole project or folder, then each of its worktrees. Never anything of another project. */
export function placesIn(catalog: ProjectCatalog, projectKey: string): AssociationTarget[] {
  const place = (kind: TargetKind, id: string, name: string) => ({
    hostId: OWNING_HOST,
    namespace: HOST_NAMESPACE,
    kind,
    id,
    name
  })
  return [
    ...catalog.projects
      .filter(({ id }) => `project:${id}` === projectKey)
      .map(({ displayName }) => place('project', projectKey, displayName)),
    ...catalog.folders
      .filter(({ id }) => `folder:${id}` === projectKey)
      .map(({ name }) => place('folder', projectKey, name)),
    ...catalog.worktrees
      .map(({ id }) => ({ key: `worktree:${id}`, name: folderName(id) }))
      .filter(({ key }) => belongsToScope(catalog, projectKey, key))
      .map(({ key, name }) => place('worktree', key, name))
  ]
}

export function placeTarget(
  catalog: ProjectCatalog,
  projectKey: string,
  { kind, id }: { kind: TargetKind; id: string }
): AssociationTarget {
  const found = placesIn(catalog, projectKey).find(
    (place) => place.kind === kind && place.id === id
  )
  if (!found) {
    throw new ReferenceRefusal(kind === 'worktree' ? 'unknown_workspace' : 'other_project')
  }
  return found
}

/** What the owner of each target says about it now, in the same order. */
export async function describeTargets(
  context: ResourceContext,
  projectKey: string,
  associations: Association[],
  catalog: ProjectCatalog
): Promise<{ association: Association; state: TargetState }[]> {
  const ids = associations.flatMap(({ target }) =>
    target.kind === 'workstream' && target.id ? [target.id] : []
  )
  const answer =
    ids.length > 0 ? await readWorkstreams(context, projectKey, { ids: [...new Set(ids)] }) : null
  const statuses = new Map(answer?.items.map(({ id, status }) => [id, status]))
  const places = new Set(placesIn(catalog, projectKey).map(({ id }) => id))
  return associations.map((association) => {
    const id = association.target.id ?? ''
    if (association.target.kind !== 'workstream') {
      return { association, state: places.has(id) ? 'active' : 'missing' }
    }
    return { association, state: answer ? (statuses.get(id) ?? 'missing') : 'unavailable' }
  })
}

/** A worktree key holds its absolute path, so it stays on the desktop. */
export function associationFor(caller: Invocation, association: Association): Association {
  if (caller.kind === 'desktop' || association.target.kind !== 'worktree') {
    return association
  }
  const { id: _hostPath, ...target } = association.target
  return { ...association, target }
}
