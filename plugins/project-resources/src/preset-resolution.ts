import type { Context } from '@quirky/plugin-sdk'
import { createHash } from 'node:crypto'
import { answerInTime } from './answer-in-time'
import type { ResourceContext } from './approved-projects'
import { referenceTo } from './file-reference-state'
import { liveBindingOf } from './live-binding'
import type { PresetNote, PresetOutcome, PresetReason } from './preset-outcome'
import type { Stores } from './project-stores'
import { isScopeDenied } from './record-provider'
import type { ResourceEntry, ResourceSource } from './resource-entry'
import { fileHealth, type Health } from './source-health'
import { agentsIn, startOf } from './start-checks'
import { isUnresolved } from './start-progress'
import type { PresetPlace, PresetSlot } from './store/preset-slot-store'
import type { StartRow } from './store/start-store'
import type { PresetStep } from './workspace-preset'

/** Leaves most of a command for what comes after. */
export const RESOLVE_MS = 10_000
const LIVE_READS = 4

/** One step with everything that is saved about it. */
export type SavedStep = {
  step: PresetStep
  /** Null for a terminal, for an agent and for a resource that was deleted. */
  entry: ResourceEntry | null
  sighting: string | null
  slot: PresetSlot | null
  start: StartRow | null
}
type Finding = { outcome: PresetOutcome; reason: PresetReason | null; notes: PresetNote[] }
export type ResolvedStep = Finding &
  Pick<SavedStep, 'step' | 'entry' | 'slot'> & {
    /** Null when the step has no tab, or nobody answered. */
    tab: TabState | null
    /** What its host calls the agent. Null for any other step and for an agent that isn't there. */
    agentName: string | null
  }
export type Resolution = {
  /** The first tab here would make Quirky skip the workspace's own ones. */
  neverOpened: boolean
  steps: ResolvedStep[]
}

export function savedSteps(
  {
    resources,
    bindings,
    presetSlots,
    starts
  }: Pick<Stores, 'resources' | 'bindings' | 'presetSlots' | 'starts'>,
  place: PresetPlace,
  steps: PresetStep[]
): SavedStep[] {
  const slots = presetSlots.of(place)
  return steps.map((step) => {
    const resourceId = step.kind === 'resource' ? step.resourceId : null
    const slot = slots.get(step.id) ?? null
    return {
      step,
      entry: resourceId === null ? null : resources.find(resourceId),
      sighting: resourceId === null ? null : bindings.sightingOf(resourceId),
      slot,
      start: slot?.startId ? starts.find(slot.startId) : null
    }
  })
}

type TabItem = Parameters<Context['workspaceTabs']['find']>[0]['items'][number]['item']
type TabState = Awaited<ReturnType<Context['workspaceTabs']['find']>>['items'][number]

/** The tab a resource opens as in this workspace, or null when it has none there. */
export function tabOf(
  { source }: Pick<ResourceEntry, 'source'>,
  sighting: string | null,
  workspaceId: string
): Extract<TabItem, { kind: 'file' | 'page' }> | null {
  switch (source.kind) {
    case 'link':
    case 'tracker':
      return { kind: 'page', url: source.url }
    case 'project-path':
    case 'workspace-path': {
      if (source.kind === 'workspace-path' && source.workspaceKey !== workspaceId) {
        return null
      }
      const place = { ...source, kind: 'workspace-path', workspaceKey: workspaceId } as const
      // Without an item, a folder that took the file's place would pass for it.
      const reference = referenceTo({ ...place, item: 'file' }, sighting)
      return reference && { kind: 'file', reference }
    }
    default:
      return null
  }
}

const found = (
  outcome: PresetOutcome,
  reason: PresetReason | null = null,
  notes: PresetNote[] = []
): Finding => ({ outcome, reason, notes })

/** Why a dashboard or a saved view can't be shown, by what its owner or the host answered. */
function liveFinding(reason: string): Finding {
  switch (reason) {
    case 'not_enabled':
    case 'not_provided':
    case 'wrong_host':
    case 'not_permitted':
      return found('skipped', 'provider_off')
    case 'unsupported_version':
    case 'unsupported_client':
      return found('skipped', 'unsupported')
    case 'missing':
      return found('missing', 'source_missing')
    case 'replaced':
      return found('missing', 'replaced')
    default:
      return found('skipped', 'no_answer')
  }
}

/** Reads it once to learn whether it can be shown. The panel reads it again to draw it. */
async function lookAtLive(
  { liveResources, resourceViews }: ResourceContext,
  projectKey: string,
  source: ResourceSource
): Promise<Finding> {
  const binding = liveBindingOf(source)
  if (binding?.kind === 'run') {
    const answer = await liveResources.open({ projectKey, resource: binding.resource })
    return answer.status === 'open' ? found('show') : liveFinding(answer.reason)
  }
  if (binding?.kind !== 'view' || source.kind !== 'record') {
    return found('skipped', 'unsupported')
  }
  const view = { pluginKey: source.pluginKey, viewId: source.recordId }
  const answer = await resourceViews.open({ projectKey, view })
  if (answer.status !== 'open') {
    return liveFinding(answer.reason)
  }
  const [first] = answer.sources
  // Without any source there is nothing to show but the names of what is missing.
  return first && answer.sources.every(({ state }) => state === 'unavailable')
    ? liveFinding(first.reason ?? '')
    : found('show')
}

type InTime = <T>(asked: () => Promise<T>) => Promise<T | null>

/** Null for what comes late or fails. Losing access isn't an answer, so it ends the call. */
const answersUntil =
  (end: number): InTime =>
  async (asked) => {
    const left = end - Date.now()
    if (left <= 0) {
      return null
    }
    try {
      return await answerInTime(asked(), left, null)
    } catch (error) {
      if (isScopeDenied(error)) {
        throw error
      }
      return null
    }
  }

async function lookAtEachLive(
  context: ResourceContext,
  projectKey: string,
  steps: SavedStep[],
  inTime: InTime
): Promise<Map<string, Finding>> {
  const queue = steps.flatMap(({ step, entry }) =>
    entry && ['live', 'record'].includes(entry.source.kind)
      ? [{ id: step.id, source: entry.source }]
      : []
  )
  const findings = new Map<string, Finding>()
  const readNext = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { id, source } = next
      const finding = await inTime(() => lookAtLive(context, projectKey, source))
      findings.set(id, finding ?? found('skipped', 'no_answer'))
    }
  }
  await Promise.all(Array.from({ length: LIVE_READS }, readNext))
  return findings
}

type Tab = { id: string; item: TabItem; operationId?: string }

/** The operation of a slot only counts while its resource still points to what was opened. */
function tabsOf(steps: SavedStep[], workspaceId: string): Tab[] {
  return steps.flatMap(({ step, entry, sighting, slot }) => {
    const item =
      step.kind === 'terminal'
        ? { kind: 'terminal' as const }
        : entry && tabOf(entry, sighting, workspaceId)
    if (!item) {
      return []
    }
    const isSame = slot?.bindingRevision === (entry?.binding.revision ?? null)
    return [
      {
        id: step.id,
        item,
        ...(isSame && slot?.operationId ? { operationId: slot.operationId } : {})
      }
    ]
  })
}

type Place = { projectKey: string; workspaceId: string }

async function findTabs(
  { workspaceTabs }: ResourceContext,
  place: Place,
  tabs: Tab[],
  inTime: InTime
) {
  const answer = await inTime(() =>
    workspaceTabs.find({ ...place, items: tabs.map(({ id: _step, ...item }) => item) })
  )
  return {
    neverOpened: answer?.neverOpened ?? false,
    states: tabs.map(({ id }, index) => [id, answer?.items[index] ?? null] as const)
  }
}

/** The workspace itself, and each file as it is there. */
async function inspectFiles(
  { fileReferences }: ResourceContext,
  { projectKey, workspaceId }: Place,
  tabs: Tab[],
  inTime: InTime
) {
  const files = tabs.flatMap(({ id, item }) =>
    item.kind === 'file' ? [{ id, reference: item.reference }] : []
  )
  const root = { place: { kind: 'workspace' as const, workspaceId, path: '.' } }
  const references = [root, ...files.map(({ reference }) => reference)]
  const answer = await inTime(() => fileReferences.inspect({ projectKey, references }))
  // A disk that hangs can hold up the answer about all of them.
  const healthAt = (index: number): Health =>
    fileHealth(answer?.results[index] ?? { state: 'offline' }, false)
  return {
    root: healthAt(0),
    files: new Map(files.map(({ id }, index) => [id, healthAt(index + 1)]))
  }
}

/** Null when the place or the file can be opened. */
function whyNot(health: Health | null): Finding | null {
  if (!health) {
    return found('skipped', 'no_answer')
  }
  const { state, reason } = health
  switch (state) {
    case 'missing':
      return found('missing', 'source_missing')
    case 'ambiguous':
      return found('missing', 'ambiguous')
    case 'offline':
      return found('skipped', 'offline')
    case 'inaccessible':
      return reason === 'remote' ? found('skipped', 'remote') : found('missing', 'source_missing')
    case 'changed':
      return reason === 'replaced' ? found('missing', 'replaced') : null
    case 'unknown':
      // It couldn't be compared, which doesn't keep it from opening.
      return reason === 'too_large' || reason === 'secret' ? null : found('skipped', 'unsupported')
    default:
      return null
  }
}

function tabFinding(tab: TabState | null, notes: PresetNote[]): Finding {
  if (tab?.state === 'open') {
    return found('reuse', null, [...notes, ...(tab.elsewhere ? ['elsewhere' as const] : [])])
  }
  if (tab?.reason === 'no_window') {
    return found('skipped', 'no_window')
  }
  return found('open', null, tab?.state === 'absent' ? notes : [...notes, 'unsure'])
}

type Session = 'open' | 'ended' | null

/** Only an agent that was started can have a session, and only its host knows how that is. */
async function inspectSessions(
  { sessions }: ResourceContext,
  projectKey: string,
  steps: SavedStep[],
  inTime: InTime
): Promise<Map<string, Session>> {
  const started = steps.flatMap(({ step, start }) =>
    start?.status === 'applied' && start.worker !== 'stopped' && start.reference
      ? [{ id: step.id, sessionId: start.reference }]
      : []
  )
  return new Map(
    await Promise.all(
      started.map(async ({ id, sessionId }) => {
        const answer = await inTime(() => sessions.inspect({ projectKey, sessionId }))
        const session: Session =
          !answer?.found || answer.state === 'missing'
            ? null
            : answer.state === 'ended' && !answer.asleep
              ? 'ended'
              : 'open'
        return [id, session] as const
      })
    )
  )
}

const UNRESOLVED_START = found('skipped', 'start_unresolved')

/** Null when a new shell can be offered. */
function earlierTerminal(slot: PresetSlot | null, tab: TabState | null): Finding | null {
  if (!slot) {
    return null
  }
  switch (tab?.state) {
    case 'open':
      return found('reuse')
    // Its pane is saved before its shell starts, so without one there is no shell.
    case 'closed':
    case 'absent':
      return null
    default:
      return UNRESOLVED_START
  }
}

/** Null when a new agent can be offered. */
function earlierAgent(start: StartRow | null, session: Session): Finding | null {
  if (!start) {
    return null
  }
  if (start.status !== 'applied') {
    return isUnresolved(start) ? UNRESOLVED_START : null
  }
  if (start.worker === 'stopped' || session === 'ended') {
    return null
  }
  return session === 'open' ? found('reuse') : UNRESOLVED_START
}

const agentNameOf = (step: PresetStep, agents: { id: string; label: string }[]): string | null =>
  step.kind === 'agent' ? (agents.find(({ id }) => id === step.agent)?.label ?? null) : null

/**
 * Says what opening each step would do now, on the host that has the workspace. It asks everyone at
 * once, saves nothing and opens nothing. One part that is late doesn't hold up the others.
 */
export async function resolveSteps(
  context: ResourceContext,
  place: Place,
  steps: SavedStep[]
): Promise<Resolution> {
  const { projectKey, workspaceId } = place
  const inTime = answersUntil(Date.now() + RESOLVE_MS)
  const tabs = tabsOf(steps, workspaceId)
  const isPage = ({ item }: Tab) => item.kind === 'page'
  const pages = tabs.filter(isPage)
  const wantsAgent = steps.some(({ step }) => step.kind === 'agent')
  // Apart from the rest, because only pages wait for a window.
  const [others, onPages, { root, files }, live, sessions, agents] = await Promise.all([
    findTabs(
      context,
      place,
      tabs.filter((tab) => !isPage(tab)),
      inTime
    ),
    pages.length > 0 ? findTabs(context, place, pages, inTime) : null,
    inspectFiles(context, place, tabs, inTime),
    lookAtEachLive(context, projectKey, steps, inTime),
    inspectSessions(context, projectKey, steps, inTime),
    wantsAgent ? inTime(() => agentsIn(context, place)) : null
  ])
  const states = new Map([...others.states, ...(onPages?.states ?? [])])

  const findingFor = ({ step, entry, slot, start }: SavedStep): Finding => {
    const tab = states.get(step.id) ?? null
    if (step.kind === 'terminal') {
      const offered = tab?.reason ? found('skipped', tab.reason) : found('permission')
      return earlierTerminal(slot, tab) ?? whyNot(root) ?? offered
    }
    if (step.kind === 'agent') {
      const earlier = earlierAgent(start, sessions.get(step.id) ?? null) ?? whyNot(root)
      if (earlier || !agents) {
        return earlier ?? found('skipped', 'no_answer')
      }
      return agents.some((agent) => agent.id === step.agent && startOf(agent, step.target))
        ? found('permission')
        : found('skipped', 'agent_unavailable')
    }
    if (!entry) {
      return found('missing', 'deleted')
    }
    const notes: PresetNote[] = entry.binding.revision === step.bindingRevision ? [] : ['rebound']
    const { source } = entry
    switch (source.kind) {
      case 'link':
      case 'tracker':
        return tabFinding(tab, notes)
      case 'project-path':
      case 'workspace-path': {
        if (source.kind === 'workspace-path' && source.workspaceKey !== workspaceId) {
          return found('skipped', 'other_workspace', notes)
        }
        const health = files.get(step.id) ?? null
        const problem = whyNot(health)
        return problem
          ? { ...problem, notes }
          : tabFinding(tab, health?.state === 'changed' ? [...notes, 'changed'] : notes)
      }
      default:
        return { ...(live.get(step.id) ?? found('skipped', 'unsupported')), notes }
    }
  }
  return {
    neverOpened: others.neverOpened || (onPages?.neverOpened ?? false),
    steps: steps.map((saved) => ({
      step: saved.step,
      entry: saved.entry,
      slot: saved.slot,
      tab: states.get(saved.step.id) ?? null,
      agentName: agentNameOf(saved.step, agents ?? []),
      ...findingFor(saved)
    }))
  }
}

/** A required step that isn't there stops everything. One that may have started still is there. */
export const isBlocked = ({ steps }: Pick<Resolution, 'steps'>): boolean =>
  steps.some(
    ({ step, outcome, reason }) =>
      step.required &&
      (outcome === 'missing' || (outcome === 'skipped' && reason !== 'start_unresolved'))
  )

/** The same for a tab that was opened or closed since, and for nothing else that the user saw. */
export function digestOfPreview({
  presetId,
  revision,
  workspaceKey,
  withdrawals,
  steps
}: PresetPlace & {
  revision: number
  withdrawals: number
  steps: ResolvedStep[]
}): string {
  const seen = steps.map(({ step, entry, outcome, reason, notes }) => [
    step.id,
    outcome === 'reuse' || outcome === 'open' ? 'openable' : outcome,
    reason,
    notes,
    entry?.binding.revision ?? null
  ])
  return createHash('sha256')
    .update(JSON.stringify([1, presetId, revision, workspaceKey, withdrawals, seen]))
    .digest('hex')
}
