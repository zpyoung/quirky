import { createHash } from 'node:crypto'
import { CHECK_RESULT_VERSION } from '../../packages/plugin-sdk/check-results'
import { TRAJECTORY_VERSION } from '../../packages/plugin-sdk/trajectory'
import type {
  WorkAttempt,
  WorkClaim,
  WorkEvidenceRecord,
  WorkPullRequest
} from '../../packages/plugin-sdk/work-evidence'
import {
  agentSessionProviderHandleKey,
  agentSessionProviderHandleRoot,
  type AgentSessionProviderHandleLink
} from '../../shared/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import type { AgentSessionDormantSegment } from '../../shared/agent-session-segment'
import type { AgentSessionSpend } from '../../shared/agent-session-spend'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { WORK_EVIDENCE_LIMITS } from '../../shared/plugins/work-evidence'
import { TRACE_POLICY_VERSION } from '../../shared/trace-observation'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { sessionIdFromFileName } from '../ai-vault/session-scanner-accumulator'
import type {
  ChatWorkFacts,
  FollowedClaim,
  ReadChatWorkFacts
} from '../native-chat/check-plan/chat-work-facts'
import { structuredSessionNeverStarted } from '../runtime/agent-session-record-founding'
import { clearedInto } from '../runtime/orchestration/structured-session-lineage'
import { attemptSpend } from '../trace-observation/trace-cost-report'
import type { TraceObservationService } from '../trace-observation/trace-observation-service'
import { traceReaderId } from '../trace-observation/trace-readers'
import { rawWorkspaceId } from './plugin-session-workspaces'
import type { WorkEvidencePort, WorkEvidenceQuery } from './plugin-work-evidence'
import {
  sharedTrace,
  specialistTrace,
  workEvidenceText as text,
  workTraceOf,
  type SharedTraceState
} from './plugin-work-evidence-traces'

const CHAT = 'chat:'
/** Raise it when the same facts give another record, so that every reader asks again. */
const RECORD_RULE = 1

export type WorkEvidenceSources = {
  /** Null while this host has no chats to read from. */
  chats: () => Promise<{
    records: () => readonly AgentSessionRecord[]
    facts: ReadChatWorkFacts
  } | null>
  traces: () => TraceObservationService | undefined
}

const digestOf = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** A workspace that is gone still counts while no other project uses its repository. */
function isOfProject(
  { location, createdAt }: AgentSessionRecord,
  { workspaceIds, soleRepoIds, worktreesMadeAt }: WorkEvidenceQuery['places']
): boolean {
  if (location.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  if (
    location.workspaceKind === 'git-worktree' &&
    soleRepoIds.includes(getRepoIdFromWorktreeId(rawWorkspaceId(location.workspaceId)))
  ) {
    return true
  }
  const workspace = workspaceKey(location)
  // An older chat worked in a removed worktree at this path, which can have been another project's.
  return workspaceIds.includes(workspace) && createdAt >= (worktreesMadeAt.get(workspace) ?? 0)
}

/** The part of a chat that one agent worked in. */
type Segment = Pick<AgentSessionDormantSegment, 'provider' | 'providerHandleChain'> & {
  segmentId: string | null
}

/** The one that is live now comes last, also when the chat came back to it. */
const segmentsOf = (record: AgentSessionRecord): Segment[] => [
  ...(record.dormantSegments ?? []),
  { ...record, segmentId: record.liveSegmentId ?? null }
]

const workspaceKey = ({ workspaceId, workspaceKind }: AgentSessionRecord['location']): string =>
  `${workspaceKind === 'folder' ? 'folder' : 'worktree'}:${rawWorkspaceId(workspaceId)}`

/** A specialist does a part of its lead's work, while another peer is asked for its own opinion. */
const peerLinks = ({ peerOf }: AgentSessionRecord) => ({
  askedBy: peerOf && !peerOf.task ? peerOf.leadSessionId : null,
  delegatedBy: peerOf?.task ? peerOf.leadSessionId : null
})

export function workEvidenceOwner({ chats, traces }: WorkEvidenceSources): WorkEvidencePort {
  const revisionOf = (
    record: AgentSessionRecord,
    facts: string,
    continues: string | null,
    traceRevision: (record: AgentSessionRecord) => string
  ): string => {
    const { location, createdAt, lease } = record
    return digestOf([
      RECORD_RULE,
      [location, createdAt, peerLinks(record), continues],
      [lease.claimStatus, lease.deathEvidence],
      segmentsOf(record).map(({ provider, providerHandleChain }) => [
        provider,
        providerHandleChain.map(({ linkId, observedAt }) => [linkId, observedAt]),
        traceRevision({ ...record, provider })
      ]),
      facts
    ])
  }

  const open = async ({ pluginKey, projectKey, places }: WorkEvidenceQuery) => {
    const held = await chats()
    if (!held) {
      return null
    }
    const store = traceReaderId(pluginKey)
    const readers = traces()?.readers
    readers?.connect(store)
    await readers?.prepare(projectKey)
    const all = held.records()
    // A chat that was opened and never used asked nobody for work.
    const ofProject = all.filter(
      (record) => isOfProject(record, places) && !structuredSessionNeverStarted(record)
    )
    const records = ofProject.filter(
      ({ location }) => !readers?.isHeldOut(projectKey, location.workspaceId)
    )
    const traceRevision = readers?.revisions(store, projectKey) ?? (() => 'off')
    const cleared = new Map(
      all.flatMap((record) => {
        const next = clearedInto(record)
        return next === null ? [] : [[next, record.sessionId]]
      })
    )
    /** The chat whose trace covers what `record` did, which is its lead for a specialist. */
    const tracedAs = (record: AgentSessionRecord): AgentSessionRecord => {
      const { delegatedBy } = peerLinks(record)
      const lead = all.find(({ sessionId }) => sessionId === delegatedBy)
      return lead ? { ...lead, provider: record.provider } : record
    }
    return {
      store,
      readers,
      tracedAs,
      records,
      facts: held.facts,
      withheld: ofProject.length - records.length,
      continues: ({ sessionId }: AgentSessionRecord) => cleared.get(sessionId) ?? null,
      revision: (record: AgentSessionRecord): string | null => {
        const facts = held.facts.revision(record.sessionId)
        return (
          facts &&
          revisionOf(record, facts, cleared.get(record.sessionId) ?? null, (segment) =>
            traceRevision(tracedAs(segment))
          )
        )
      }
    }
  }

  return {
    list: async ({ holding, cursor, limit, ...query }) => {
      const source = await open(query)
      if (!source) {
        return null
      }
      const rest = source.records
        .map((record) => ({ id: `${CHAT}${record.sessionId}`, record }))
        .filter(({ id }) => cursor === undefined || id > cursor)
        .toSorted((left, right) => (left.id < right.id ? -1 : 1))
      const heads: { id: string; revision: string }[] = []
      // A revision takes several queries, so only those of this page are worked out.
      for (const { id, record } of rest.slice(0, limit)) {
        const revision = source.revision(record)
        if (revision === null) {
          return null
        }
        heads.push({ id, revision })
      }
      return {
        heads,
        cursor: heads.length < rest.length ? (heads.at(-1)?.id ?? null) : null,
        withheld: source.withheld,
        drop: source.readers?.settle(source.store, query.projectKey, holding) ?? [...holding]
      }
    },
    read: async ({ id, ...query }) => {
      const source = await open(query)
      if (!source) {
        return null
      }
      const record = source.records.find(({ sessionId }) => `${CHAT}${sessionId}` === id)
      if (!record) {
        return 'gone'
      }
      // Taken first, so a change during the read is news on the next pass.
      const revision = source.revision(record)
      const facts = source.facts.of(record.sessionId)
      if (revision === null || !facts) {
        return null
      }
      const shared = new Map<string, SharedTraceState>()
      for (const { provider } of segmentsOf(record)) {
        // Each agent has a grant of its own.
        if (!shared.has(provider)) {
          shared.set(
            provider,
            await sharedTrace(traces(), source.store, source.tracedAs({ ...record, provider }))
          )
        }
      }
      return {
        revision,
        record: workRecord(record, facts, shared, {
          continues: source.continues(record),
          spend:
            peerLinks(record).delegatedBy === null ? null : source.facts.spend(record.sessionId)
        })
      }
    },
    release: (pluginKey) => traces()?.readers.disconnect(traceReaderId(pluginKey))
  }
}

function workRecord(
  record: AgentSessionRecord,
  facts: ChatWorkFacts,
  traces: ReadonlyMap<string, SharedTraceState>,
  { continues, spend }: { continues: string | null; spend: AgentSessionSpend | null }
): WorkEvidenceRecord {
  const { sessionId, location, createdAt } = record
  return {
    version: 1,
    id: `${CHAT}${sessionId}`,
    source: 'chat',
    run: {
      sessionId,
      workspaceId: workspaceKey(location),
      workspaceKind: location.workspaceKind,
      createdAt,
      continues,
      ...peerLinks(record),
      startedFreshFrom: facts.startedFreshFrom
    },
    task: null,
    rules: {
      trajectory: String(TRAJECTORY_VERSION),
      'trace-policy': String(TRACE_POLICY_VERSION),
      'check-result': String(CHECK_RESULT_VERSION)
    },
    configurations: [
      ...new Map(
        facts.starts.map(({ configuration }) => [configuration.id, configuration])
      ).values()
    ],
    attempts: attemptsOf(record, facts, traces, spend),
    claims: {
      count: facts.claims.isWhole ? facts.claims.kept : { unknown: 'older_dropped' },
      first: facts.claims.isWhole ? workClaim(facts.claims.first) : { unknown: 'older_dropped' },
      newest: workClaim(facts.claims.newest)
    },
    corrections: facts.corrections.map(({ operationId, state }) => ({ id: operationId, state })),
    interventions: { unknown: 'in_trace' },
    // A chat waits for its person between turns, which no record tells apart from work.
    elapsedMs: { unknown: 'not_measured' },
    pullRequests: pullRequestsOf(facts)
  }
}

function workClaim(followed: FollowedClaim | null): WorkClaim | null {
  if (!followed) {
    return null
  }
  const { claim, updates } = followed
  const input = ({ kind, id }: FollowedClaim['claim']['input']) => ({
    kind,
    id: id === null ? null : text(id)
  })
  return {
    id: claim.id,
    at: claim.at,
    input: input(claim.input),
    requirementRevision:
      claim.requirements.revision === null ? null : text(claim.requirements.revision),
    standings: claim.standings.map(({ item, status, reason }) => ({
      check: text(item),
      status,
      reason: reason && text(reason)
    })),
    updates: updates.slice(-WORK_EVIDENCE_LIMITS.updates).map((update) => ({
      check: text(update.item),
      status: update.to,
      reason: update.reason && text(update.reason),
      at: update.at,
      input: update.input ? input(update.input) : { unknown: 'not_recorded' }
    }))
  }
}

function pullRequestsOf({ reviews }: ChatWorkFacts): WorkPullRequest[] {
  const found = new Map<string, WorkPullRequest>()
  for (const notice of reviews) {
    const { provider, url } = notice.review
    const held = found.get(url) ?? { provider, url, checks: [] }
    found.set(url, held)
    if (notice.kind === 'checks' && /^[0-9a-f]{8,64}$/.test(notice.head)) {
      held.checks.push({ commit: notice.head, verdict: notice.verdict })
    }
  }
  return [...found.values()]
}

type Conversation = {
  id: string
  agent: string
  /** Whether the chat still goes on with this agent. */
  isCurrent: boolean
  /** What the agent itself calls it. */
  native: string
  startedAt: WorkAttempt['startedAt']
  origin: WorkAttempt['origin']
  parent: string | null
}

/** One for each conversation that an agent held. A resume goes on with the same one. */
function conversationsOf(
  record: AgentSessionRecord,
  turnEnds: ChatWorkFacts['turnEnds']
): Conversation[] {
  const found = new Map<string, Conversation>()
  const segments = segmentsOf(record)
  for (const segment of segments) {
    const { segmentId, provider: agent, providerHandleChain } = segment
    const isCurrent = segment === segments.at(-1)
    const ends = turnEnds.filter(
      (turn) => turn.segmentId === null || segmentId === null || turn.segmentId === segmentId
    )
    // A fork's journal begins with the turns of the chat it came from.
    let lastSeen = record.createdAt
    for (const link of providerHandleChain) {
      const { supersedesKey, replaces, forkedFromKey, observedAt } = link
      const since = lastSeen
      lastSeen = observedAt
      // The agent has no file of a conversation it replaced, but the chat had already worked in it.
      const isLost =
        supersedesKey !== undefined && ends.some(({ at }) => at > since && at < observedAt)
      if (isLost) {
        const id = attemptId(supersedesKey)
        found.set(id, {
          id,
          agent,
          isCurrent,
          native: sessionIdFromFileName(supersedesKey),
          startedAt: { unknown: 'not_recorded' },
          origin: replaces ? 'replacement' : 'new',
          parent: null
        })
      }
      const parentKey = isLost ? supersedesKey : (replaces?.key ?? forkedFromKey)
      const parent = parentKey === undefined ? null : idOfKey(providerHandleChain, parentKey)
      const id = attemptId(agentSessionProviderHandleRoot(link.handle))
      if (!found.has(id)) {
        found.set(id, {
          id,
          agent,
          isCurrent,
          native: sessionIdFromFileName(link.handle.nativeId),
          startedAt: replaces?.replacedAt ?? observedAt,
          origin: isLost ? 'replacement' : originOf(link),
          parent: parent !== null && found.has(parent) ? parent : null
        })
      }
    }
  }
  return [...found.values()]
}

function attemptsOf(
  record: AgentSessionRecord,
  { starts, turnEnds }: ChatWorkFacts,
  traces: ReadonlyMap<string, SharedTraceState>,
  reported: AgentSessionSpend | null
): WorkAttempt[] {
  const isSpecialist = peerLinks(record).delegatedBy !== null
  const conversations = conversationsOf(record, turnEnds)
  const spends = new Map(
    [...traces].flatMap(([agent, trace]) =>
      typeof trace === 'string' ? [] : [[agent, attemptSpend(trace.events, trace.session)]]
    )
  )
  return conversations.map((conversation, at): WorkAttempt => {
    const { id, agent, isCurrent, native, startedAt, origin, parent } = conversation
    const configurations = new Set(
      starts.flatMap(({ attempt, configuration }) => (attempt === native ? configuration.id : []))
    )
    const [configuration] = configurations
    const since = typeof startedAt === 'number' ? startedAt : record.createdAt
    const trace = traces.get(agent) ?? 'unavailable'
    return {
      id,
      agent,
      startedAt,
      origin,
      parent,
      end: isCurrent && at === conversations.length - 1 ? endOf(record.lease) : 'replaced',
      configuration:
        configurations.size === 1 && configuration !== undefined
          ? configuration
          : { unknown: configurations.size === 0 ? 'not_recorded' : 'several_configurations' },
      trace:
        typeof trace === 'string'
          ? { state: trace }
          : isSpecialist
            ? // The count is of the whole chat, so of several conversations none can have it.
              specialistTrace(
                trace,
                native,
                record.createdAt,
                conversations.length === 1 ? reported : null
              )
            : workTraceOf(trace, native, since, spends.get(agent) ?? new Map()),
      spend: { unknown: 'in_trace' }
    }
  })
}

/** Without the provider's own name for it, which can be a file on this host. */
const attemptId = (root: string): string => `attempt:${digestOf(root).slice(0, 24)}`

/** A key can say more than the conversation it belongs to, such as where in it. */
function idOfKey(chain: AgentSessionRecord['providerHandleChain'], key: string): string {
  const named = chain.find(({ handle }) => agentSessionProviderHandleKey(handle) === key)
  return attemptId(named ? agentSessionProviderHandleRoot(named.handle) : key)
}

function originOf(link: AgentSessionProviderHandleLink): WorkAttempt['origin'] {
  if (link.replaces) {
    return 'replacement'
  }
  switch (link.origin) {
    case 'created':
      return 'new'
    case 'adopted':
      return 'adopted'
    case 'forked':
      return 'fork'
    case 'resumed':
      return 'unknown'
  }
}

function endOf({ claimStatus, deathEvidence }: AgentSessionRecord['lease']): WorkAttempt['end'] {
  if (claimStatus === 'live' || claimStatus === 'reserved') {
    return 'open'
  }
  if (claimStatus === 'conflicted' || !deathEvidence) {
    return { unknown: 'not_recorded' }
  }
  const { hostClosed, runtimeEnd } = deathEvidence
  return hostClosed || runtimeEnd === 'quit' || runtimeEnd === 'update' ? 'stopped' : 'interrupted'
}
