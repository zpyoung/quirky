import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkEvidenceRecord } from '../../packages/plugin-sdk/work-evidence'
import {
  WORK_EVIDENCE_FIXTURES,
  WORK_EVIDENCE_START,
  workChat,
  workClaim
} from '../../packages/plugin-sdk/work-evidence-fixtures'
import { TRAJECTORY_CAPABILITIES } from '../../packages/plugin-sdk/trajectory'
import type { AgentSessionProviderHandleLink } from '../../shared/agent-session-provider-handle'
import { codexProviderHandle } from '../../shared/agent-session-provider-handle-encoding'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import type { AgentSessionSpend } from '../../shared/agent-session-spend'
import { chatReviewLink } from '../../shared/native-chat-review'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import {
  WORK_EVIDENCE_LIMITS,
  workEvidenceListResult,
  workEvidenceReadResult,
  workEvidenceRecord
} from '../../shared/plugins/work-evidence'
import { TRACE_LIMITS } from '../../shared/trace-observation'
import {
  switchAgentSessionLiveSegment,
  type AgentSessionSegmentSwitchPlan
} from '../runtime/agent-session-record-store'
import { agentSessionRecordFixture } from '../native-chat/agent-session-record-test-fixture'
import type { ChatWorkFacts } from '../native-chat/check-plan/chat-work-facts'
import { traceToken } from '../trajectory-capture/trace-event-envelope'
import { costEvent, usageBody } from '../trace-observation/trace-cost-test-fixture'
import { TraceObservationService } from '../trace-observation/trace-observation-service'
import {
  ALPHA,
  ALPHA_HOLDOUT,
  ALPHA_WORKSPACE,
  BETA,
  BETA_WORKSPACE,
  TRACE_CATALOG
} from '../trace-observation/trace-observation-test-fixture'
import { traceReaderId } from '../trace-observation/trace-readers'
import type { TraceProjectCatalog } from '../trace-observation/trace-session-scope'
import { authorizeSource } from './plugin-source-identity'
import {
  PluginWorkEvidence,
  type WorkEvidenceMethod,
  type WorkEvidencePort
} from './plugin-work-evidence'
import { workEvidenceOwner } from './plugin-work-evidence-owner'

const PLUGIN = 'lab.explorer'
const READER = traceReaderId(PLUGIN)
const REMOVED = 'repo_alpha::/work/removed'
const START = WORK_EVIDENCE_START

let root: string
let now: number
let traces: TraceObservationService
let records: AgentSessionRecord[]
let facts: Map<string, ChatWorkFacts>
let spends: Map<string, AgentSessionSpend>
let grants: Record<string, string[]>
let catalog: TraceProjectCatalog

const NO_FACTS: ChatWorkFacts = {
  claims: { kept: 0, isWhole: true, first: null, newest: null },
  corrections: [],
  starts: [],
  reviews: [],
  turnEnds: [],
  startedFreshFrom: null
}

const turnEnd = (after: number, segmentId: string | null = null) => ({
  at: START + after,
  segmentId
})

function link(
  nativeId: string,
  more: Partial<AgentSessionProviderHandleLink> = {}
): AgentSessionProviderHandleLink {
  return {
    linkId: nativeId,
    handle: { transport: 'pi-rpc', agent: 'pi', nativeId },
    origin: 'created',
    mintedAtFence: 1,
    observedAt: START,
    ...more
  }
}

function chat(
  sessionId: string,
  {
    workspaceId = ALPHA_WORKSPACE,
    chain = [link(`native-${sessionId}`)],
    fence = 1,
    ...segments
  }: {
    workspaceId?: string
    chain?: AgentSessionProviderHandleLink[]
    fence?: number
  } & Pick<AgentSessionRecord, 'liveSegmentId' | 'dormantSegments'> = {}
): AgentSessionRecord {
  const record = agentSessionRecordFixture({
    sessionId,
    provider: 'pi',
    createdAt: START,
    providerHandleChain: chain,
    location: { workspaceId, workspaceKind: 'git-worktree' },
    ...segments
  })
  record.lease.runtimeFence = fence
  records.push(record)
  return record
}

/** The host's own switch, after which `chain` is what the agent that took over opened. */
function goOnWith(
  sessionId: string,
  target: AgentSessionSegmentSwitchPlan['target'],
  chain?: AgentSessionProviderHandleLink[]
): void {
  records = records.map((record) => {
    if (record.sessionId !== sessionId) {
      return record
    }
    const switched = switchAgentSessionLiveSegment(record, {
      outgoingSegmentId: 'seg_pi',
      endedAfterItemId: null,
      target,
      pendingHandoff: null,
      now
    })
    return chain ? { ...switched, providerHandleChain: chain } : switched
  })
}

function reader(port: WorkEvidencePort) {
  const plugin = authorizeSource(
    {
      pluginKey: PLUGIN,
      rootDir: '/plugin',
      isDev: false,
      contentHash: 'a'.repeat(64),
      consentFingerprint: 'c'.repeat(64),
      generation: 'gen-1',
      manifest: pluginManifestSchema.parse({
        manifestVersion: 1,
        pluginApi: 2,
        publisher: 'lab',
        id: 'explorer',
        name: 'Explorer',
        version: '1.0.0',
        main: 'worker.mjs',
        engines: { quirky: '>=1.0.0' },
        requires: { commands: 1, projects: 1, invocation: 1, workEvidence: 1 },
        capabilities: [{ kind: 'projects:read' }, { kind: 'workEvidence:read' }],
        contributes: { commands: [{ id: 'show', title: 'Show', internal: true }] }
      })
    },
    'installed',
    { projectGrants: { [PLUGIN]: [ALPHA, BETA] } }
  )
  if ('error' in plugin) {
    throw new Error(plugin.error)
  }
  const contract = new PluginWorkEvidence(
    async () => ({
      ...catalog,
      groups: [],
      repos: [
        { id: 'repo_alpha', projectGroupId: null },
        { id: 'repo_beta', projectGroupId: null }
      ]
    }),
    { workEvidence: port, projectGrants: () => grants }
  )
  const call = (method: WorkEvidenceMethod, input: object) =>
    contract.dispatch(plugin, method, { projectKey: ALPHA, ...input }, () => {})
  return {
    contract,
    list: async (holding: string[] = [], cursor?: string, projectKey = ALPHA) => {
      const answer = workEvidenceListResult.parse(
        await call('workEvidence.list', { projectKey, holding, cursor })
      )
      if (answer.state !== 'ok') {
        throw new Error('The host could not list')
      }
      return answer
    },
    read: async (...ids: string[]) => {
      const answer = workEvidenceReadResult.parse(await call('workEvidence.read', { ids }))
      if (answer.state !== 'ok') {
        throw new Error('The host could not read')
      }
      return answer
    }
  }
}

const hostReader = (onRevision: (sessionId: string) => void = () => {}) =>
  reader(
    workEvidenceOwner({
      chats: async () => ({
        records: () => records,
        facts: {
          of: (id) => facts.get(id) ?? NO_FACTS,
          revision: (id) => {
            onRevision(id)
            return JSON.stringify(facts.get(id) ?? null)
          },
          spend: (id) => spends.get(id) ?? null
        }
      }),
      traces: () => traces
    })
  )

const enable = (exportTo: string[], more: { holdouts?: string[]; maxAgeDays?: number } = {}) =>
  traces.enable({
    project: ALPHA,
    agent: 'pi',
    workspaces: null,
    branches: null,
    holdouts: more.holdouts ?? [],
    exportTo,
    limits: {
      maxAgeDays: more.maxAgeDays ?? TRACE_LIMITS.maxAgeDays.default,
      maxBytes: TRACE_LIMITS.maxBytes.default
    }
  })

/** One request of the chat that its provider charged `micros` for. */
async function spend(sessionId: string, nativeId: string, micros: string, sequence = 1) {
  const record = records.find((held) => held.sessionId === sessionId)
  if (!record) {
    throw new Error(`No chat ${sessionId}`)
  }
  const caller = { record, holdsProof: true }
  const { collection, scope } = await traces.openCollection(caller, TRAJECTORY_CAPABILITIES)
  const attempt = traceToken(traces.captureKey(collection), nativeId)
  const body = usageBody(sequence, [100, 10, 0, 0], {
    cost: { currency: 'USD', micros, quality: 'reported' }
  })
  const event = costEvent(sequence, body, { attempt, session: scope.session })
  const receipts = await traces.ingest(caller, collection, [
    {
      ...event,
      id: `${sessionId}-${sequence}`,
      observedAt: new Date(now).toISOString(),
      scope: { ...event.scope, ...scope }
    }
  ])
  expect(receipts).toEqual([{ status: 'accepted', reason: null }])
}

const only = (answer: { records: { record: WorkEvidenceRecord }[] }): WorkEvidenceRecord => {
  const [found] = answer.records
  if (!found || answer.records.length !== 1) {
    throw new Error(`Expected one record, not ${answer.records.length}`)
  }
  return found.record
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'quirky-work-evidence-'))
  now = START + 60_000
  records = []
  facts = new Map()
  spends = new Map()
  grants = { [PLUGIN]: [ALPHA, BETA] }
  catalog = TRACE_CATALOG
  traces = new TraceObservationService({
    directory: join(root, 'trace-observation'),
    hostId: async () => 'host',
    consentHost: async () => 'host',
    catalog: async () => TRACE_CATALOG,
    now: () => now
  })
  await traces.start()
  await traces.settled()
  traces.readers.connect(READER)
})
afterEach(() => {
  traces.stop()
  rmSync(root, { recursive: true, force: true })
})

it('accepts every record that the shared fixtures say a host exports', () => {
  for (const record of Object.values(WORK_EVIDENCE_FIXTURES).flat()) {
    expect(workEvidenceRecord.parse(record)).toEqual(record)
  }
})

it('exports bounded wire trace facts and still rejects event ids or extra fields', () => {
  const base = Object.values(WORK_EVIDENCE_FIXTURES)
    .flat()
    .find((record) =>
      record.attempts.some(
        (attempt) => attempt.trace.state === 'recorded' || attempt.trace.state === 'partial'
      )
    )
  if (base === undefined) {
    throw new Error('fixture_without_recorded_trace')
  }
  const wireFacts = {
    signals: [
      {
        pattern: { id: 'trace-repeated-check-failure', version: 1 },
        presence: 'present' as const,
        actionableAt: 1000,
        costAfterMicros: 200,
        timeAfterMs: 300,
        intervention: 'retry'
      }
    ],
    outcome: { status: 'failed' as const, at: 2000 },
    startedAt: 0,
    endedAt: 2000,
    durationMs: 2000,
    model: 'model-a',
    modelAmbiguous: false,
    cost: { micros: 1000, quality: 'reported' as const },
    isComplete: true
  }
  const withFacts = (facts: unknown) => ({
    ...base,
    attempts: base.attempts.map((attempt) =>
      attempt.trace.state === 'recorded' || attempt.trace.state === 'partial'
        ? { ...attempt, trace: { ...attempt.trace, facts } }
        : attempt
    )
  })
  expect(workEvidenceRecord.parse(withFacts(wireFacts))).toEqual(withFacts(wireFacts))
  expect(() => workEvidenceRecord.parse(withFacts({ ...wireFacts, failureIds: ['e1'] }))).toThrow()
  expect(() =>
    workEvidenceRecord.parse({
      ...withFacts(wireFacts),
      attempts: base.attempts.map((attempt) =>
        attempt.trace.state === 'recorded' || attempt.trace.state === 'partial'
          ? { ...attempt, trace: { ...attempt.trace, facts: wireFacts, rawOutput: 'secret' } }
          : attempt
      )
    })
  ).toThrow()
})

describe('the grant', () => {
  it('is checked at every read, and once more after the host answered', async () => {
    chat('one')
    const { list, read } = hostReader()
    expect((await list()).records).toHaveLength(1)
    grants = { [PLUGIN]: [BETA] }
    await expect(list()).rejects.toThrow('scope_denied')
    await expect(read('chat:one')).rejects.toThrow('scope_denied')

    grants = { [PLUGIN]: [ALPHA] }
    const slow = reader({
      list: async () => ({ heads: [], withheld: 0, drop: [], cursor: null }),
      read: async () => {
        grants = {}
        return { revision: 'a'.repeat(64), record: workChat('one') }
      },
      release: () => {}
    })
    await expect(slow.read('chat:one')).rejects.toThrow('scope_denied')
  })

  it('covers the project’s chats, also of a removed worktree, and says nothing of others', async () => {
    chat('here')
    chat('removed', { workspaceId: REMOVED })
    chat('elsewhere', { workspaceId: BETA_WORKSPACE })
    const { list, read } = hostReader()
    expect((await list()).records.map(({ id }) => id)).toEqual(['chat:here', 'chat:removed'])
    expect(await read('chat:elsewhere', 'chat:never')).toEqual({
      state: 'ok',
      records: [],
      gone: ['chat:elsewhere', 'chat:never'],
      rest: []
    })
  })

  it('leaves out what another project did in a worktree that was at the same path', async () => {
    catalog = {
      ...TRACE_CATALOG,
      projects: TRACE_CATALOG.projects.map((project) => ({
        ...project,
        sourceRepoIds: ['repo_alpha', 'repo_beta']
      })),
      worktrees: [
        { id: ALPHA_WORKSPACE, repoId: 'repo_alpha', projectId: 'alpha', createdAt: START + 1 },
        { id: ALPHA_HOLDOUT, repoId: 'repo_alpha', projectId: 'alpha' }
      ]
    }
    chat('before')
    chat('after').createdAt = START + 2
    chat('undated', { workspaceId: ALPHA_HOLDOUT })
    const { list, read } = hostReader()
    expect((await list()).records.map(({ id }) => id)).toEqual(['chat:after', 'chat:undated'])
    expect((await read('chat:before')).gone).toEqual(['chat:before'])
  })

  it('keeps a holdout out of the list and of a read by its ID, and counts it', async () => {
    await enable([READER], { holdouts: [ALPHA_HOLDOUT] })
    chat('open')
    chat('hidden', { workspaceId: ALPHA_HOLDOUT })
    const { list, read } = hostReader()
    const listed = await list()
    expect(listed).toMatchObject({ records: [{ id: 'chat:open' }], withheld: 1 })
    expect(JSON.stringify(listed)).not.toContain('hidden')
    expect((await read('chat:hidden')).gone).toEqual(['chat:hidden'])
  })
})

it('gives a long list in parts, in one order, and looks only at the chats of that part', async () => {
  const names = Array.from({ length: 250 }, (_, at) => String(at).padStart(3, '0'))
  names.toReversed().forEach((name) => chat(name))
  const asked: string[] = []
  const { list } = hostReader((id) => asked.push(id))
  const first = await list()
  expect(asked).toEqual(names.slice(0, WORK_EVIDENCE_LIMITS.page))
  const second = await list([], first.cursor ?? undefined)
  expect(asked).toEqual(names)
  expect([...first.records, ...second.records].map(({ id }) => id)).toEqual(
    names.map((name) => `chat:${name}`)
  )
  expect(second.cursor).toBeNull()
})

it('gives large records in parts', async () => {
  const ids = Array.from({ length: 5 }, (_, at) => `chat:${at}`)
  const long = 'x'.repeat(256)
  const large = {
    ...workClaim('turn', 1),
    standings: Array.from({ length: 64 }, () => ({
      check: long,
      status: 'failed' as const,
      reason: long
    })),
    updates: Array.from({ length: WORK_EVIDENCE_LIMITS.updates }, (_, at) => ({
      check: long,
      status: 'failed' as const,
      reason: long,
      at,
      input: { kind: 'git-worktree', id: long }
    }))
  }
  const { read } = reader({
    list: async () => null,
    read: async ({ id }) => ({
      revision: 'a'.repeat(64),
      record: { ...workChat(id), claims: { count: 1, first: large, newest: large } }
    }),
    release: () => {}
  })
  const part = await read(...ids)
  expect(part.records.length).toBeGreaterThan(0)
  expect(part.records.length).toBeLessThan(5)
  expect(part.rest).toEqual(ids.slice(part.records.length))
})

describe('the record', () => {
  it('has what each owner recorded, under names that say nothing of the host or the text', async () => {
    await enable([READER])
    const lost = link('/home/person/.pi/sessions/secret-name.jsonl')
    const next = link('native-2', {
      observedAt: START + 5000,
      replaces: { key: 'pi-gone', reason: 'restore-failed', replacedAt: START + 4000 }
    })
    chat('two', { chain: [lost, next] })
    const pullRequest = chatReviewLink('https://github.com/shop/app/pull/7')
    if (pullRequest?.provider !== 'github') {
      throw new Error('Expected a GitHub link')
    }
    facts.set('two', {
      ...NO_FACTS,
      reviews: [
        { kind: 'opened', review: pullRequest, title: 'Private title' },
        { kind: 'checks', review: pullRequest, head: 'c'.repeat(40), verdict: 'failed' }
      ]
    })
    await spend('two', 'secret-name', '3000000')
    await spend('two', 'native-2', '1000000', 2)
    const record = only(await hostReader().read('chat:two'))
    expect(record.attempts).toMatchObject([
      { origin: 'new', end: 'replaced', trace: { spend: { prices: [{ micros: 3_000_000 }] } } },
      { origin: 'replacement', trace: { spend: { prices: [{ micros: 1_000_000 }] } } }
    ])
    expect(record.pullRequests).toEqual([
      {
        provider: 'github',
        url: 'https://github.com/shop/app/pull/7',
        checks: [{ commit: 'c'.repeat(40), verdict: 'failed' }]
      }
    ])
    expect(JSON.stringify(record)).not.toMatch(/secret-name|person|Private title|native-2/)
  })

  it('counts a conversation that worked and then left no file, but not one that never worked', async () => {
    await enable([READER])
    const key = (nativeId: string) => `pi-rpc/pi:${JSON.stringify(nativeId)}`
    const chain = [
      link('native-2', { observedAt: START + 5000, supersedesKey: key('/home/person/lost.jsonl') })
    ]
    chat('worked', { chain })
    chat('unused', { chain })
    facts.set('worked', { ...NO_FACTS, turnEnds: [turnEnd(4000), turnEnd(6000)] })
    facts.set('unused', { ...NO_FACTS, turnEnds: [turnEnd(6000)] })
    chat('others', { chain, liveSegmentId: 'seg_now' })
    facts.set('others', { ...NO_FACTS, turnEnds: [turnEnd(4000, 'seg_before'), turnEnd(6000)] })
    const { read } = hostReader()
    const [lost, next, ...more] = only(await read('chat:worked')).attempts
    expect(more).toEqual([])
    expect(lost).toMatchObject({
      startedAt: { unknown: 'not_recorded' },
      origin: 'new',
      end: 'replaced',
      trace: { state: 'missing' }
    })
    expect(next).toMatchObject({ origin: 'replacement', parent: lost?.id })
    for (const id of ['chat:unused', 'chat:others']) {
      expect(only(await read(id)).attempts).toMatchObject([{ origin: 'new', parent: null }])
    }
  })

  it('keeps the attempt, the trace and the identity of a chat that goes on with another agent', async () => {
    await enable([READER])
    chat('moved')
    await spend('moved', 'native-moved', '1000000')
    const { list, read } = hostReader()
    const before = only(await read('chat:moved'))
    const heads = (await list()).records
    const codex: AgentSessionProviderHandleLink = {
      linkId: 'codex-1',
      handle: codexProviderHandle('019fd532-7c11-7a90-b6de-4e1a2c3d5f60'),
      origin: 'created',
      mintedAtFence: 2,
      observedAt: START + 9000
    }
    const target = {
      kind: 'fresh',
      segmentId: 'seg_codex',
      provider: 'codex',
      accountHome: { variable: 'CODEX_HOME', path: '/home/work/.codex' },
      contextOperationId: 'operation-1'
    } as const
    goOnWith('moved', target, [codex])

    const after = only(await read('chat:moved'))
    expect((await list()).records).not.toEqual(heads)
    expect(after.run).toEqual(before.run)
    expect(after.attempts).toMatchObject([
      { agent: 'pi', end: 'replaced', trace: { spend: { prices: [{ micros: 1_000_000 }] } } },
      { agent: 'codex', origin: 'new', trace: { state: 'off' } }
    ])
    expect(after.attempts[0]?.id).toBe(before.attempts[0]?.id)

    goOnWith('moved', { kind: 'resume', segmentId: 'seg_pi' })
    expect(only(await read('chat:moved')).attempts).toMatchObject([
      { agent: 'codex', end: 'replaced' },
      { agent: 'pi', id: before.attempts[0]?.id, end: { unknown: 'not_recorded' } }
    ])
  })

  it('takes no attempt from the chat that a fork came from', async () => {
    const source = chat('source')
    chat('fork', {
      liveSegmentId: 'seg_live',
      dormantSegments: [
        {
          segmentId: 'seg_source',
          provider: 'codex',
          providerHandleChain: [],
          accountHome: source.accountHome,
          endedAtFence: 1,
          endedAfterItemId: null
        }
      ],
      chain: [link('native-fork', { observedAt: START + 1000, supersedesKey: 'pi-rpc/pi:"gone"' })]
    })
    facts.set('fork', { ...NO_FACTS, turnEnds: [turnEnd(-5000)] })
    expect(only(await hostReader().read('chat:fork')).attempts).toMatchObject([{ agent: 'pi' }])
  })

  it('names a chat whose agent failed to start, and not one that nobody used', async () => {
    chat('failed', { chain: [], fence: 3 })
    chat('unused', { chain: [] })
    const { list, read } = hostReader()
    expect((await list()).records.map(({ id }) => id)).toEqual(['chat:failed'])
    const answer = await read('chat:failed', 'chat:unused')
    expect(only(answer).attempts).toEqual([])
    expect(answer.gone).toEqual(['chat:unused'])
  })

  it('says why there is no trace, and never reads one that is not shared', async () => {
    chat('one')
    const { list, read } = hostReader()
    const traceNow = async () => only(await read('chat:one')).attempts[0]?.trace
    expect(await traceNow()).toEqual({ state: 'off' })
    await enable([])
    await spend('one', 'native-one', '1000000')
    const before = (await list()).records
    expect(await traceNow()).toEqual({ state: 'not-shared' })
    expect((await traces.erase(ALPHA, 'pi')).deletions.flatMap(({ stores }) => stores)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: READER })])
    )

    now += 1
    await enable([READER])
    await spend('one', 'native-one', '2000000', 2)
    expect((await list()).records).not.toEqual(before)
    expect(await traceNow()).toMatchObject({ spend: { prices: [{ micros: 2_000_000 }] } })
  })

  it('is news once an event of another chat goes missing, and once that arrives after all', async () => {
    chat('one', { chain: [link('native-one', { observedAt: now })] })
    chat('two')
    await enable([READER])
    const { list, read } = hostReader()
    const seen = async () => ({
      revision: (await list()).records.find(({ id }) => id === 'chat:one')?.revision,
      state: only(await read('chat:one')).attempts[0]?.trace.state
    })
    await spend('one', 'native-one', '1000000')
    const whole = await seen()
    expect(whole.state).toBe('recorded')
    await spend('two', 'native-two', '1000000', 3)
    const gap = await seen()
    expect(gap.state).toBe('partial')
    expect(gap.revision).not.toBe(whole.revision)
    await spend('two', 'native-two', '1000000', 2)
    expect(await seen()).toEqual(whole)
  })

  it('says what a specialist cost by its agent’s count, only where its lead’s trace is shared', async () => {
    chat('lead')
    await enable([])
    await spend('lead', 'native-lead', '1000000')
    const specialist = chat('task')
    const peer = { name: 'Read', agent: 'pi', model: 'm', effort: null, color: 'peer-1' } as const
    Object.assign(specialist, {
      createdAt: now,
      peerOf: {
        leadSessionId: 'lead',
        peerKey: 'task:investigate-1',
        peer: { ...peer, harnessVersion: null },
        lastContextItemId: null,
        retiredAt: null,
        task: {
          taskId: 'investigate-1',
          delegationId: 'delegation-1',
          kind: 'investigate',
          title: 'Read',
          tools: ['read'],
          paths: [],
          directory: null,
          deadlineAt: now + 60_000,
          budgetMicros: 1_000_000,
          background: false,
          reviews: null
        }
      }
    } satisfies Partial<AgentSessionRecord>)
    const cost = { micros: 250_000, isKnown: true, isEstimated: true, isMissing: false }
    spends.set('task', cost)
    const { list, read } = hostReader()
    const revisions = async () => (await list()).records.map(({ revision }) => revision)
    const attemptNow = async () => only(await read('chat:task')).attempts[0]
    const unshared = await revisions()
    expect((await attemptNow())?.trace).toEqual({ state: 'not-shared' })

    await enable([READER])
    await spend('lead', 'native-lead', '1000000')
    expect((await revisions()).filter((revision) => unshared.includes(revision))).toEqual([])
    expect(only(await read('chat:task')).run).toMatchObject({ askedBy: null, delegatedBy: 'lead' })
    const lead = only(await read('chat:lead')).attempts[0]?.trace
    if (!lead || !('collection' in lead)) {
      throw new Error('Expected the trace of the lead')
    }
    expect((await attemptNow())?.trace).toMatchObject({
      state: 'recorded',
      collection: lead.collection,
      retainUntil: lead.retainUntil,
      events: 0,
      lost: 0,
      spend: { unpriced: 0, prices: [{ micros: 250_000, basis: 'estimate' }] }
    })

    spends.set('task', { ...cost, isKnown: false, isMissing: true })
    expect((await attemptNow())?.trace).toMatchObject({ spend: { unpriced: 1, prices: [] } })
    records = records.filter(({ sessionId }) => sessionId !== 'lead')
    expect((await attemptNow())?.trace).toEqual({ state: 'missing' })
  })

  it('lets a trace expire, and calls it expired rather than free', async () => {
    chat('one', { chain: [link('native-one', { observedAt: now })] })
    await enable([READER], { maxAgeDays: 1 })
    await spend('one', 'native-one', '1000000')
    const { read } = hostReader()
    const trace = only(await read('chat:one')).attempts[0]?.trace
    expect(trace).toMatchObject({ state: 'recorded', retainUntil: now + 24 * 60 * 60_000 })
    now += 12 * 60 * 60_000
    await spend('one', 'native-one', '1000000', 2)
    // The first request is past the limit now, and nothing has removed it yet.
    now += 13 * 60 * 60_000
    expect(only(await read('chat:one')).attempts[0]?.trace).toMatchObject({
      state: 'partial',
      events: 1
    })
    now += 2 * 24 * 60 * 60_000
    expect(only(await read('chat:one')).attempts[0]?.trace).toEqual({ state: 'expired' })
  })
})

it('tells the reader to drop an erased trace, and calls the erase done only once it has', async () => {
  chat('one')
  await enable([READER])
  await spend('one', 'native-one', '1000000')
  const { contract, list, read } = hostReader()
  const trace = only(await read('chat:one')).attempts[0]?.trace
  if (!trace || !('collection' in trace)) {
    throw new Error('Expected a trace')
  }
  const { collection } = trace
  const standing = async () => {
    const [scope] = (await traces.status(ALPHA)).scopes
    return scope?.deletions.flatMap(({ stores }) => stores).find(({ id }) => id === READER)
  }
  expect((await list([collection])).drop).toEqual([])
  expect((await list([collection], undefined, BETA)).drop).toEqual([])
  await traces.erase(ALPHA, 'pi')
  expect(await standing()).toMatchObject({ holds: ['findings', 'cache'], acknowledgedAt: null })
  expect(only(await read('chat:one')).attempts[0]?.trace.state).not.toBe('recorded')

  expect((await list([collection])).drop).toEqual([collection])
  expect(await standing()).toMatchObject({ acknowledgedAt: null })
  contract.revokePlugin(PLUGIN)
  expect(await standing()).toMatchObject({ holds: null, acknowledgedAt: null })
  expect((await list()).drop).toEqual([])
  expect((await standing())?.acknowledgedAt).toEqual(expect.any(String))
})

it('waits with an erase only for a reader that still holds something', async () => {
  chat('one')
  await enable([READER])
  const { list, read } = hostReader()
  const eraseStores = async () => {
    await traces.erase(ALPHA, 'pi')
    const [scope] = (await traces.status(ALPHA)).scopes
    return scope?.deletions[0]?.stores.map(({ id }) => id)
  }
  const readTrace = async (sequence: number) => {
    await spend('one', 'native-one', '1000000', sequence)
    const trace = only(await read('chat:one')).attempts[0]?.trace
    if (!trace || !('collection' in trace)) {
      throw new Error('Expected a trace')
    }
    return trace.collection
  }
  const held = await readTrace(1)
  await list()
  await list([held])
  expect(await eraseStores()).toContain(READER)

  // Observe takes nothing again that it erased, nor anything from before that.
  now += 1000
  await readTrace(2)
  await list()
  expect(await eraseStores()).not.toContain(READER)
})
