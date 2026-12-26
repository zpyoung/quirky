import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TRAJECTORY_CAPABILITIES } from '../../../../packages/plugin-sdk/trajectory'
import type { OrchestrationCompatibilityEvidence } from '../../../../shared/orchestration-compatibility-evidence'
import {
  ALPHA,
  ALPHA_WORKSPACE,
  BETA,
  BETA_WORKSPACE,
  FakeExporter,
  toolEvent,
  TRACE_CATALOG
} from '../../../trace-observation/trace-observation-test-fixture'
import { costEvent, usageBody } from '../../../trace-observation/trace-cost-test-fixture'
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
