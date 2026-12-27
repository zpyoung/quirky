import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TRAJECTORY_CAPABILITIES } from '../../../../packages/plugin-sdk/trajectory'
import type { OrchestrationCompatibilityEvidence } from '../../../../shared/orchestration-compatibility-evidence'
import { testQuirkySessionId } from '../../../../shared/quirky-session-address-test-fixture'
import {
  ALPHA,
  ALPHA_WORKSPACE,
  BETA,
  BETA_WORKSPACE,
  FakeExporter,
  toolEvent,
  TRACE_CATALOG
} from '../../../trace-observation/trace-observation-test-fixture'
import {
  costEvent,
  requestContext,
  usageBody
} from '../../../trace-observation/trace-cost-test-fixture'
import { TraceObservationService } from '../../../trace-observation/trace-observation-service'
import { setTraceObservation } from '../../../trace-observation/runtime-trace-observation'
import { agentSessionCallerProof } from '../../agent-session-caller-proof'
import { RpcDispatcher } from '../dispatcher'
import {
  createSessionCallerHarness,
  isRecord,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  SESSION_Y,
  sessionRecord,
  type SessionCallerHarness
} from '../orchestration-session-caller-test-fixture'
import { TRACE_OBSERVATION_METHODS } from './trace-observation'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../../native-chat/agent-session-wire/structured-agent-session-registry',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getStructuredAgentSessionHost: () => hostRef.current
  })
)

let root: string
let harness: SessionCallerHarness
let dispatcher: RpcDispatcher
let service: TraceObservationService
let exporter: FakeExporter

const alphaSession = {
  agentSessionId: SESSION_X,
  agentSessionProof: agentSessionCallerProof('spawn-owner', SESSION_X)
}
const betaSession = {
  agentSessionId: SESSION_Y,
  agentSessionProof: agentSessionCallerProof('spawn-owner', SESSION_Y)
}

const call = (
  verb: string,
  params: Record<string, unknown>,
  evidence?: OrchestrationCompatibilityEvidence
): Promise<unknown> =>
  dispatcher.dispatch(orchestrationRequest(`traceObservation.${verb}`, params, { evidence }))

async function pairedCall(
  verb: string,
  params: Record<string, unknown>,
  evidence?: OrchestrationCompatibilityEvidence,
  clientKind: 'mobile' | 'runtime' = 'runtime'
): Promise<unknown> {
  const replies: string[] = []
  await dispatcher.dispatchStreaming(
    orchestrationRequest(`traceObservation.${verb}`, params, { evidence }),
    (reply) => replies.push(reply),
    { pairedDeviceId: 'device', clientKind }
  )
  return JSON.parse(replies[0]!)
}

const refused = (response: unknown): boolean => isRecord(response) && response.ok === false

async function startHost({ offline = false } = {}): Promise<void> {
  exporter = new FakeExporter(join(root, 'exporter.json'))
  exporter.offline = offline
  service = new TraceObservationService({
    directory: join(root, 'trace-observation'),
    hostId: async () => 'host-1',
    consentHost: async () => 'host-1',
    catalog: async () => TRACE_CATALOG
  })
  service.connectStore(exporter)
  setTraceObservation(harness.runtime, service)
  await service.start()
  await service.settled()
}

async function openScope(evidence: OrchestrationCompatibilityEvidence) {
  const { collection, scope } = resultOf(
    await call('open', { offer: TRAJECTORY_CAPABILITIES }, evidence)
  )
  if (!isRecord(scope)) {
    throw new Error('expected a scope')
  }
  return {
    collection: String(collection),
    scope: {
      project: String(scope.project),
      host: String(scope.host),
      session: String(scope.session)
    }
  }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'quirky-trace-rpc-'))
  harness = createSessionCallerHarness(hostRef)
  harness.records.set(
    SESSION_X,
    sessionRecord(SESSION_X, { location: { workspaceId: ALPHA_WORKSPACE } })
  )
  harness.records.set(
    SESSION_Y,
    sessionRecord(SESSION_Y, { location: { workspaceId: BETA_WORKSPACE } })
  )
  dispatcher = new RpcDispatcher({ runtime: harness.runtime, methods: TRACE_OBSERVATION_METHODS })
  await startHost()
})

afterEach(() => {
  service.stop()
  harness.close()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

it('keeps two projects apart for sessions and a paired client, through an offline erase and a restart', async () => {
  for (const project of [ALPHA, BETA]) {
    resultOf(await call('enable', { project, agent: 'claude', exportTo: [exporter.id] }))
  }
  const alpha = await openScope(alphaSession)
  const beta = await openScope(betaSession)
  const alphaEvents = [toolEvent('alpha-call', alpha.scope, Date.now())]
  resultOf(
    await call('ingest', { collection: alpha.collection, events: alphaEvents }, alphaSession)
  )
  resultOf(
    await call(
      'ingest',
      { collection: beta.collection, events: [toolEvent('beta-call', beta.scope, Date.now())] },
      betaSession
    )
  )
  await service.settled()

  // Another project's name, cursor or collection gets a session nothing.
  const { cursor } = resultOf(await call('read', {}, alphaSession))
  expect(await call('read', { project: ALPHA }, betaSession)).toMatchObject({
    ok: false,
    error: { data: { reason: 'cross_project' } }
  })
  expect(resultOf(await call('read', { cursor }, betaSession))).toEqual({
    status: 'reset',
    reason: 'unknown_cursor'
  })
  expect(
    refused(
      await call('ingest', { collection: alpha.collection, events: alphaEvents }, betaSession)
    )
  ).toBe(true)
  // A session ID is not a proof, and a paired client can't bring one from another host.
  expect(refused(await call('read', {}, { agentSessionId: SESSION_X }))).toBe(true)
  expect(refused(await pairedCall('read', {}, alphaSession))).toBe(true)
  expect(refused(await pairedCall('ingest', { collection: alpha.collection, events: [] }))).toBe(
    true
  )
  // The person on a paired client reads the project they name.
  expect(resultOf(await pairedCall('read', { project: BETA, agent: 'claude' })).collection).toBe(
    beta.collection
  )

  exporter.offline = true
  const erased = resultOf(await pairedCall('erase', { project: ALPHA, agent: 'claude' }))
  expect(erased).toMatchObject({ deletions: [{ status: 'pending' }], stored: { events: 0 } })

  service.stop()
  await startHost({ offline: true })
  expect(resultOf(await call('status', { project: ALPHA })).scopes).toMatchObject([
    { deletions: [{ status: 'pending' }] }
  ])
  expect(
    refused(
      await call('ingest', { collection: alpha.collection, events: alphaEvents }, alphaSession)
    )
  ).toBe(true)
  const reopened = await openScope(alphaSession)
  expect(
    resultOf(
      await call(
        'ingest',
        {
          collection: reopened.collection,
          events: [toolEvent('alpha-call', reopened.scope, Date.now())]
        },
        alphaSession
      )
    ).receipts
  ).toEqual([{ status: 'rejected', reason: 'erased' }])

  service.stop()
  await startHost()
  expect(resultOf(await call('status', {})).scopes).toMatchObject([
    { project: ALPHA, stored: { events: 0 }, deletions: [{ status: 'complete' }] },
    { project: BETA, stored: { events: 1 }, deletions: [] }
  ])
  expect(exporter.read().exported.map(({ collection }) => collection)).toEqual([beta.collection])
})

it('lets no agent session or agent terminal manage the grant or read as the person', async () => {
  const scope = { project: ALPHA, agent: 'claude' }
  for (const verb of ['enable', 'stop', 'erase', 'status']) {
    const params = verb === 'status' ? {} : scope
    expect(await call(verb, params, alphaSession)).toMatchObject({
      ok: false,
      error: { data: { reason: 'person_only' } }
    })
  }
  vi.spyOn(harness.runtime, 'verifiedTerminalAgent').mockReturnValue({
    agent: 'claude',
    worktreeId: ALPHA_WORKSPACE,
    terminalHandle: 'term_agent',
    paneKey: 'tab:leaf',
    sessionId: undefined,
    processIncarnation: 'process-1'
  })
  expect(await call('enable', scope)).toMatchObject({ ok: false })
  expect(await call('read', scope)).toMatchObject({ ok: false })
  expect((await service.status()).scopes).toEqual([])
})

it('tells what a chat cost to the person on any client, and to a session only of its own project', async () => {
  expect(resultOf(await pairedCall('cost', { session: SESSION_X }))).toEqual({
    status: 'not-observed',
    reason: 'not_enabled'
  })
  for (const project of [ALPHA, BETA]) {
    resultOf(await call('enable', { project, agent: 'claude' }))
  }
  const { collection, scope } = await openScope(alphaSession)
  const event = costEvent(1, usageBody(1, [10, 5, 30, 0]))
  const spent = {
    ...event,
    observedAt: new Date().toISOString(),
    scope: { ...event.scope, ...scope }
  }
  resultOf(await call('ingest', { collection, events: [spent] }, alphaSession))
  await openScope(betaSession)

  // No settings store in this harness: the core report returns with shadow off (retention null).
  const mine = {
    status: 'report',
    report: { collection, total: { requests: 1 }, retention: null }
  }
  expect(resultOf(await pairedCall('cost', { session: SESSION_X }))).toMatchObject(mine)
  expect(resultOf(await call('cost', { project: ALPHA, agent: 'claude' }))).toMatchObject(mine)
  expect(resultOf(await call('cost', {}, alphaSession))).toMatchObject(mine)
  expect(resultOf(await call('cost', {}, betaSession))).toMatchObject({
    report: { total: { requests: 0 } }
  })

  const project = { project: ALPHA, agent: 'claude' }
  expect(resultOf(await pairedCall('cost', project))).toMatchObject(mine)
  expect(
    resultOf(await pairedCall('cost', { session: SESSION_X }, undefined, 'mobile'))
  ).toMatchObject(mine)
  expect(await pairedCall('cost', project, undefined, 'mobile')).toMatchObject({
    ok: false,
    error: { data: { reason: 'chat_only' } }
  })

  for (const params of [{ project: ALPHA }, { session: SESSION_X }]) {
    expect(await call('cost', params, betaSession)).toMatchObject({
      ok: false,
      error: { data: { reason: 'cross_project' } }
    })
  }
  expect(await call('cost', {})).toMatchObject({
    ok: false,
    error: { data: { reason: 'project_required' } }
  })
  expect(refused(await call('cost', { project: ALPHA, agent: 'pi' }))).toBe(true)
})

it('lets the person record retention pins and denials that the cost report then honors', async () => {
  resultOf(await call('enable', { project: ALPHA, agent: 'claude' }))
  const { collection, scope } = await openScope(alphaSession)
  const base = Date.now()
  const raw = (id: string, sequence: number, body: object, context?: unknown) => ({
    version: 1,
    id,
    revision: 1,
    source: { id: 'log-1', epoch: 'epoch-1', sequence },
    observedAt: new Date(base + (sequence - 1) * 1000).toISOString(),
    scope: {
      project: scope.project,
      host: scope.host,
      objectiveRevision: null,
      session: scope.session,
      run: 'run-raw',
      attempt: 'attempt-raw',
      branch: 'main',
      turn: null
    },
    actor: { kind: 'agent', id: null },
    span: `span:${id}`,
    parentSpan: null,
    provenance: { producer: 'test', producerVersion: '1', basis: 'observed' },
    snapshot: null,
    coverage: { status: 'complete', missing: [] },
    ...(context ? { context } : {}),
    ...body
  })
  const resultContext = (kind: string) => ({
    version: 1,
    result: { kind, output: 'diag-out', source: 'diag-1', revision: 'rev-1', characters: 8000 }
  })
  const evicting = requestContext({ said: ['hi'] }, undefined, ['diag-out']).context
  const toolBody = {
    type: 'tool',
    call: 'call-1',
    name: 'bash',
    phase: 'ended',
    outcome: 'success',
    durationMs: 1
  }
  const prefix = [
    raw('e1', 1, toolBody, resultContext('read')),
    raw('e2', 2, usageBody(2, [10000, 5, 0, 0]), evicting),
    raw('e3', 3, toolBody, resultContext('recall')),
    raw('e4', 4, usageBody(4, [10000, 5, 0, 0]), evicting),
    raw('e5', 5, toolBody, resultContext('recall')),
    raw('e6', 6, usageBody(6, [10000, 5, 0, 0])),
    {
      ...raw('e7', 7, {
        type: 'compaction',
        trigger: 'automatic',
        tokensBefore: 50000,
        tokensAfter: 10000,
        outcome: 'success'
      }),
      // A minute out, inside ingest's clock-skew allowance, so attesting after ingest
      // is never future evidence on a slow runner.
      observedAt: new Date(base + 60_000).toISOString()
    }
  ]
  const { receipts } = resultOf(await call('ingest', { collection, events: prefix }, alphaSession))
  expect(receipts).toEqual(prefix.map(() => ({ status: 'accepted', reason: null })))

  // SAFETY: the harness runtime has no settings store; this fake returns only the
  // delegationRouting settings costAnswer reads.
  vi.spyOn(harness.runtime, 'requireStore').mockReturnValue({
    getSettings: () => ({ delegationRouting: { shadowRetention: true } })
  } as unknown as ReturnType<typeof harness.runtime.requireStore>)
  const retentionOf = async (
    params: Record<string, unknown> = { project: ALPHA, agent: 'claude' }
  ) => {
    const { report } = resultOf(await call('cost', params))
    if (!isRecord(report) || !isRecord(report.retention)) {
      throw new Error('expected a retention report')
    }
    return report.retention
  }

  const unattested = await retentionOf()
  expect(unattested.suggestion).toBe('none')
  expect(unattested.missing).toContain('pin_evidence_unavailable')

  const sessionZ = testQuirkySessionId('9b2d4f61-3c8e-4a57-b206-5d7e1f3a8c49')
  harness.records.set(
    sessionZ,
    sessionRecord(sessionZ, { location: { workspaceId: ALPHA_WORKSPACE } })
  )
  const chatStanding = resultOf(
    await call('setRetentionControl', {
      project: ALPHA,
      agent: 'claude',
      session: SESSION_X,
      branch: 'main',
      pinnedOutputs: ['diag-out'],
      deniedOutputs: [],
      expectedRevision: 0
    })
  )
  expect(chatStanding).toMatchObject({
    revision: 1,
    active: true,
    pinnedOutputs: [expect.stringMatching(/^fp:/)]
  })
  expect(chatStanding.session).toMatch(/^fp:/)
  const chatCost = await retentionOf({ session: SESSION_X })
  expect(chatCost.suggestion).toBe('defer_eviction')
  expect(chatCost.reasons).toContain('pinned_evicted')
  const projectCost = await retentionOf()
  expect(projectCost.suggestion).toBe('none')
  expect(projectCost.missing).toContain('pin_evidence_unavailable')
  const otherChat = await retentionOf({ session: sessionZ })
  expect(otherChat.suggestion).toBe('none')
  expect(otherChat.missing).toContain('pin_evidence_unavailable')

  const control = { project: ALPHA, agent: 'claude', branch: 'main' }
  const scopeOnly = { project: ALPHA, agent: 'claude' }
  expect(
    await call(
      'setRetentionControl',
      { ...control, pinnedOutputs: [], deniedOutputs: [], expectedRevision: 0 },
      alphaSession
    )
  ).toMatchObject({
    ok: false,
    error: { data: { reason: 'person_only' } }
  })
  expect(
    resultOf(
      await call('setRetentionControl', {
        ...control,
        pinnedOutputs: [],
        deniedOutputs: [],
        expectedRevision: 0
      })
    )
  ).toMatchObject({
    revision: 1,
    active: true,
    branch: expect.stringMatching(/^fp:[0-9a-f]{32}$/),
    session: null,
    pinnedOutputs: [],
    deniedOutputs: []
  })
  expect((await retentionOf()).suggestion).toBe('defer_eviction')

  expect(
    await call('setRetentionControl', {
      ...control,
      pinnedOutputs: [],
      deniedOutputs: [],
      expectedRevision: 0
    })
  ).toMatchObject({
    ok: false,
    error: { data: { reason: 'retention_control_revision_conflict' } }
  })

  resultOf(
    await call('setRetentionControl', {
      ...control,
      pinnedOutputs: [],
      deniedOutputs: ['diag-out'],
      expectedRevision: 1
    })
  )
  const denied = await retentionOf()
  expect(denied.suggestion).toBe('none')
  expect(denied.shadowReplay).toMatchObject({ proposed: null, reason: 'withheld_reference' })

  resultOf(
    await call('setRetentionControl', {
      ...control,
      pinnedOutputs: ['diag-out'],
      deniedOutputs: [],
      expectedRevision: 2
    })
  )
  const pinned = await retentionOf()
  expect(pinned.suggestion).toBe('defer_eviction')
  expect(pinned.reasons).toContain('pinned_evicted')

  // Roundtrip through the listed handles, exactly as the CLI copies them: the stored
  // page names the chat by its fingerprinted session handle, and that handle must
  // address the same row the chat cost reads.
  const page = resultOf(await call('read', { project: ALPHA, agent: 'claude', collection }))
  if (!Array.isArray(page.events) || !isRecord(page.contexts)) {
    throw new Error('expected a stored page')
  }
  let listedSession = ''
  let listedBranch = ''
  let listedOutput = ''
  for (const entry of page.events) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !isRecord(entry.scope)) {
      continue
    }
    const context = page.contexts[entry.id]
    if (!isRecord(context) || !isRecord(context.result)) {
      continue
    }
    if (
      typeof entry.scope.session === 'string' &&
      typeof entry.scope.branch === 'string' &&
      typeof context.result.output === 'string'
    ) {
      listedSession = entry.scope.session
      listedBranch = entry.scope.branch
      listedOutput = context.result.output
      break
    }
  }
  expect(listedOutput).toMatch(/^fp:/)
  const inspected = resultOf(
    await call('retentionControl', { project: ALPHA, agent: 'claude', session: listedSession })
  )
  expect(inspected).toMatchObject({
    revision: 1,
    session: listedSession,
    pinnedOutputs: [listedOutput]
  })
  expect(
    resultOf(
      await call('clearRetentionControl', {
        project: ALPHA,
        agent: 'claude',
        session: listedSession,
        expectedRevision: 1
      })
    )
  ).toMatchObject({ revision: 2, active: false })
  const clearedChat = await retentionOf({ session: SESSION_X })
  expect(clearedChat.suggestion).toBe('none')
  expect(clearedChat.missing).toContain('pin_evidence_unavailable')
  resultOf(
    await call('setRetentionControl', {
      project: ALPHA,
      agent: 'claude',
      session: listedSession,
      branch: listedBranch,
      pinnedOutputs: [listedOutput],
      deniedOutputs: [],
      expectedRevision: 2
    })
  )
  const relisted = await retentionOf({ session: SESSION_X })
  expect(relisted.suggestion).toBe('defer_eviction')
  expect(relisted.reasons).toContain('pinned_evicted')
  resultOf(
    await call('setRetentionControl', {
      project: ALPHA,
      agent: 'claude',
      session: listedSession,
      branch: 'dev',
      pinnedOutputs: [listedOutput],
      deniedOutputs: [],
      expectedRevision: 3
    })
  )
  const wrongBranch = await retentionOf({ session: SESSION_X })
  expect(wrongBranch.suggestion).toBe('none')
  expect(wrongBranch.missing).toContain('pin_denial_branch_mismatch')
  resultOf(
    await call('setRetentionControl', {
      project: ALPHA,
      agent: 'claude',
      session: listedSession,
      branch: listedBranch,
      pinnedOutputs: ['fp:00000000000000000000000000000000'],
      deniedOutputs: [],
      expectedRevision: 4
    })
  )
  const unbound = await retentionOf({ session: SESSION_X })
  expect(unbound.suggestion).toBe('none')
  expect(unbound.missing).toContain('pin_denial_binding_stale')
  expect(
    await call('retentionControl', {
      project: ALPHA,
      agent: 'claude',
      collection: 'missing-collection',
      session: listedSession
    })
  ).toMatchObject({
    ok: false,
    error: { data: { reason: 'collection_closed' } }
  })

  expect(await call('clearRetentionControl', { ...scopeOnly, expectedRevision: 2 })).toMatchObject({
    ok: false,
    error: { data: { reason: 'retention_control_revision_conflict' } }
  })
  expect(
    resultOf(await call('clearRetentionControl', { ...scopeOnly, expectedRevision: 3 }))
  ).toMatchObject({ revision: 4, active: false, pinnedOutputs: [], deniedOutputs: [] })
  const cleared = await retentionOf()
  expect(cleared.suggestion).toBe('none')
  expect(cleared.missing).toContain('pin_evidence_unavailable')
  expect(
    await call('setRetentionControl', {
      ...control,
      pinnedOutputs: [],
      deniedOutputs: [],
      expectedRevision: 3
    })
  ).toMatchObject({
    ok: false,
    error: { data: { reason: 'retention_control_revision_conflict' } }
  })
  resultOf(
    await call('setRetentionControl', {
      ...control,
      pinnedOutputs: [],
      deniedOutputs: [],
      expectedRevision: 4
    })
  )
  expect((await retentionOf()).suggestion).toBe('defer_eviction')

  resultOf(await call('stop', { project: ALPHA, agent: 'claude' }))
  const revoked = await retentionOf()
  expect(revoked.suggestion).toBe('none')
  expect(revoked.missing).toContain('grant_revoked')
})
