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
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { chatReviewLink } from '../../shared/native-chat-review'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import {
  workEvidenceListResult,
  workEvidenceReadResult,
  workEvidenceRecord
} from '../../shared/plugins/work-evidence'
import { TRACE_LIMITS } from '../../shared/trace-observation'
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
let grants: Record<string, string[]>

const NO_FACTS: ChatWorkFacts = {
  claims: { kept: 0, isWhole: true, first: null, newest: null },
  corrections: [],
  starts: [],
  reviews: [],
  turnEnds: []
}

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
    chain = [link(`native-${sessionId}`)]
  }: { workspaceId?: string; chain?: AgentSessionProviderHandleLink[] } = {}
): void {
  records.push(
    agentSessionRecordFixture({
      sessionId,
      provider: 'pi',
      createdAt: START,
      providerHandleChain: chain,
      location: { workspaceId, workspaceKind: 'git-worktree' }
    })
  )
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
      ...TRACE_CATALOG,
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
    list: async (holding: string[] = [], cursor?: string) => {
      const answer = workEvidenceListResult.parse(
        await call('workEvidence.list', { holding, cursor })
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

const hostReader = () =>
  reader(
    workEvidenceOwner({
      chats: async () => ({
        records: () => records,
        facts: {
          of: (id) => facts.get(id) ?? NO_FACTS,
          revision: (id) => JSON.stringify(facts.get(id) ?? null)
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
  grants = { [PLUGIN]: [ALPHA, BETA] }
  traces = new TraceObservationService({
    directory: join(root, 'trace-observation'),
    hostId: async () => 'host',
    consentHost: async () => 'host',
    catalog: async () => TRACE_CATALOG,
    now: () => now
  })
  await traces.start()
  await traces.settled()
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
      list: async () => ({ heads: [], withheld: 0, drop: [] }),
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

it('gives long lists and large records in parts, in one order', async () => {
  const ids = Array.from({ length: 250 }, (_, at) => `chat:${String(at).padStart(3, '0')}`)
  const wide = workClaim('turn', 1)
  const large = {
    ...wide,
    standings: Array.from({ length: 1000 }, (_, at) => ({
      check: `check:${at}:${'x'.repeat(200)}`,
      status: 'passed' as const,
      reason: null
    }))
  }
  const { list, read } = reader({
    list: async () => ({
      heads: ids.map((id) => ({ id, revision: 'a'.repeat(64) })),
      withheld: 0,
      drop: []
    }),
    read: async ({ id }) => ({
      revision: 'a'.repeat(64),
      record: { ...workChat(id), claims: { count: 1, first: large, newest: large } }
    }),
    release: () => {}
  })
  const first = await list()
  const second = await list([], first.cursor ?? undefined)
  expect([...first.records, ...second.records].map(({ id }) => id)).toEqual(ids)
  expect(second.cursor).toBeNull()

  const part = await read(...ids.slice(0, 5))
  expect(part.records.length).toBeGreaterThan(0)
  expect(part.rest).toEqual(ids.slice(part.records.length, 5))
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
    facts.set('worked', { ...NO_FACTS, turnEnds: [START + 4000, START + 6000] })
    facts.set('unused', { ...NO_FACTS, turnEnds: [START + 6000] })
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
    expect(only(await read('chat:unused')).attempts).toMatchObject([
      { origin: 'new', parent: null }
    ])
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

    await enable([READER])
    await spend('one', 'native-one', '2000000', 2)
    expect((await list()).records).not.toEqual(before)
    expect(await traceNow()).toMatchObject({ spend: { prices: [{ micros: 2_000_000 }] } })
  })

  it('lets a trace expire, and calls it expired rather than free', async () => {
    chat('one')
    await enable([READER], { maxAgeDays: 1 })
    await spend('one', 'native-one', '1000000')
    const { read } = hostReader()
    const trace = only(await read('chat:one')).attempts[0]?.trace
    expect(trace).toMatchObject({ retainUntil: now + 24 * 60 * 60_000 })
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
