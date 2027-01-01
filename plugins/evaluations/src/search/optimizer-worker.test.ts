import { expect, it } from 'vitest'
import { z } from 'zod'
import type { JsonValue } from '../evidence/canonical-digest'
import {
  artifact,
  BASELINE,
  candidateFor,
  PROTECTED,
  type Artifact
} from './search-scenario.fixture'
import {
  optimizerStopOperationId,
  optimizerWorker,
  OPTIMIZER_CONTRACTS,
  type OptimizerHosts,
  type OptimizerWorkerDeps
} from './optimizer-worker'
import type { DraftRequest } from './search-ports'

const NOW = 1_700_000_000_000
const CONTRACTS: Readonly<Record<string, number>> = Object.fromEntries(
  OPTIMIZER_CONTRACTS.map((name) => [name, 1])
)
const artifactSchema = z.object({
  stages: z.array(z.object({ id: z.string(), prompt: z.string(), gate: z.string() })),
  scoring: z.string()
})

const requestOf = (change: Partial<DraftRequest> = {}): DraftRequest => ({
  kind: 'draft',
  operationId: 'search:draft:1',
  limits: { costMicros: 500_000, activeMs: 600_000 },
  expiresAt: NOW + 300_000,
  brief: {
    version: 1,
    attemptId: 'attempt_1',
    seed: 'seed_1',
    parentDigest: 'a'.repeat(64),
    targetMetricId: 'hidden-tests-passed',
    stretchTarget: null,
    metrics: [
      {
        id: 'hidden-tests-passed',
        unit: 'tests',
        direction: 'maximize',
        limit: null,
        parentValue: 0.5
      }
    ],
    constraints: ['permissions'],
    allowedChanges: [{ kind: 'prompt', path: '/stages/id=review/prompt' }],
    protectedPaths: ['/scoring'],
    earlierOutcomes: [],
    deadlineAt: NOW + 86_400_000
  },
  model: 'claude-sonnet',
  scratchId: 'scratch_1',
  ...change
})

type FakeChat = {
  operationId: string
  sessionId: string
  workspaceId: string
  agent: string
  model: string | null
  prompt: string
  costMicros: number | undefined
  activeMs: number | undefined
  isolation: string | undefined
  access: string | undefined
  state: 'working' | 'idle' | 'ended'
  agentEnded: boolean
  replyText: string | null
}

/** One chat per operation ID, reused only for the same specification, as a real host does. */
function fakeHosts(seed: readonly FakeChat[] = []) {
  const chats = new Map(seed.map((chat) => [chat.operationId, chat]))
  const starts: FakeChat[] = []
  const stops: string[] = []
  let support = { isolated: true, readOnlyTools: ['Read'] as string[] | null }
  let hardCostCap = true
  let supportGate: Promise<void> | null = null
  let releaseSupport: (() => void) | null = null
  let ignoresStops = false
  const hosts = {
    accessSupport: async () => {
      if (supportGate) {
        await supportGate
      }
      return {
        ...support,
        filesOutsideWorkspace: 'denied' as const,
        workspaceWrites: 'confined' as const,
        hardCostCap,
        reason: null
      }
    },
    startChat: async (input: Parameters<OptimizerHosts['startChat']>[0]) => {
      const known = chats.get(input.operationId)
      if (known) {
        const spec = JSON.stringify({
          workspaceId: known.workspaceId,
          agent: known.agent,
          model: known.model,
          prompt: known.prompt,
          costMicros: known.costMicros,
          activeMs: known.activeMs,
          isolation: known.isolation,
          access: known.access
        })
        const asked = JSON.stringify({
          workspaceId: input.workspaceId,
          agent: input.agent,
          model: input.model ?? null,
          prompt: input.prompt,
          costMicros: input.limits?.costMicros,
          activeMs: input.limits?.activeMs,
          isolation: input.isolation,
          access: input.access
        })
        return spec === asked
          ? {
              status: 'started' as const,
              sessionId: known.sessionId,
              agent: known.agent,
              model: known.model,
              startedAt: new Date(NOW).toISOString()
            }
          : {
              status: 'refused' as const,
              code: 'operation_reused' as const,
              reason: 'This operation already started a session with different settings.'
            }
      }
      const chat: FakeChat = {
        operationId: input.operationId,
        sessionId: `session-${chats.size + 1}`,
        workspaceId: input.workspaceId,
        agent: input.agent,
        model: input.model ?? null,
        prompt: input.prompt,
        costMicros: input.limits?.costMicros,
        activeMs: input.limits?.activeMs,
        isolation: input.isolation,
        access: input.access,
        state: 'working',
        agentEnded: false,
        replyText: null
      }
      chats.set(chat.operationId, chat)
      starts.push(chat)
      return {
        status: 'started' as const,
        sessionId: chat.sessionId,
        agent: chat.agent,
        model: chat.model,
        startedAt: new Date(NOW).toISOString()
      }
    },
    readChat: async ({ sessionId }: { sessionId: string }) => {
      const chat = [...chats.values()].find((item) => item.sessionId === sessionId)
      if (!chat) {
        return { found: false as const }
      }
      return {
        found: true as const,
        state: chat.state,
        agentEnded: chat.state === 'ended',
        startedAt: new Date(NOW).toISOString(),
        endedAt: chat.state === 'ended' ? new Date(NOW + 120_000).toISOString() : null,
        model: chat.model,
        permissionMode: 'ask',
        cost: {
          micros: 2_000,
          currency: 'USD' as const,
          quality: chat.state === 'ended' ? 'reported' : 'partial',
          isComplete: chat.state === 'ended'
        },
        limits: {
          costMicros: chat.costMicros ?? null,
          costEnforcement: 'between-replies' as const,
          deadlineAt: NOW + (chat.activeMs ?? 0),
          endedBy: null,
          overrunMicros: null
        },
        newestTurn:
          chat.state === 'working'
            ? {
                operationId: chat.operationId,
                finishedAt: null,
                model: chat.model,
                outcome: 'running' as const
              }
            : {
                operationId: chat.operationId,
                finishedAt: new Date(NOW + 120_000).toISOString(),
                model: chat.model,
                outcome: 'completed' as const
              },
        undelivered: null,
        hasOtherMessages: false
      }
    },
    readReply: async ({ sessionId }: { sessionId: string }) => {
      const chat = [...chats.values()].find((item) => item.sessionId === sessionId)
      if (!chat) {
        return { found: false as const }
      }
      return {
        found: true as const,
        reply:
          chat.state !== 'working' && chat.replyText !== null
            ? {
                operationId: chat.operationId,
                finishedAt: new Date(NOW + 120_000).toISOString(),
                model: chat.model,
                text: chat.replyText,
                isComplete: true,
                outcome: 'completed' as const
              }
            : null
      }
    },
    stop: async ({ operationId, sessionId }: { operationId: string; sessionId: string }) => {
      stops.push(operationId)
      const chat = [...chats.values()].find((item) => item.sessionId === sessionId)
      if (chat && !ignoresStops) {
        chat.state = 'ended'
        chat.agentEnded = true
      }
      return { status: 'stopped' as const }
    },
    receipt: async ({ operationId }: { operationId: string }) => {
      const chat = chats.get(operationId)
      return chat
        ? {
            state: 'started' as const,
            sessionId: chat.sessionId,
            surface: 'chat' as const,
            agent: chat.agent,
            startedAt: new Date(NOW).toISOString(),
            prompt: 'sent' as const
          }
        : { state: 'missing' as const }
    }
  }
  return {
    hosts: hosts as unknown as OptimizerHosts,
    chats,
    starts,
    stops,
    endChat(sessionId: string, replyText: string, state: 'idle' | 'ended' = 'ended'): void {
      const chat = [...chats.values()].find((item) => item.sessionId === sessionId)
      if (!chat) {
        throw new Error('chat_unknown')
      }
      chat.state = state
      chat.replyText = replyText
    },
    setSupport(next: { isolated: boolean; readOnlyTools: string[] | null }): void {
      support = next
    },
    setHardCostCap(next: boolean): void {
      hardCostCap = next
    },
    holdSupport(): () => void {
      supportGate = new Promise<void>((resolve) => {
        releaseSupport = resolve
      })
      return () => {
        supportGate = null
        releaseSupport?.()
        releaseSupport = null
      }
    },
    setIgnoresStops(next: boolean): void {
      ignoresStops = next
    }
  }
}

type Contexts = Map<string, { request: DraftRequest; artifact: JsonValue }>

function setup(
  fake: ReturnType<typeof fakeHosts>,
  contexts: Contexts = new Map(),
  change: Partial<OptimizerWorkerDeps> = {}
) {
  const closed: string[] = []
  const noted: string[] = []
  const deps: OptimizerWorkerDeps = {
    hosts: fake.hosts,
    contractsOf: () => CONTRACTS,
    projectKey: 'project:shop',
    agent: 'claude',
    model: 'claude-sonnet',
    enforcesLimits: true,
    approvalDigest: 'approval-1',
    liveApproval: async () => ({
      costMicros: 500_000,
      activeMs: 600_000,
      digest: 'approval-1',
      projectKey: 'project:shop',
      agent: 'claude',
      model: 'claude-sonnet'
    }),
    closeScope: async (operationId) => {
      closed.push(operationId)
    },
    now: () => NOW,
    materialize: async (request) => ({ hostWorkspaceId: `host-${request.operationId}` }),
    candidateFor: (content, attemptId) =>
      candidateFor(artifactSchema.parse(content), `draft-${attemptId}`),
    protectedInputsOf: () => PROTECTED,
    contextOf: async (reference) => contexts.get(reference) ?? null,
    noteSession: async (operationId, reference) => {
      noted.push(`${operationId}:${reference}`)
    },
    ...change
  }
  return { worker: optimizerWorker(deps), contexts, noted, closed }
}

const replyOf = (content: Artifact): string =>
  JSON.stringify({
    hypothesis: 'A sharper prompt raises hidden-test passes.',
    expectedTradeoff: 'Same cost, slightly slower.',
    artifact: content
  })

it('starts one isolated read-only chat, and delivers its draft bound to the parent', async () => {
  const fake = fakeHosts()
  const { worker, contexts } = setup(fake)
  const request = requestOf()
  const started = await worker.start(request, BASELINE)
  expect(started).toEqual({ status: 'started', reference: 'session-1' })
  expect(fake.starts).toHaveLength(1)
  const [chat] = fake.starts
  expect(chat.isolation).toBe('no-personal-settings')
  expect(chat.access).toBe('read-only')
  expect(chat.costMicros).toBe(500_000)
  expect(chat.activeMs).toBe(600_000)
  expect(chat.prompt).toContain(JSON.stringify(request.brief))
  expect(chat.prompt).toContain(JSON.stringify(BASELINE))
  expect(chat.prompt).not.toContain('holdout')
  contexts.set('session-1', { request, artifact: BASELINE })
  expect(await worker.observe('session-1')).toMatchObject({ status: 'running', startedAt: NOW })
  const changed = artifact('draft 1')
  fake.endChat('session-1', replyOf(changed))
  expect(await worker.observe('session-1')).toEqual({
    status: 'ended',
    cost: { currency: 'USD', micros: 2_000 },
    quality: 'reported',
    activeMs: 120_000,
    isFinal: true,
    output: {
      draft: candidateFor(changed, 'draft-attempt_1'),
      artifact: changed,
      protectedInputs: PROTECTED
    }
  })
  expect(await worker.stop(request.operationId, 'session-1')).toEqual({ ended: true })
  expect(fake.stops).toEqual([optimizerStopOperationId(request.operationId)])
})

it('ends with no draft when the reply is not one JSON draft answer', async () => {
  const fake = fakeHosts()
  const { worker, contexts } = setup(fake)
  const request = requestOf()
  await worker.start(request, BASELINE)
  contexts.set('session-1', { request, artifact: BASELINE })
  fake.endChat('session-1', 'looks good to me')
  expect(await worker.observe('session-1')).toMatchObject({ status: 'ended', output: null })
})

it('refuses expired, uncontracted and unisolated sends before starting anything', async () => {
  const fake = fakeHosts()
  const expired = setup(fake)
  expect(await expired.worker.start(requestOf({ expiresAt: NOW - 1 }), BASELINE)).toMatchObject({
    status: 'not-started',
    reason: { code: 'optimizer_send_expired' },
    isUnavailable: false
  })
  const uncontracted = setup(fake, new Map(), { contractsOf: () => ({}) })
  expect(await uncontracted.worker.start(requestOf(), BASELINE)).toMatchObject({
    status: 'not-started',
    reason: { code: 'contract_missing', subject: 'sessions.chats' }
  })
  fake.setSupport({ isolated: false, readOnlyTools: ['Read'] })
  expect(
    await fake.hosts.accessSupport({ projectKey: 'project:shop', agent: 'claude' })
  ).toMatchObject({
    isolated: false
  })
  const unisolated = setup(fake)
  expect(await unisolated.worker.isAvailable()).toBe(false)
  expect(await unisolated.worker.start(requestOf(), BASELINE)).toMatchObject({
    status: 'not-started',
    reason: { code: 'optimizer_not_isolated' }
  })
  expect(fake.starts).toHaveLength(0)
})

it('finds the same chat by receipt after the adapter and host restart, starting nothing new', async () => {
  const fake = fakeHosts()
  const first = setup(fake)
  const request = requestOf()
  expect(await first.worker.start(request, BASELINE)).toEqual({
    status: 'started',
    reference: 'session-1'
  })
  first.contexts.set('session-1', { request, artifact: BASELINE })
  const changed = artifact('draft 1')
  fake.endChat('session-1', replyOf(changed))
  // Only what a restarted process could keep survives: saved chats and saved contexts, as JSON.
  const savedChats: FakeChat[] = JSON.parse(JSON.stringify([...fake.chats.values()]))
  const savedContexts: Contexts = new Map(JSON.parse(JSON.stringify([...first.contexts])))
  const revivedFake = fakeHosts(savedChats)
  const revived = setup(revivedFake, savedContexts)
  expect(await revived.worker.find(request.operationId)).toEqual({
    status: 'started',
    reference: 'session-1'
  })
  expect(await revived.worker.observe('session-1')).toMatchObject({
    status: 'ended',
    output: { artifact: changed, protectedInputs: PROTECTED }
  })
  expect(revivedFake.starts).toHaveLength(0)
  expect(revived.noted).toEqual([`${request.operationId}:session-1`])
})

it('never launches billable work without a real cap under the approval', async () => {
  const fake = fakeHosts()
  const { worker, closed } = setup(fake)
  expect(
    await worker.start(requestOf({ limits: { costMicros: 0, activeMs: 600_000 } }), BASELINE)
  ).toMatchObject({
    status: 'not-started',
    reason: { code: 'optimizer_cost_cap_missing' },
    isUnavailable: false
  })
  expect(
    await worker.start(requestOf({ limits: { costMicros: 500_001, activeMs: 600_000 } }), BASELINE)
  ).toMatchObject({
    status: 'not-started',
    reason: { code: 'optimizer_cost_above_approval' }
  })
  expect(
    await worker.start(requestOf({ limits: { costMicros: 500_000, activeMs: 600_001 } }), BASELINE)
  ).toMatchObject({
    status: 'not-started',
    reason: { code: 'optimizer_time_above_approval' }
  })
  expect(fake.starts).toHaveLength(0)
  expect(closed).toEqual([])
})

it('closes the owned folder when the approval is revoked after materializing', async () => {
  const fake = fakeHosts()
  let calls = 0
  const { worker, closed } = setup(fake, new Map(), {
    liveApproval: async () => {
      calls += 1
      return calls === 1
        ? {
            costMicros: 500_000,
            activeMs: 600_000,
            digest: 'approval-1',
            projectKey: 'project:shop',
            agent: 'claude',
            model: 'claude-sonnet'
          }
        : null
    }
  })
  const request = requestOf()
  expect(await worker.start(request, BASELINE)).toMatchObject({
    status: 'not-started',
    reason: { code: 'optimizer_approval_revoked' },
    isUnavailable: true
  })
  expect(closed).toEqual([request.operationId])
  expect(fake.starts).toHaveLength(0)
})

it('fails closed and closes the folder when the host no longer proves a hard cost cap', async () => {
  const fake = fakeHosts()
  fake.setHardCostCap(false)
  const { worker, closed } = setup(fake)
  expect(await worker.isAvailable()).toBe(false)
  const request = requestOf()
  expect(await worker.start(request, BASELINE)).toMatchObject({
    status: 'not-started',
    reason: { code: 'optimizer_cost_cap_not_hard' },
    isUnavailable: false
  })
  expect(closed).toEqual([request.operationId])
  expect(fake.starts).toHaveLength(0)
})

it('closes the owned folder on terminal cleanup, once observably ended', async () => {
  const fake = fakeHosts()
  const { worker, contexts, closed } = setup(fake)
  const request = requestOf()
  await worker.start(request, BASELINE)
  contexts.set('session-1', { request, artifact: BASELINE })
  fake.endChat('session-1', replyOf(artifact('draft 1')))
  expect(await worker.observe('session-1')).toMatchObject({ status: 'ended' })
  expect(closed).toEqual([request.operationId])
})

it('ends an agent that answered before it closes the folder under it', async () => {
  const fake = fakeHosts()
  fake.setIgnoresStops(true)
  const { worker, contexts, closed } = setup(fake)
  const request = requestOf()
  await worker.start(request, BASELINE)
  contexts.set('session-1', { request, artifact: BASELINE })
  fake.endChat('session-1', replyOf(artifact('draft 1')), 'idle')
  expect(await worker.observe('session-1')).toMatchObject({ status: 'running' })
  expect(closed).toEqual([])
  fake.setIgnoresStops(false)
  expect(await worker.observe('session-1')).toMatchObject({
    status: 'ended',
    isFinal: true,
    output: { artifact: artifact('draft 1') }
  })
  expect(closed).toEqual([request.operationId])
  const stop = optimizerStopOperationId(request.operationId)
  expect(fake.stops).toEqual([stop, stop])
})

it('refuses at the deadline itself, never only after it', async () => {
  const fake = fakeHosts()
  const { worker } = setup(fake)
  expect(await worker.start(requestOf({ expiresAt: NOW }), BASELINE)).toMatchObject({
    status: 'not-started',
    reason: { code: 'optimizer_send_expired' }
  })
  expect(fake.starts).toHaveLength(0)
})

it('rejects a request naming another model than the approval bound', async () => {
  const fake = fakeHosts()
  let materialized = false
  const { worker, closed } = setup(fake, new Map(), {
    materialize: async (request) => {
      materialized = true
      return { hostWorkspaceId: `host-${request.operationId}` }
    }
  })
  expect(await worker.start(requestOf({ model: 'other-model' }), BASELINE)).toMatchObject({
    status: 'not-started',
    reason: { code: 'optimizer_model_mismatch' },
    isUnavailable: false
  })
  expect(materialized).toBe(false)
  expect(closed).toEqual([])
  expect(fake.starts).toHaveLength(0)
})

it('stops before starting when the approval is disabled while the probe is outstanding', async () => {
  const fake = fakeHosts()
  let materialized = false
  let live: {
    costMicros: number
    activeMs: number
    digest: string
    projectKey: string
    agent: string
    model: string
  } | null = {
    costMicros: 500_000,
    activeMs: 600_000,
    digest: 'approval-1',
    projectKey: 'project:shop',
    agent: 'claude',
    model: 'claude-sonnet'
  }
  const { worker, closed } = setup(fake, new Map(), {
    materialize: async (request) => {
      materialized = true
      return { hostWorkspaceId: `host-${request.operationId}` }
    },
    liveApproval: async () => live
  })
  const release = fake.holdSupport()
  const request = requestOf()
  const started = worker.start(request, BASELINE)
  for (let flush = 0; flush < 50 && !materialized; flush += 1) {
    await Promise.resolve()
  }
  expect(materialized).toBe(true)
  live = null
  release()
  expect(await started).toMatchObject({
    status: 'not-started',
    reason: { code: 'optimizer_approval_revoked' },
    isUnavailable: true
  })
  expect(closed).toEqual([request.operationId])
  expect(fake.starts).toHaveLength(0)
})

it('stops before starting when the contracts vanish while the probe is outstanding', async () => {
  const fake = fakeHosts()
  let contractsNow: Readonly<Record<string, number>> = CONTRACTS
  let materialized = false
  const { worker, closed } = setup(fake, new Map(), {
    contractsOf: () => contractsNow,
    materialize: async (request) => {
      materialized = true
      return { hostWorkspaceId: `host-${request.operationId}` }
    }
  })
  const release = fake.holdSupport()
  const request = requestOf()
  const started = worker.start(request, BASELINE)
  for (let flush = 0; flush < 50 && !materialized; flush += 1) {
    await Promise.resolve()
  }
  expect(materialized).toBe(true)
  contractsNow = {}
  release()
  expect(await started).toMatchObject({
    status: 'not-started',
    reason: { code: 'contract_missing', subject: 'sessions.chats' }
  })
  expect(closed).toEqual([request.operationId])
  expect(fake.starts).toHaveLength(0)
})

it('does not close the folder while a stopped chat may still be running', async () => {
  const fake = fakeHosts()
  fake.setIgnoresStops(true)
  const { worker, contexts, closed } = setup(fake)
  const request = requestOf()
  await worker.start(request, BASELINE)
  contexts.set('session-1', { request, artifact: BASELINE })
  expect(await worker.stop(request.operationId, 'session-1')).toEqual({ ended: false })
  expect(closed).toEqual([])
})
