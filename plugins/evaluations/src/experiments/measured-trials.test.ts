import { expect, it } from 'vitest'
import type { MeasuredBinding, MeasuredTrial } from './measured-approval'
import { bindingDigestOf, bindingProblems } from './measured-approval'
import {
  TRIAL_CONTRACTS,
  trialEnforcesLimits,
  trialGuaranteeProblems,
  type TrialAccessSupport
} from './measured-guarantees'
import { GUARANTEE_SCENARIOS } from './measured-guarantees.fixture'
import {
  measuredLauncher,
  measuredStopOperationId,
  type MeasuredHosts,
  type MeasuredLauncherDeps
} from './measured-launcher'
import {
  abandonDecision,
  drainComplete,
  measuredScorer,
  sealMeasuredTrial,
  type MeasuredSealDeps,
  type SealOutcome
} from './measured-seal'
import type { TrialSend } from './trial-ports'
import type { TrialResult } from './trial-result'
import type { PlannedTrial } from './trial-schedule'

const NOW = 1_700_000_000_000
const CONTRACTS: Readonly<Record<string, number>> = Object.fromEntries(
  TRIAL_CONTRACTS.map((name) => [name, 1])
)
const QUALIFIED_SUPPORT: TrialAccessSupport = {
  isolated: true,
  workspaceWrites: 'confined',
  filesOutsideWorkspace: 'denied',
  hardCostCap: true
}
/** What a current host answers: shell containment is not proven there yet. */
const CURRENT_SUPPORT: TrialAccessSupport = {
  isolated: true,
  workspaceWrites: 'not-confined',
  filesOutsideWorkspace: 'not-denied',
  hardCostCap: false
}

const BINDING: MeasuredBinding = {
  version: 1,
  planDigest: 'a'.repeat(64),
  datasetExperimentId: 'dataset_1',
  agent: 'claude',
  model: 'claude-sonnet',
  effort: 'high',
  costMicros: 5_000_000,
  activeMs: 600_000,
  contracts: { ...CONTRACTS },
  support: {
    isolated: true,
    workspaceWrites: 'confined',
    filesOutsideWorkspace: 'denied',
    hardCostCap: true
  },
  by: { kind: 'user', id: 'owner' },
  at: NOW,
  expiresAt: NOW + 86_400_000,
  state: 'enabled',
  disabledAt: null
}

const TRIAL: PlannedTrial = {
  operationId: 'trial_x',
  blockId: 'block_1',
  armId: 'arm_a',
  caseId: 'case_1',
  repeat: 1,
  ordinal: 0
}

const SEND: TrialSend = {
  operationId: 'evaluations:trial_x:1',
  trial: TRIAL,
  planDigest: BINDING.planDigest,
  limits: {
    currency: 'USD',
    costMicros: BINDING.costMicros,
    activeMs: BINDING.activeMs,
    trialTimeoutMs: BINDING.activeMs,
    maximumRepairs: 0
  },
  expiresAt: NOW + 300_000
}

type ChatSpec = {
  workspaceId: string
  agent: string
  model: string | null | undefined
  effort: string | null | undefined
  prompt: string
  costMicros: number | undefined
  activeMs: number | undefined
  access: string | undefined
}

type FakeChat = {
  spec: ChatSpec
  sessionId: string
  model: string | null
  promptDelivered?: false
  state: 'working' | 'ended' | 'idle'
  agentEnded: boolean
  costMicros: number | null
  costQuality: 'reported' | 'estimated' | 'partial' | 'unavailable'
  isComplete: boolean
  refusal?: { code: 'access_unsupported'; reason: string }
}

/** A controlled host: one chat per operation ID, reused only for the same specification. */
function fakeHosts(initialSupport: TrialAccessSupport) {
  let support = initialSupport
  const chats = new Map<string, FakeChat>()
  const starts: ChatSpec[] = []
  const stops: string[] = []
  let throwAfterRecord = false
  let refusal: { code: string; reason: string } | null = null
  let namedModel: string | null = 'claude-sonnet'
  const specOf = (input: {
    workspaceId: string
    agent: string
    model?: string | null
    effort?: string | null
    prompt: string
    limits?: { costMicros?: number; activeMs?: number }
    access?: string
  }): ChatSpec => ({
    workspaceId: input.workspaceId,
    agent: input.agent,
    model: input.model,
    effort: input.effort,
    prompt: input.prompt,
    costMicros: input.limits?.costMicros,
    activeMs: input.limits?.activeMs,
    access: input.access
  })
  const hosts = {
    accessSupport: async () => ({
      ...support,
      readOnlyTools: ['Read', 'Grep', 'Glob'],
      reason: null
    }),
    startChat: async (input: Parameters<MeasuredHosts['startChat']>[0]) => {
      const spec = specOf(input)
      starts.push(spec)
      const known = chats.get(input.operationId)
      if (known) {
        return JSON.stringify(known.spec) === JSON.stringify(spec)
          ? {
              status: 'started' as const,
              sessionId: known.sessionId,
              agent: known.spec.agent,
              model: known.model,
              startedAt: new Date(NOW).toISOString(),
              ...(known.promptDelivered ? { promptDelivered: false as const } : {})
            }
          : {
              status: 'refused' as const,
              code: 'operation_reused' as const,
              reason: 'This operation already started a session with different settings.'
            }
      }
      if (refusal) {
        return { status: 'refused' as const, code: refusal.code as never, reason: refusal.reason }
      }
      const chat: FakeChat = {
        spec,
        sessionId: `session-${chats.size + 1}`,
        model: namedModel,
        state: 'working',
        agentEnded: false,
        costMicros: 1000,
        costQuality: 'partial',
        isComplete: false
      }
      chats.set(input.operationId, chat)
      if (throwAfterRecord) {
        throwAfterRecord = false
        throw new Error('reply lost')
      }
      return {
        status: 'started' as const,
        sessionId: chat.sessionId,
        agent: chat.spec.agent,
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
        agentEnded: chat.agentEnded,
        startedAt: new Date(NOW).toISOString(),
        endedAt: chat.state === 'ended' ? new Date(NOW + 120_000).toISOString() : null,
        model: chat.model,
        permissionMode: 'ask',
        cost: {
          micros: chat.costMicros,
          currency: chat.costMicros === null ? null : ('USD' as const),
          quality: chat.costQuality,
          isComplete: chat.isComplete
        },
        limits: {
          costMicros: chat.spec.costMicros ?? null,
          costEnforcement: 'between-replies' as const,
          deadlineAt: NOW + (chat.spec.activeMs ?? 0),
          endedBy: null,
          overrunMicros: null
        },
        ...(chat.refusal ? { refusal: chat.refusal } : {}),
        newestTurn:
          chat.state === 'working'
            ? {
                operationId: SEND.operationId,
                finishedAt: null,
                model: chat.model,
                outcome: 'running' as const
              }
            : {
                operationId: SEND.operationId,
                finishedAt: new Date(NOW + 120_000).toISOString(),
                model: chat.model,
                outcome: 'completed' as const
              },
        undelivered: null,
        hasOtherMessages: false
      }
    },
    stop: async ({ operationId, sessionId }: { operationId: string; sessionId: string }) => {
      stops.push(operationId)
      const chat = [...chats.values()].find((item) => item.sessionId === sessionId)
      if (chat) {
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
            agent: chat.spec.agent,
            startedAt: new Date(NOW).toISOString(),
            prompt: 'unconfirmed' as const
          }
        : { state: 'missing' as const }
    }
  }
  return {
    hosts: hosts as unknown as MeasuredHosts,
    chats,
    starts,
    stops,
    loseNextReply: () => {
      throwAfterRecord = true
    },
    refuseStartsWith: (value: { code: string; reason: string } | null) => {
      refusal = value
    },
    nameModels: (model: string | null) => {
      namedModel = model
    },
    setSupport: (next: TrialAccessSupport) => {
      support = next
    }
  }
}

function launcherWith(
  fake: ReturnType<typeof fakeHosts>,
  changes: Partial<MeasuredLauncherDeps> = {}
) {
  const materialized: PlannedTrial[] = []
  const noted: { operationId: string; sessionId: string; problem: string | null }[] = []
  const sealed: string[] = []
  const abandoned: string[] = []
  let prompt = 'setup arm_a\n\ntask case_1'
  const deps: MeasuredLauncherDeps = {
    hosts: fake.hosts,
    contracts: CONTRACTS,
    projectKey: 'project:shop',
    binding: BINDING,
    liveBinding: async () => BINDING,
    now: () => NOW,
    materialize: async (trial) => {
      materialized.push(trial)
      return { hostWorkspaceId: `host-${trial.ordinal}`, prompt }
    },
    noteSession: async (operationId, note) => {
      noted.push({ operationId, sessionId: note.sessionId, problem: note.problem })
    },
    seal: async (reference) => {
      sealed.push(reference)
    },
    abandon: async (operationId) => {
      abandoned.push(operationId)
    },
    ...changes
  }
  return {
    launcher: measuredLauncher(deps),
    materialized,
    noted,
    sealed,
    abandoned,
    setPrompt: (next: string) => {
      prompt = next
    }
  }
}

it('reads every conformance scenario the same way', () => {
  for (const scenario of GUARANTEE_SCENARIOS) {
    expect(
      trialGuaranteeProblems(scenario.contracts, scenario.support).map(({ code }) => code),
      scenario.name
    ).toEqual(scenario.codes)
  }
  expect(trialGuaranteeProblems(CONTRACTS, CURRENT_SUPPORT).map(({ code }) => code)).toEqual([
    'writes_not_confined',
    'files_outside_not_denied',
    'cost_cap_not_hard'
  ])
  expect(trialEnforcesLimits(QUALIFIED_SUPPORT)).toBe(true)
  expect(trialEnforcesLimits(CURRENT_SUPPORT)).toBe(false)
})

it('refuses before any dispatch while the host cannot prove containment', async () => {
  const fake = fakeHosts(CURRENT_SUPPORT)
  const { launcher, materialized } = launcherWith(fake)
  const reply = await launcher.start(SEND)
  expect(reply).toMatchObject({
    status: 'not-started',
    isUnavailable: false,
    reason: { code: 'writes_not_confined' }
  })
  expect(fake.starts).toEqual([])
  expect(materialized).toHaveLength(1)
})

it('starts one isolated chat in the disposable workspace, held to the binding', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  const { launcher, noted } = launcherWith(fake)
  expect(launcher.nature).toBe('measured')
  expect(launcher.enforcesLimits).toBe(true)
  const reply = await launcher.start(SEND)
  expect(reply).toMatchObject({ status: 'started', reference: 'session-1' })
  expect(fake.starts).toEqual([
    {
      workspaceId: 'host-0',
      agent: 'claude',
      model: 'claude-sonnet',
      effort: 'high',
      prompt: 'setup arm_a\n\ntask case_1',
      costMicros: BINDING.costMicros,
      activeMs: BINDING.activeMs,
      access: 'restricted'
    }
  ])
  expect(noted).toEqual([{ operationId: SEND.operationId, sessionId: 'session-1', problem: null }])
})

it('answers a duplicate start with the first chat, and starts nothing new', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  const { launcher } = launcherWith(fake)
  const first = await launcher.start(SEND)
  const second = await launcher.start(SEND)
  expect(second).toEqual(first)
  expect(fake.chats.size).toBe(1)
})

it('restarts the adapter itself and finds the same chat, starting nothing new', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  const first = launcherWith(fake)
  const started = await first.launcher.start(SEND)
  expect(started).toMatchObject({ status: 'started', reference: 'session-1' })

  // A fresh adapter over the same host receipts: no in-memory start state survives the restart.
  const restarted = launcherWith(fake)
  expect(await restarted.launcher.find(SEND.operationId)).toMatchObject({
    status: 'started',
    reference: 'session-1'
  })
  expect(await restarted.launcher.start(SEND)).toEqual(started)
  expect(fake.chats.size).toBe(1)
})

it('re-probes the host after a restart and refuses when its guarantees fell away', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  const first = launcherWith(fake)
  expect(await first.launcher.start(SEND)).toMatchObject({
    status: 'started',
    reference: 'session-1'
  })

  // The restarted adapter holds no captured probe: the host now answers unconfined, so the
  // next send is refused before dispatch and the first chat is untouched.
  fake.setSupport(CURRENT_SUPPORT)
  const restarted = launcherWith(fake)
  const reply = await restarted.launcher.start({
    ...SEND,
    operationId: 'evaluations:trial_x:2'
  })
  expect(reply).toMatchObject({
    status: 'not-started',
    reason: { code: 'writes_not_confined' }
  })
  expect(fake.chats.size).toBe(1)
  expect(await restarted.launcher.find(SEND.operationId)).toMatchObject({
    status: 'started',
    reference: 'session-1'
  })
})

it('finds a chat whose reply was lost after the adapter restarts', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  fake.loseNextReply()
  const first = launcherWith(fake)
  expect(await first.launcher.start(SEND)).toMatchObject({ status: 'unknown' })

  const restarted = launcherWith(fake)
  expect(await restarted.launcher.find(SEND.operationId)).toMatchObject({
    status: 'started',
    reference: 'session-1'
  })
  expect(fake.chats.size).toBe(1)
})

it('spends nothing after the binding is disabled, even for a send captured before', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  let live: MeasuredBinding | null = BINDING
  const { launcher } = launcherWith(fake, { liveBinding: async () => live })
  expect(await launcher.start(SEND)).toMatchObject({ status: 'started' })
  const startsBefore = fake.starts.length

  live = null
  const refusedReply = await launcher.start({ ...SEND, operationId: 'evaluations:trial_x:2' })
  expect(refusedReply).toMatchObject({
    status: 'not-started',
    reason: { code: 'measured_binding_revoked' }
  })
  expect(fake.starts).toHaveLength(startsBefore)
  expect(fake.chats.size).toBe(1)
})

it('refuses a changed spend before dispatch, and calls a reused operation unknown', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  const { launcher, setPrompt } = launcherWith(fake)
  await launcher.start(SEND)
  const changedSpend = await launcher.start({
    ...SEND,
    limits: { ...SEND.limits, costMicros: BINDING.costMicros + 1 }
  })
  expect(changedSpend).toMatchObject({
    status: 'not-started',
    reason: { code: 'measured_spend_changed' }
  })
  setPrompt('a different task')
  expect(await launcher.start(SEND)).toEqual({ status: 'unknown' })
  expect(await launcher.find(SEND.operationId)).toMatchObject({
    status: 'started',
    reference: 'session-1'
  })
  expect(fake.chats.size).toBe(1)
})

it('finds the chat a lost reply started, by the same operation ID', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  fake.loseNextReply()
  const { launcher, noted } = launcherWith(fake)
  expect(await launcher.start(SEND)).toEqual({ status: 'unknown' })
  expect(await launcher.find(SEND.operationId)).toMatchObject({
    status: 'started',
    reference: 'session-1'
  })
  expect(noted).toEqual([{ operationId: SEND.operationId, sessionId: 'session-1', problem: null }])
  expect(await launcher.find('evaluations:absent:1')).toEqual({ status: 'missing' })
})

it('refuses an expired send, a changed plan, and an unprobeable host', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  const { launcher } = launcherWith(fake)
  expect(await launcher.start({ ...SEND, expiresAt: NOW - 1 })).toMatchObject({
    status: 'not-started',
    isUnavailable: false,
    reason: { code: 'measured_send_expired' }
  })
  expect(await launcher.start({ ...SEND, planDigest: 'b'.repeat(64) })).toMatchObject({
    status: 'not-started',
    reason: { code: 'measured_plan_changed' }
  })
  expect(fake.starts).toEqual([])

  const blind = launcherWith(fake, {
    hosts: {
      ...fake.hosts,
      accessSupport: async () => {
        throw new Error('host gone')
      }
    }
  })
  expect(await blind.launcher.start(SEND)).toMatchObject({
    status: 'not-started',
    isUnavailable: true,
    reason: { code: 'measured_support_unknown' }
  })
})

it('maps permanent host refusals to a settled refusal and transient ones to a retry', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  const { launcher } = launcherWith(fake)
  fake.refuseStartsWith({ code: 'limit_unsupported', reason: 'no cost limit for this agent' })
  expect(await launcher.start(SEND)).toMatchObject({
    status: 'not-started',
    isUnavailable: false,
    reason: { code: 'limit_unsupported' }
  })
  fake.refuseStartsWith({ code: 'peer_offline', reason: 'the Mac is asleep' })
  expect(await launcher.start(SEND)).toMatchObject({
    status: 'not-started',
    isUnavailable: true,
    reason: { code: 'peer_offline' }
  })
})

it('records a chat that started on another model instead of counting it', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  fake.nameModels('claude-opus')
  const { launcher, noted } = launcherWith(fake)
  expect(await launcher.start(SEND)).toMatchObject({ status: 'started' })
  expect(noted).toEqual([
    { operationId: SEND.operationId, sessionId: 'session-1', problem: 'model_differs' }
  ])
})

it('seals nothing while running, reports late usage, and stops by its own operation ID', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  const { launcher, sealed } = launcherWith(fake)
  await launcher.start(SEND)
  expect(await launcher.observe('session-1')).toMatchObject({
    status: 'running',
    startedAt: NOW,
    cost: { currency: 'USD', micros: 1000 }
  })
  expect(sealed).toEqual([])

  const chat = fake.chats.get(SEND.operationId)
  if (!chat) {
    throw new Error('no chat')
  }
  chat.state = 'ended'
  chat.agentEnded = true
  chat.costMicros = 2500
  chat.isComplete = false
  expect(await launcher.observe('session-1')).toMatchObject({
    status: 'ended',
    cost: { currency: 'USD', micros: 2500 },
    isFinal: false,
    activeMs: 120_000
  })
  chat.isComplete = true
  chat.costQuality = 'reported'
  expect(await launcher.observe('session-1')).toMatchObject({
    status: 'ended',
    cost: { currency: 'USD', micros: 2500 },
    quality: 'reported',
    isFinal: true
  })
  expect(sealed).toEqual(['session-1', 'session-1'])

  chat.state = 'working'
  chat.agentEnded = false
  expect(await launcher.stop(SEND.operationId, 'session-1')).toEqual({ ended: true })
  expect(fake.stops).toEqual([measuredStopOperationId(SEND.operationId)])
})

const ROW: MeasuredTrial = {
  version: 1,
  experimentId: 'experiment_1',
  sendOperationId: SEND.operationId,
  trialOperationId: TRIAL.operationId,
  ordinal: 0,
  caseId: 'case_1',
  armId: 'arm_a',
  repeat: 1,
  workspaceId: 'workspace-1',
  bindingDigest: 'd'.repeat(64),
  hostWorkspaceId: 'host-0',
  sessionId: 'session-1',
  model: 'claude-sonnet',
  phase: 'running',
  problem: null,
  spendMicros: null,
  durationMs: null,
  inputDigest: null,
  at: NOW
}

function sealFixture(chatChanges: Record<string, unknown> = {}) {
  const row: { current: MeasuredTrial } = { current: { ...ROW } }
  const saved: { row: MeasuredTrial; saved: unknown }[] = []
  const closed: string[] = []
  let collects = 0
  const chat = {
    found: true as const,
    state: 'ended',
    agentEnded: true,
    startedAt: new Date(NOW).toISOString(),
    endedAt: new Date(NOW + 120_000).toISOString(),
    model: 'claude-sonnet',
    permissionMode: 'ask',
    cost: {
      micros: 2500,
      currency: 'USD' as const,
      quality: 'reported' as const,
      isComplete: true
    },
    limits: null,
    newestTurn: {
      operationId: SEND.operationId,
      finishedAt: new Date(NOW + 120_000).toISOString(),
      model: 'claude-sonnet',
      outcome: 'completed' as const
    },
    undelivered: null,
    hasOtherMessages: false,
    ...chatChanges
  }
  let readFailures = 0
  const deps: MeasuredSealDeps = {
    hosts: {
      readChat: async () => {
        if (readFailures > 0) {
          readFailures -= 1
          throw new Error('host unreadable')
        }
        return chat
      },
      stop: async () => ({ status: 'stopped' as const })
    } as unknown as MeasuredSealDeps['hosts'],
    projectKey: 'project:shop',
    loadRow: () => row.current,
    saveRow: (next) => {
      row.current = next
    },
    participantOf: () => ({
      requirements: 'Fix the sum.',
      base: { kind: 'files', files: [{ path: 'sum.ts', text: 'export const sum = 0' }] },
      change: null,
      environment: { runtime: 'node', minimumMajor: 22, notes: null }
    }),
    inputDigestOf: () => 'c'.repeat(64),
    collect: async () => {
      collects += 1
      return { kind: 'patch' as const, patch: 'diff --git a/sum.ts b/sum.ts' }
    },
    saveRecording: (savedRow, savedValue) => {
      saved.push({ row: savedRow, saved: savedValue })
    },
    closeWorkspace: async (workspaceId) => {
      closed.push(workspaceId)
    },
    now: () => NOW + 200_000
  }
  return {
    deps,
    row,
    saved,
    closed,
    chat,
    collects: () => collects,
    failReads: (count: number) => {
      readFailures = count
    }
  }
}

it('seals an ended chat once: recording first, then the workspace closes', async () => {
  const fixture = sealFixture()
  expect(await sealMeasuredTrial(fixture.deps, 'session-1')).toBe('sealed')
  expect(fixture.saved).toEqual([
    {
      row: expect.objectContaining({ ordinal: 0 }),
      saved: {
        change: { kind: 'patch', patch: 'diff --git a/sum.ts b/sum.ts' },
        ended: 'answered',
        durationMs: 120_000,
        spendMicros: 2500,
        inputDigest: 'c'.repeat(64),
        at: NOW + 200_000
      }
    }
  ])
  expect(fixture.row.current).toMatchObject({ phase: 'sealed', spendMicros: 2500 })
  expect(fixture.closed).toEqual(['workspace-1'])
  expect(await sealMeasuredTrial(fixture.deps, 'session-1')).toBe('sealed')
  expect(fixture.collects()).toBe(1)
})

it('spoils a sealed chat the host closed for its tools, and keeps its spend', async () => {
  const fixture = sealFixture({
    refusal: { code: 'access_unsupported', reason: 'the agent had other tools' }
  })
  expect(await sealMeasuredTrial(fixture.deps, 'session-1')).toBe('spoiled')
  expect(fixture.row.current).toMatchObject({
    phase: 'spoiled',
    problem: 'tools_not_limited',
    spendMicros: 2500
  })
  expect(fixture.saved).toEqual([])
  expect(fixture.closed).toEqual(['workspace-1'])
})

it('keeps a trial pending through transient read loss, then seals it when reads return', async () => {
  const fixture = sealFixture()
  fixture.failReads(1)
  expect(await sealMeasuredTrial(fixture.deps, 'session-1')).toBe('pending')
  // Nothing was decided: the row, its reservation and its workspace are exactly as they were.
  expect(fixture.row.current).toMatchObject({ phase: 'running', problem: null })
  expect(fixture.saved).toEqual([])
  expect(fixture.closed).toEqual([])
  expect(await sealMeasuredTrial(fixture.deps, 'session-1')).toBe('sealed')
  expect(fixture.row.current.phase).toBe('sealed')
  expect(fixture.closed).toEqual(['workspace-1'])
})

it('never closes a failed trial workspace until its agent is proven gone', async () => {
  const fixture = sealFixture({ agentEnded: false })
  fixture.row.current = { ...fixture.row.current, phase: 'failed', problem: 'session_lost' }
  expect(await sealMeasuredTrial(fixture.deps, 'session-1')).toBe('failed')
  expect(fixture.closed).toEqual([])
  fixture.chat.agentEnded = true
  expect(await sealMeasuredTrial(fixture.deps, 'session-1')).toBe('failed')
  expect(fixture.closed).toEqual(['workspace-1'])
})

it('stays pending until the agent is gone, however the chat ended', async () => {
  const fixture = sealFixture({ agentEnded: false })
  expect(await sealMeasuredTrial(fixture.deps, 'session-1')).toBe('pending')
  expect(fixture.saved).toEqual([])
  expect(fixture.closed).toEqual([])
})

it('scores a sealed trial with the base scorer and spoils without one', async () => {
  const sealedResult: TrialResult = {
    version: 1,
    operationId: TRIAL.operationId,
    planDigest: BINDING.planDigest,
    status: 'completed',
    inputDigest: 'c'.repeat(64),
    handoffDigest: null,
    isolatedSession: true,
    runtime: { environment: null, providers: null },
    measurements: {},
    constraints: [],
    evidence: [],
    failureReason: null,
    interventionMs: null,
    repairs: null,
    finishedAt: NOW
  }
  let baseCalls = 0
  const scorerFor = (outcome: SealOutcome) =>
    measuredScorer({
      seal: async () => outcome,
      rowFor: () => null,
      base: async () => {
        baseCalls += 1
        return sealedResult
      },
      infrastructure: (trial, problem) => ({
        ...sealedResult,
        operationId: trial.operationId,
        status: 'infrastructure-failed',
        failureReason: problem
      })
    })
  expect(await scorerFor('pending').score(TRIAL, 'session-1')).toBeNull()
  expect(await scorerFor('sealed').score(TRIAL, 'session-1')).toBe(sealedResult)
  expect(baseCalls).toBe(1)
  expect(await scorerFor('spoiled').score(TRIAL, 'session-1')).toMatchObject({
    status: 'infrastructure-failed',
    failureReason: 'session_lost'
  })
})

it('refuses at dispatch when materializing took the send past its expiry', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  let clock = NOW
  const { launcher } = launcherWith(fake, {
    now: () => clock,
    materialize: async (trial) => {
      clock = NOW + 400_000
      return { hostWorkspaceId: `host-${trial.ordinal}`, prompt: 'late' }
    }
  })
  expect(await launcher.start(SEND)).toMatchObject({
    status: 'not-started',
    isUnavailable: false,
    reason: { code: 'measured_send_expired' }
  })
  expect(fake.starts).toEqual([])
})

it('refuses at dispatch when the access probe itself took the send past its expiry', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  let clock = NOW
  const { launcher } = launcherWith(fake, {
    now: () => clock,
    hosts: {
      ...fake.hosts,
      accessSupport: async () => {
        clock = NOW + 400_000
        return { ...QUALIFIED_SUPPORT, readOnlyTools: ['Read', 'Grep', 'Glob'], reason: null }
      }
    }
  })
  expect(await launcher.start(SEND)).toMatchObject({
    status: 'not-started',
    isUnavailable: false,
    reason: { code: 'measured_send_expired' }
  })
  expect(fake.starts).toEqual([])
})

it('refuses a dispatch whose binding was revoked after it was captured', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  const { launcher, abandoned } = launcherWith(fake, { liveBinding: async () => null })
  expect(await launcher.start(SEND)).toMatchObject({
    status: 'not-started',
    isUnavailable: true,
    reason: { code: 'measured_binding_revoked' }
  })
  expect(fake.starts).toEqual([])
  expect(abandoned).toEqual([SEND.operationId])
})

it('refuses a dispatch whose live binding changed since capture, without starting', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  const live = { ...BINDING, agent: 'omp', model: null, effort: null }
  const { launcher, abandoned } = launcherWith(fake, { liveBinding: async () => live })
  expect(await launcher.start(SEND)).toMatchObject({
    status: 'not-started',
    isUnavailable: true,
    reason: { code: 'measured_binding_changed' }
  })
  expect(fake.starts).toEqual([])
  expect(abandoned).toEqual([SEND.operationId])
})

it('refuses when the binding is revoked while the access probe is blocked', async () => {
  const fake = fakeHosts(QUALIFIED_SUPPORT)
  let releaseProbe: () => void = () => {}
  let markEntered: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    releaseProbe = resolve
  })
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve
  })
  let disabled = false
  const { launcher, abandoned } = launcherWith(fake, {
    liveBinding: async () => (disabled ? null : BINDING),
    hosts: {
      ...fake.hosts,
      accessSupport: async () => {
        markEntered()
        await gate
        return { ...QUALIFIED_SUPPORT, readOnlyTools: ['Read', 'Grep', 'Glob'], reason: null }
      }
    }
  })
  const pending = launcher.start(SEND)
  await entered
  disabled = true
  releaseProbe()
  expect(await pending).toMatchObject({
    status: 'not-started',
    isUnavailable: true,
    reason: { code: 'measured_binding_revoked' }
  })
  expect(fake.starts).toEqual([])
  expect(abandoned).toEqual([SEND.operationId])
})

it('resolves abandoned sends only on positive receipt evidence', () => {
  const noSession = { sessionId: null }
  expect(abandonDecision(noSession, 'missing')).toBe('never_sent')
  expect(abandonDecision(noSession, 'started')).toBe('backfill_session')
  expect(abandonDecision(noSession, 'pending')).toBe('keep_unknown')
  expect(abandonDecision(noSession, 'unknown')).toBe('keep_unknown')
  expect(abandonDecision(noSession, null)).toBe('keep_unknown')
  expect(abandonDecision({ sessionId: 'session-1' }, 'missing')).toBe('keep_unknown')
  expect(drainComplete([])).toBe(true)
  expect(drainComplete([{ phase: 'sealed' }, { phase: 'failed' }])).toBe(true)
  expect(drainComplete([{ phase: 'opening' }])).toBe(false)
  expect(drainComplete([{ phase: 'running' }])).toBe(false)
})

it('binds a trial to the immutable approval fields only', () => {
  const digest = bindingDigestOf(BINDING)
  expect(bindingDigestOf({ ...BINDING, state: 'disabling', disabledAt: NOW })).toBe(digest)
  expect(bindingDigestOf({ ...BINDING, agent: 'omp' })).not.toBe(digest)
})

it('names a drifted capability and an unusable timeout in the binding', () => {
  const probe = { contracts: CONTRACTS, support: { ...QUALIFIED_SUPPORT, hardCostCap: false } }
  expect(bindingProblems(BINDING, probe, SEND, NOW).map(({ code }) => code)).toEqual([
    'cost_cap_not_hard',
    'measured_capability_changed'
  ])
  expect(
    bindingProblems(
      BINDING,
      { contracts: CONTRACTS, support: QUALIFIED_SUPPORT },
      SEND,
      NOW + 86_400_001
    ).map(({ code }) => code)
  ).toEqual(['measured_approval_expired'])
  const short = { ...BINDING, activeMs: 5_000 }
  const shortSend = { ...SEND, limits: { ...SEND.limits, activeMs: 5_000 } }
  expect(
    bindingProblems(
      short,
      { contracts: CONTRACTS, support: QUALIFIED_SUPPORT },
      shortSend,
      NOW
    ).map(({ code }) => code)
  ).toContain('measured_time_unsupported')
})
