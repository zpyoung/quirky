import type { Invocation, ProjectCatalog } from '@quirky/plugin-sdk'
import type { ResourceContext } from './approved-projects'
import { placesIn } from './association-target'
import { isFile, referenceTo } from './file-reference-state'
import { manifestOf, trustedScopeOf } from './agent-manifest'
import { INVESTIGATOR } from './investigation-agent'
import type { Stores } from './project-stores'
import { isScopeDenied } from './record-provider'
import { ReferenceRefusal } from './reference-refusal'
import type { ResourceEntry } from './resource-entry'
import { assumedHealth, fileHealth, type Health } from './source-health'
import { WORKSTREAM_ROUTES } from './start-dispatch'
import type { FrozenHealth, SessionStart, StartPayload, StartTarget } from './start-draft'

type Read = Pick<Stores, 'resources' | 'health' | 'inputs' | 'agentPolicies'> & {
  catalog: ProjectCatalog
  caller: Invocation
}
/** Opens the store for a moment, after checking the grant again. */
export type ReadStore = <R>(work: (call: Read) => R) => Promise<R>

type Place = { projectKey: string; workspaceId: string | null }
export type Look = {
  /** Null when the work gets a folder of its own. */
  workspace: Health['state'] | null
  /** Each file as it is where the agent would read it. */
  files: Map<string, FrozenHealth>
}

/** Every failure to answer is the same to the user. Losing access is not, so it still ends the call. */
export async function answerOf<T>(asked: Promise<T>): Promise<T> {
  try {
    return await asked
  } catch (error) {
    if (isScopeDenied(error)) {
      throw error
    }
    throw new ReferenceRefusal('start_unavailable')
  }
}

export const placesToStart = (catalog: ProjectCatalog, projectKey: string) =>
  placesIn(catalog, projectKey).filter(({ kind }) => kind === 'folder' || kind === 'worktree')

/** What the user calls the checkout or folder, or null once the project no longer has it. */
export const placeNameOf = (catalog: ProjectCatalog, projectKey: string, id: string | null) =>
  placesToStart(catalog, projectKey).find((place) => place.id === id)?.name ?? null

/** Why an agent can't be given this one, or null when it can. */
export function refusalFor(
  { source, visibility }: Pick<ResourceEntry, 'source' | 'visibility'>,
  target: StartTarget,
  workspaceId: string | null
): 'people_only' | 'start_unavailable' | 'other_workspace' | null {
  if (visibility !== 'agents') {
    return 'people_only'
  }
  if (source.kind === 'external-item') {
    return 'start_unavailable'
  }
  return source.kind === 'workspace-path' &&
    (target === 'workstream' || workspaceId === null || source.workspaceKey !== workspaceId)
    ? 'other_workspace'
    : null
}

const frozen = ({ state, reason, observedRevision }: Health): FrozenHealth => ({
  state,
  reason,
  observedRevision
})

/** Looks at each file where the agent would, because another checkout can hold another version. */
export async function lookAt(
  { fileReferences }: ResourceContext,
  { projectKey, workspaceId }: Place,
  entries: ResourceEntry[]
): Promise<Look> {
  const asked = entries.flatMap(({ id, source }) => {
    if (!isFile(source) || source.kind === 'external-item') {
      return []
    }
    const reference = referenceTo(
      workspaceId === null
        ? source
        : { ...source, kind: 'workspace-path', workspaceKey: workspaceId }
    )
    return reference ? [{ id, reference }] : []
  })
  const root =
    workspaceId === null ? [] : [{ place: { kind: 'workspace' as const, workspaceId, path: '.' } }]
  const references = [...root, ...asked.map(({ reference }) => reference)]
  const { results } =
    references.length === 0
      ? { results: [] }
      : await answerOf(fileReferences.inspect({ projectKey, references }))
  const health = references.map((_reference, index) => {
    const result = results[index]
    if (!result) {
      throw new ReferenceRefusal('start_unavailable')
    }
    return fileHealth(result, false)
  })
  return {
    workspace: root.length > 0 ? health[0]!.state : null,
    files: new Map(asked.map(({ id }, index) => [id, frozen(health[root.length + index]!)]))
  }
}

const isHere = ({ state, reason }: FrozenHealth) =>
  !['missing', 'inaccessible', 'offline'].includes(state) && reason !== 'unsupported'

/** Refuses a place or a file that an agent couldn't open now. */
export function requireReachable({ workspace, files }: Look): void {
  if (workspace !== null && workspace !== 'current') {
    throw new ReferenceRefusal('start_unavailable')
  }
  if (![...files.values()].every(isHere)) {
    throw new ReferenceRefusal('file_unavailable')
  }
}

/** What is frozen with each resource: the file as the agent finds it, or the last check. */
export function healthOfEach(
  call: Pick<Read, 'health' | 'caller'>,
  entries: ResourceEntry[],
  { files }: Look
): Map<string, FrozenHealth> {
  const stored = call.health.of(entries.map(({ id }) => id))
  return new Map(
    entries.map((entry) => [
      entry.id,
      files.get(entry.id) ?? frozen(stored.get(entry.id) ?? assumedHealth(entry))
    ])
  )
}

type Agent = Awaited<ReturnType<ResourceContext['sessions']['agents']>>['agents'][number]

/** How the target starts this agent, or null when this host can't start it that way. */
export function startOf({ id, starts = [] }: Agent, target: StartTarget): SessionStart | null {
  const inTerminal = starts.filter(({ surface }) => surface === 'terminal')
  switch (target) {
    case 'task':
      return starts.find(({ surface }) => surface === 'chat') ?? inTerminal[0] ?? null
    case 'investigation':
      return id === INVESTIGATOR
        ? (inTerminal.find(({ permissionMode }) => permissionMode === 'plan') ?? null)
        : null
    case 'workstream':
      return inTerminal[0] ?? null
    case 'loop':
      return null
  }
}
export const agentsIn = async (
  { sessions }: ResourceContext,
  { projectKey, workspaceId }: Place
): Promise<Agent[]> =>
  (
    await answerOf(
      sessions.agents({ projectKey, ...(workspaceId === null ? {} : { workspaceId }) })
    )
  ).agents

/** Why Workstreams can't take this work, or null when it can. */
export async function workstreamsRefusal(
  { availability }: ResourceContext,
  projectKey: string
): Promise<'not_enabled' | 'incompatible' | 'not_granted' | 'no_answer' | null> {
  for (const route of WORKSTREAM_ROUTES) {
    try {
      const answer = await availability.check({ ...route, projectKey })
      if (!answer.available) {
        return answer.reason
      }
    } catch (error) {
      return isScopeDenied(error) ? 'not_granted' : 'no_answer'
    }
  }
  return null
}

async function isOffered(context: ResourceContext, payload: StartPayload): Promise<boolean> {
  const { projectKey, target, workspace, agent: id, surface, permissionMode } = payload
  if (target === 'loop') {
    return true
  }
  if (target === 'workstream') {
    const refusal = await workstreamsRefusal(context, projectKey)
    if (refusal === 'no_answer') {
      throw new ReferenceRefusal('start_unavailable')
    }
    if (refusal) {
      return false
    }
  }
  const agents = await agentsIn(context, { projectKey, workspaceId: workspace?.id ?? null })
  return agents.some(
    (agent) =>
      agent.id === id &&
      agent.starts?.some(
        (start) => start.surface === surface && start.permissionMode === permissionMode
      )
  )
}

/** Asks the host about everything that was reviewed. Null when something is no longer the same. */
export async function lookAgain(
  context: ResourceContext,
  payload: StartPayload,
  readStore: ReadStore
): Promise<Look | null> {
  const found = await readStore(({ resources }) =>
    payload.resources.map(({ id }) => resources.find(id))
  )
  const entries = found.filter((entry) => entry !== null)
  if (entries.length < found.length || !(await isOffered(context, payload))) {
    return null
  }
  const { projectKey, workspace } = payload
  const look = await lookAt(context, { projectKey, workspaceId: workspace?.id ?? null }, entries)
  if ([look.workspace, ...[...look.files.values()].map(({ state }) => state)].includes('offline')) {
    throw new ReferenceRefusal('start_unavailable')
  }
  return look
}

export const withdrawalsOf = ({ withdrawals }: ProjectCatalog, projectKey: string): number =>
  withdrawals?.[projectKey] ?? 0

/** Policy as reviewed must still be policy as resolved, evidence copy included. A draft from
 * before policies applies only while nothing but the old sharing decides, so making a
 * resource human-only afterwards ends it instead of sending what was previewed. */
function policyStillReviewed(
  reviewed: StartPayload['resources'][number],
  item:
    | {
        policy: string
        basis: string
        handle: string | null
        disposition: string
        evidence: { id: string; revision: string; digest: string } | null
      }
    | undefined
): boolean {
  if (!item || item.disposition === 'excluded' || item.disposition === 'unresolved') {
    return false
  }
  if (reviewed.policy === undefined) {
    return (
      item.basis === 'visibility-agents' &&
      (reviewed.includedText === null || item.disposition === 'delivered')
    )
  }
  if (item.policy !== reviewed.policy || item.handle !== reviewed.handle) {
    return false
  }
  if (!reviewed.evidence) {
    return true
  }
  return (
    item.evidence?.id === reviewed.evidence.id &&
    item.evidence?.revision === reviewed.evidence.revision &&
    item.evidence?.digest === reviewed.evidence.digest
  )
}

/** Compares what is saved now with what was reviewed. */
export function isAsReviewed(call: Read, payload: StartPayload, look: Look): boolean {
  const { target, projectKey, workspace, resources } = payload
  if (withdrawalsOf(call.catalog, projectKey) !== payload.withdrawals) {
    return false
  }
  if (
    workspace &&
    (look.workspace !== 'current' ||
      !placesToStart(call.catalog, projectKey).some(({ id }) => id === workspace.id))
  ) {
    return false
  }
  const entries = resources.map(({ id }) => call.resources.find(id))
  const present = entries.filter((entry) => entry !== null)
  const health = healthOfEach(call, present, look)
  const manifestCtx = {
    inputs: call.inputs,
    agentPolicies: call.agentPolicies,
    catalog: call.catalog,
    projectKey
  }
  let scope: { taskId: string | null; branch: string | null }
  try {
    scope = trustedScopeOf(manifestCtx, workspace?.id ?? null, payload.taskId ?? null)
  } catch {
    // Scope that cannot be verified must not silently drop a stricter task or branch
    // policy: the confirmation is stale, never sent under wider rules.
    return false
  }
  const manifest =
    present.length === 0
      ? null
      : manifestOf(manifestCtx, present, {
          includeTextIds: new Set(
            resources.filter((one) => one.includedText !== null).map((one) => one.id)
          ),
          ...scope
        })
  const manifestById = new Map((manifest?.items ?? []).map((item) => [item.resourceId, item]))
  return resources.every((reviewed, index) => {
    const entry = entries[index]
    const now = health.get(reviewed.id)
    return (
      entry !== null &&
      entry !== undefined &&
      now !== undefined &&
      entry.revision === reviewed.revision &&
      entry.binding.revision === reviewed.bindingRevision &&
      refusalFor(entry, target, workspace?.id ?? null) === null &&
      policyStillReviewed(reviewed, manifestById.get(reviewed.id)) &&
      now.state === reviewed.health.state &&
      now.reason === reviewed.health.reason &&
      now.observedRevision === reviewed.health.observedRevision
    )
  })
}
