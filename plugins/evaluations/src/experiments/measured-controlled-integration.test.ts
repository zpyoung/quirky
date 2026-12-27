import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { afterEach, expect, it } from 'vitest'
import { openDatasetFixture, smallCase } from '../contracts/dataset-fixture'
import { decisionReason } from '../evidence/evidence-records'
import { readableRecords } from '../records/readable-records.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import { attemptPlan } from './attempt-folders'
import { loadRecorded, recordedStore, type RecordedStore } from './attempt-recording'
import { addPlan, approvePlan, previewPlan, subjectsOf } from './experiment-approval'
import { openRun } from './experiment-run'
import {
  advanceExperiment,
  cancelExperiment,
  openExperiment,
  type ExperimentPorts
} from './experiment-runner'
import { fixtureCases, fixtureDigest, fixturePlan, fixtureResult } from './experiment-fixtures'
import { storedVerdicts } from './experiment-results'
import {
  forgetTestPasses,
  runHiddenTestsOf,
  testResults,
  testedAs,
  type OpenStore
} from './hidden-test-scorer'
import {
  bindingDigestOf,
  loadMeasuredBinding,
  MEASURED_APPROVAL_MS,
  saveMeasuredBinding,
  type MeasuredBinding,
  type MeasuredTrial
} from './measured-approval'
import { TRIAL_CONTRACTS, type TrialAccessSupport } from './measured-guarantees'
import { measuredLauncher, type MeasuredHosts } from './measured-launcher'
import { measuredScorer } from './measured-seal'
import {
  advanceMeasured,
  approveMeasuredRun,
  forgetMeasuredPasses,
  type MeasuredStepContext
} from './measured-step'
import { planFile, person } from './recorded-experiment.fixture'
import { recordedPlanSchema } from './recorded-plan'
import { trialOperationId } from './trial-budget'
import { trialLedgerSchema } from './trial-ledger-schema'
import { experimentUsage, trialEvidence } from './trial-ledger'
import type { PlannedTrial } from './trial-schedule'

/**
 * Disposable controlled integration for measured trials (FAB-311, FAB-26), private to this
 * repository's tests: the production adapter, ledger, runner, sealing and hidden tests run
 * for real over a controlled fake sessions host that starts no agent and spends nothing. One
 * test closes the file-backed database mid-pair and reopens it with a reacquired vault and a
 * receipt-backed rebuilt host, so only durable facts and the test clock survive. Nothing here
 * is provider evidence or a live qualification claim.
 */
const CONTRACTS = Object.fromEntries(TRIAL_CONTRACTS.map((name) => [name, 1]))
const QUALIFIED: TrialAccessSupport = {
  isolated: true,
  workspaceWrites: 'confined',
  filesOutsideWorkspace: 'denied',
  hardCostCap: true
}
const CURRENT: TrialAccessSupport = {
  isolated: true,
  workspaceWrites: 'not-confined',
  filesOutsideWorkspace: 'not-denied',
  hardCostCap: false
}
const MODEL = 'claude-sonnet'
type AgentScript = {
  writeAnswer?: number | null
  costMicros?: number | null
  costQuality?: 'reported' | 'estimated'
  isComplete?: boolean
  endedBy?: 'time' | 'cost' | null
  refusal?: boolean
  holdOpen?: boolean
  correctToMicros?: number
}
type ScriptFor = (input: { arm: string; family: string; initial: number }) => AgentScript
type StartedSpec = {
  operationId: string
  workspaceId: string
  agent: string
  model: string | null | undefined
  effort: string | null | undefined
  prompt: string
  costMicros: number | undefined
  activeMs: number | undefined
  access: string | undefined
}
type ControlledChat = {
  spec: StartedSpec
  sessionId: string
  script: AgentScript
  startedAt: number
  stopped: boolean
  endedReads: number
  promptSeen: string
  filesSeen: string
}
async function participantFiles(root: string) {
  const parts: string[] = []
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === '.git') {
        continue
      }
      const at = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(at)
      } else {
        parts.push(`${entry.name}:${await readFile(at, 'utf8').catch(() => '')}`)
      }
    }
  }
  await walk(root).catch(() => {})
  return parts.join('\n')
}
type StartInput = MeasuredHosts['startChat'] extends (input: infer I) => unknown ? I : never
function controlledSessions(
  registry: { hostWorkspaceId: string; path: string }[],
  scriptFor: ScriptFor,
  seeded: ControlledChat[] = []
) {
  const starts: StartedSpec[] = []
  const chats: ControlledChat[] = seeded.map((chat) => ({
    ...chat,
    spec: { ...chat.spec },
    script: { ...chat.script }
  }))
  const stops: string[] = []
  let loseNext = false
  const startedReply = (chat: ControlledChat) => ({
    status: 'started' as const,
    sessionId: chat.sessionId,
    agent: chat.spec.agent,
    model: MODEL,
    startedAt: new Date(chat.startedAt).toISOString()
  })
  const hosts: MeasuredHosts = {
    accessSupport: async () => ({
      ...QUALIFIED,
      readOnlyTools: ['Read', 'Grep', 'Glob'],
      reason: null
    }),
    startChat: async (input: StartInput) => {
      const spec: StartedSpec = {
        operationId: input.operationId,
        workspaceId: input.workspaceId,
        agent: input.agent,
        model: input.model,
        effort: input.effort,
        prompt: input.prompt,
        costMicros: input.limits?.costMicros,
        activeMs: input.limits?.activeMs,
        access: input.access
      }
      starts.push(spec)
      const known = chats.find((chat) => chat.spec.operationId === input.operationId)
      if (known) {
        return JSON.stringify(known.spec) === JSON.stringify(spec)
          ? startedReply(known)
          : { status: 'refused' as const, code: 'operation_reused' as const, reason: 'reused' }
      }
      if (input.limits?.costMicros === undefined) {
        return {
          status: 'refused' as const,
          code: 'limit_unsupported' as const,
          reason: 'no cost limit'
        }
      }
      const path = registry.find((entry) => entry.hostWorkspaceId === input.workspaceId)?.path
      if (!path) {
        return {
          status: 'refused' as const,
          code: 'access_unsupported' as const,
          reason: 'unhosted folder'
        }
      }
      const repo = join(path, 'repository')
      const arm = /Use the (\w+) setup\./.exec(input.prompt)?.[1] ?? ''
      const family = /(\w+)\(\) returns/.exec(input.prompt)?.[1] ?? ''
      const before = await readFile(join(repo, 'answer.js'), 'utf8').catch(() => '')
      const initial = Number(/=> (\d+)/.exec(before)?.[1] ?? '0')
      const filesSeen = await participantFiles(repo)
      const script = scriptFor({ arm, family, initial })
      if (script.writeAnswer != null) {
        await writeFile(
          join(repo, 'answer.js'),
          `export const ${family} = () => ${script.writeAnswer}\n`
        )
      }
      const chat: ControlledChat = {
        spec,
        sessionId: `session-${chats.length + 1}`,
        script,
        startedAt: Date.now(),
        stopped: false,
        endedReads: 0,
        promptSeen: input.prompt,
        filesSeen
      }
      chats.push(chat)
      if (loseNext) {
        loseNext = false
        throw new Error('reply lost')
      }
      return startedReply(chat)
    },
    readChat: async ({ sessionId }: { sessionId: string }) => {
      const chat = chats.find((item) => item.sessionId === sessionId)
      if (!chat) {
        return { found: false as const }
      }
      const ended = chat.script.refusal === true || chat.stopped || chat.script.holdOpen !== true
      if (ended) {
        chat.endedReads += 1
      }
      const corrected = chat.script.correctToMicros !== undefined && chat.endedReads > 1 && ended
      const costMicros = corrected
        ? (chat.script.correctToMicros ?? null)
        : (chat.script.costMicros ?? 1000)
      const endedAt = ended ? new Date(chat.startedAt + 120000).toISOString() : null
      return {
        found: true as const,
        state: ended ? ('ended' as const) : ('working' as const),
        agentEnded: ended,
        startedAt: new Date(chat.startedAt).toISOString(),
        endedAt,
        model: MODEL,
        permissionMode: 'ask',
        cost: {
          micros: costMicros,
          currency: costMicros === null ? null : ('USD' as const),
          quality: corrected ? ('reported' as const) : (chat.script.costQuality ?? 'reported'),
          isComplete: corrected ? true : (chat.script.isComplete ?? true)
        },
        limits: {
          costMicros: chat.spec.costMicros ?? null,
          costEnforcement: 'between-replies' as const,
          deadlineAt: null,
          endedBy: ended && chat.script.refusal !== true ? (chat.script.endedBy ?? null) : null,
          overrunMicros: null
        },
        ...(chat.script.refusal === true
          ? { refusal: { code: 'access_unsupported' as const, reason: 'tools beyond workspace' } }
          : {}),
        newestTurn: ended
          ? {
              operationId: chat.spec.operationId,
              finishedAt: endedAt,
              model: MODEL,
              outcome: chat.script.refusal === true ? ('failed' as const) : ('completed' as const)
            }
          : {
              operationId: chat.spec.operationId,
              finishedAt: null,
              model: MODEL,
              outcome: 'running' as const
            },
        undelivered: null,
        hasOtherMessages: false
      }
    },
    stop: async ({ operationId, sessionId }: { operationId: string; sessionId: string }) => {
      stops.push(operationId)
      const chat = chats.find((item) => item.sessionId === sessionId)
      if (chat) {
        chat.stopped = true
      }
      return { status: 'stopped' as const }
    },
    receipt: async ({ operationId }: { operationId: string }) => {
      const chat = chats.find((entry) => entry.spec.operationId === operationId)
      return chat
        ? {
            state: 'started' as const,
            sessionId: chat.sessionId,
            surface: 'chat' as const,
            agent: chat.spec.agent,
            startedAt: new Date(chat.startedAt).toISOString(),
            prompt: 'unconfirmed' as const
          }
        : { state: 'missing' as const }
    }
  }
  return {
    hosts,
    starts,
    chats,
    stops,
    loseNextReply: () => {
      loseNext = true
    }
  }
}
const cleanups: { root?: string; folders: string[]; db: EvaluationsDb }[] = []
afterEach(async () => {
  forgetMeasuredPasses()
  forgetTestPasses()
  for (const cleanup of cleanups.splice(0)) {
    cleanup.db.close()
    for (const folder of cleanup.folders) {
      await rm(folder, { recursive: true, force: true })
    }
    if (cleanup.root) {
      await rm(cleanup.root, { recursive: true, force: true })
    }
  }
})
type PlanChange = typeof planFile extends (change: infer C) => unknown ? C : never
async function openMeasuredFixture(scriptFor: ScriptFor, options?: { hostFolders?: boolean }) {
  const root = await mkdtemp(join(tmpdir(), 'measured-controlled-'))
  const projectKey = 'project:shop'
  const registry: { hostWorkspaceId: string; path: string }[] = []
  const hostFolders =
    options?.hostFolders === false
      ? null
      : {
          create: async (name: string) => {
            const path = join(root, `host-${name}`)
            await mkdir(path, { recursive: true })
            registry.push({ hostWorkspaceId: `host-${name}`, path })
            return { path, hostWorkspaceId: `host-${name}` }
          }
        }
  const storedSecrets = new Map()
  const secrets: Context['secrets'] = {
    get: async (key) => ({ value: storedSecrets.get(key) ?? null }),
    set: async (key, value) => {
      storedSecrets.set(key, value)
      return { ok: true }
    },
    delete: async (key) => {
      storedSecrets.delete(key)
      return { ok: true }
    }
  }
  const dbDirectory = join(root, 'profile')
  let db = new EvaluationsDb(dbDirectory)
  let datasets = await openDatasetFixture(db, projectKey, hostFolders, secrets)
  let store = recordedStore(datasets)
  let sessions = controlledSessions(registry, scriptFor)
  const cleanup = { root, folders: [] as string[], db }
  cleanups.push(cleanup)
  datasets.admit(smallCase('alpha', 'defect'))
  datasets.admit(smallCase('alpha', 'clean-control'))
  datasets.partitions.freeze({ alpha: 'development' }, 'owner')
  const clock = { time: Date.now() }
  let addedCount = 0
  const add = (change?: PlanChange) => {
    addedCount += 1
    const file = recordedPlanSchema.parse(planFile(change ?? {}))
    return addPlan(store, { operationId: `plan-${addedCount}`, file, by: person }, Date.now())
  }
  const approved = (change?: PlanChange) => {
    const id = add(change)
    const { digest } = previewPlan(store, loadRecorded(store, id).value, Date.now())
    approvePlan(store, id, { shownDigest: digest, by: person }, Date.now())
    return id
  }
  const approveMeasured = (
    id: string,
    probe?: { contracts: typeof CONTRACTS; support: TrialAccessSupport }
  ) =>
    approveMeasuredRun(
      store,
      id,
      probe ?? { contracts: CONTRACTS, support: QUALIFIED },
      { agent: 'claude', model: MODEL, effort: 'high' },
      person
    )
  async function restart(id: string) {
    const durable = sessions.chats
    await runHiddenTestsOf(openStore, projectKey, id)
    db.close()
    forgetMeasuredPasses()
    forgetTestPasses()
    db = new EvaluationsDb(dbDirectory)
    cleanup.db = db
    datasets = await openDatasetFixture(db, projectKey, hostFolders, secrets)
    store = recordedStore(datasets)
    sessions = controlledSessions(registry, scriptFor, durable)
  }
  const context = (): MeasuredStepContext => ({ sessions: sessions.hosts, contracts: CONTRACTS })
  const openStore: OpenStore = async (work) => work(store)
  async function advance(id: string, passes = 1) {
    let pass = 0
    while (pass !== passes) {
      pass += 1
      clock.time += 60000
      await advanceMeasured(
        openStore,
        projectKey,
        id,
        { now: () => clock.time, deadline: clock.time + 60000 },
        context()
      )
      await runHiddenTestsOf(openStore, projectKey, id)
    }
  }
  async function advanceUntilClosed(id: string, maxPasses = 60) {
    let pass = 0
    while (pass !== maxPasses) {
      pass += 1
      await advance(id, 1)
      if (!loadRecorded(store, id).isOpen) {
        return true
      }
    }
    return false
  }
  const inputDigests = (id: string) => {
    const datasetExperimentId = loadRecorded(store, id).value.approval?.datasetExperimentId ?? ''
    return datasets.experiments.evaluatorTasks(datasetExperimentId).map((task) => task.inputDigest)
  }
  return {
    get store() {
      return store
    },
    get sessions() {
      return sessions
    },
    get db() {
      return db
    },
    clock,
    approved,
    approveMeasured,
    advance,
    advanceUntilClosed,
    restart,
    inputDigests,
    projectKey
  }
}
function evidenceFor(store: RecordedStore, id: string, armId: string, kind: string) {
  const plan = attemptPlan(store, id)
  if (!plan) {
    throw new Error('experiment_not_approved')
  }
  const caseId = plan.run.frozen.plan.cases.find((entry) => entry.kind === kind)?.caseId
  return trialEvidence(plan.run.frozen, plan.ledger).find(
    (entry) => entry.trial.armId === armId && entry.trial.caseId === caseId
  )
}
it('runs defect and clean cases through the measured adapter in disposable workspaces', async () => {
  const fixture = await openMeasuredFixture(({ arm, initial }) =>
    arm === 'shorter'
      ? initial === 2
        ? {
            writeAnswer: 1,
            costMicros: 1000,
            correctToMicros: 1500,
            isComplete: false,
            costQuality: 'estimated' as const
          }
        : { writeAnswer: 1, costMicros: 1000 }
      : { writeAnswer: null, costMicros: 1000 }
  )
  const id = fixture.approved({ minimumEvidence: { units: 2, maximumOmittedShare: 0 } })
  const digestsBefore = fixture.inputDigests(id)
  expect(fixture.approveMeasured(id)).toEqual([])
  const bindingBefore = loadMeasuredBinding(fixture.store, id)
  fixture.sessions.loseNextReply()
  await fixture.advance(id, 1)
  const lostReply = fixture.sessions.chats[0]
  const startsBeforeRestart = fixture.sessions.starts.length
  await fixture.restart(id)
  const bindingAfter = loadMeasuredBinding(fixture.store, id)
  expect(bindingAfter).toEqual(bindingBefore)
  if (!bindingAfter) {
    throw new Error('measured_binding_missing')
  }
  expect(bindingDigestOf(bindingAfter)).toBe(bindingBefore ? bindingDigestOf(bindingBefore) : '')
  expect(bindingAfter.expiresAt - bindingAfter.at).toBeGreaterThanOrEqual(
    MEASURED_APPROVAL_MS - 1000
  )
  expect(bindingAfter.expiresAt - bindingAfter.at).toBeLessThanOrEqual(MEASURED_APPROVAL_MS + 1000)
  expect(bindingAfter.at).toBeLessThanOrEqual(fixture.clock.time)
  expect(bindingAfter.expiresAt).toBeGreaterThan(fixture.clock.time)
  const recovered = fixture.sessions.chats.find(
    (chat) => chat.spec.operationId === lostReply?.spec.operationId
  )
  expect(recovered?.startedAt).toBe(lostReply?.startedAt)
  expect(fixture.sessions.starts).toHaveLength(0)
  expect(startsBeforeRestart).toBeGreaterThan(0)
  const closed = await fixture.advanceUntilClosed(id)
  expect(
    closed,
    `starts=${fixture.sessions.starts.length} chats=${fixture.sessions.chats.length}`
  ).toBe(true)
  for (const start of fixture.sessions.starts) {
    expect(start.access).toBe('restricted')
    expect(start.costMicros).toBe(5000000)
    expect(start.activeMs).toBe(600000)
  }
  expect(fixture.sessions.chats).toHaveLength(4)
  const chats = fixture.sessions.chats
  expect(new Set(chats.map((chat) => chat.spec.workspaceId)).size).toBe(4)
  expect(new Set(chats.map((chat) => chat.spec.operationId)).size).toBe(4)
  for (const chat of chats) {
    expect(chat.promptSeen).not.toContain('hidden.js')
    expect(chat.promptSeen).not.toContain('QUIRKY_CHECK_REPORT')
    expect(chat.filesSeen).not.toContain('hidden.js')
    expect(chat.filesSeen).not.toContain('QUIRKY_CHECK_REPORT')
    const foreign = chat.promptSeen.startsWith('Use the current')
      ? 'shorter setup'
      : 'current setup'
    expect(chat.promptSeen).not.toContain(foreign)
  }
  const { store } = fixture
  expect(evidenceFor(store, id, 'current', 'defect')).toMatchObject({
    result: { status: 'completed', measurements: { 'hidden-tests-passed': { value: 0 } } }
  })
  expect(evidenceFor(store, id, 'shorter', 'defect')).toMatchObject({
    result: { status: 'completed', measurements: { 'hidden-tests-passed': { value: 1 } } },
    usage: { costMicros: 1500 }
  })
  expect(evidenceFor(store, id, 'current', 'clean-control')).toMatchObject({
    result: { status: 'completed', measurements: { 'hidden-tests-passed': { value: 1 } } }
  })
  expect(evidenceFor(store, id, 'shorter', 'clean-control')).toMatchObject({
    result: { status: 'completed', measurements: { 'hidden-tests-passed': { value: 1 } } }
  })
  const plan = attemptPlan(store, id)
  if (!plan) {
    throw new Error('experiment_not_approved')
  }
  expect(experimentUsage(plan.ledger)).toMatchObject({ spentMicros: 4500 })
  const verdicts = storedVerdicts(store.records, store.projectKey, plan.run.frozen.digest)
  expect(verdicts).toHaveLength(1)
  expect(verdicts[0]).toMatchObject({
    nature: 'measured',
    origin: 'launched',
    coverage: { completePairs: 2, omittedPairs: 0 }
  })
  expect(fixture.inputDigests(id)).toEqual(digestsBefore)
})
it('keeps timeout and spoiled trials charged, scores the timeout and never tests the spoiled change', async () => {
  const fixture = await openMeasuredFixture(({ arm, initial }) => {
    if (arm === 'current') {
      return { writeAnswer: null, costMicros: 1000 }
    }
    return initial === 2
      ? { writeAnswer: 1, costMicros: 1000, endedBy: 'time' as const }
      : { writeAnswer: 1, costMicros: 1000, refusal: true }
  })
  const id = fixture.approved({ minimumEvidence: { units: 2, maximumOmittedShare: 0 } })
  expect(fixture.approveMeasured(id)).toEqual([])
  expect(await fixture.advanceUntilClosed(id)).toBe(true)
  const { store } = fixture
  expect(evidenceFor(store, id, 'current', 'defect')).toMatchObject({
    result: { status: 'completed', measurements: { 'hidden-tests-passed': { value: 0 } } }
  })
  expect(evidenceFor(store, id, 'shorter', 'defect')).toMatchObject({
    result: { status: 'timeout', measurements: { 'hidden-tests-passed': { value: 1 } } },
    usage: { costMicros: 1000 }
  })
  expect(evidenceFor(store, id, 'shorter', 'clean-control')).toMatchObject({
    result: {
      status: 'infrastructure-failed',
      failureReason: 'tools_not_limited',
      measurements: { 'hidden-tests-passed': { value: null } }
    },
    usage: { costMicros: 1000 }
  })
  const plan = attemptPlan(store, id)
  if (!plan) {
    throw new Error('experiment_not_approved')
  }
  expect(experimentUsage(plan.ledger)).toMatchObject({ spentMicros: 4000 })
  const { value } = loadRecorded(store, id)
  const datasetExperimentId = value.approval?.datasetExperimentId ?? ''
  const cleanCaseId = plan.run.frozen.plan.cases.find(
    (entry) => entry.kind === 'clean-control'
  )?.caseId
  const subject = subjectsOf(value.file).get('shorter') ?? ''
  expect(
    testResults(store, datasetExperimentId).get(testedAs(cleanCaseId ?? '', subject, 1))
  ).toBeUndefined()
  const verdicts = storedVerdicts(store.records, store.projectKey, plan.run.frozen.digest)
  expect(verdicts).toHaveLength(1)
  expect(verdicts[0].outcome).not.toBe('eligible')
  expect(verdicts[0].coverage.omittedPairs).toBeGreaterThan(0)
})
it('starts nothing new after cancellation and stops what is running', async () => {
  const fixture = await openMeasuredFixture(() => ({
    writeAnswer: null,
    costMicros: 1000,
    holdOpen: true
  }))
  const id = fixture.approved()
  expect(fixture.approveMeasured(id)).toEqual([])
  await fixture.advance(id, 3)
  expect(fixture.sessions.starts.length).toBeGreaterThan(0)
  const plan = attemptPlan(fixture.store, id)
  if (!plan) {
    throw new Error('experiment_not_approved')
  }
  cancelExperiment(
    fixture.store.records,
    plan.run.key,
    decisionReason('experiment_cancelled', id),
    Date.now()
  )
  await fixture.advance(id, 2)
  const startedAtCancel = fixture.sessions.starts.length
  const chatsAtCancel = fixture.sessions.chats.length
  await fixture.advance(id, 3)
  expect(fixture.sessions.starts).toHaveLength(startedAtCancel)
  expect(fixture.sessions.chats).toHaveLength(chatsAtCancel)
  expect(fixture.sessions.stops.length).toBeGreaterThan(0)
  const after = attemptPlan(fixture.store, id)
  expect(after?.ledger.phase).toBe('cancelled')
})
it('refuses old and unproven hosts, a changed cap and unhosted folders before any provider call', async () => {
  const leave: ScriptFor = () => ({ writeAnswer: null, costMicros: 1000 })
  const oldFixture = await openMeasuredFixture(leave)
  const oldId = oldFixture.approved()
  const oldReasons = oldFixture.approveMeasured(oldId, {
    contracts: { 'sessions.chats': 1 },
    support: { isolated: true, filesOutsideWorkspace: 'not-denied' }
  })
  expect(oldReasons).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: 'contract_missing', subject: 'sessions.restricted' }),
      expect.objectContaining({ code: 'contract_missing', subject: 'sessions.limits' }),
      expect.objectContaining({ code: 'contract_missing', subject: 'sessions.isolated' }),
      expect.objectContaining({ code: 'contract_missing', subject: 'sessions.reviewedStart' })
    ])
  )
  expect(loadMeasuredBinding(oldFixture.store, oldId)).toBeNull()
  const currentFixture = await openMeasuredFixture(leave)
  const currentId = currentFixture.approved()
  const currentReasons = currentFixture.approveMeasured(currentId, {
    contracts: CONTRACTS,
    support: CURRENT
  })
  expect(currentReasons.map((reason) => reason.code)).toEqual([
    'writes_not_confined',
    'files_outside_not_denied',
    'cost_cap_not_hard'
  ])
  expect(loadMeasuredBinding(currentFixture.store, currentId)).toBeNull()
  const cappedFixture = await openMeasuredFixture(leave)
  const cappedId = cappedFixture.approved()
  expect(cappedFixture.approveMeasured(cappedId)).toEqual([])
  const binding = loadMeasuredBinding(cappedFixture.store, cappedId)
  if (!binding) {
    throw new Error('measured_binding_missing')
  }
  cappedFixture.store.records.transaction(() =>
    saveMeasuredBinding(cappedFixture.store, cappedId, {
      ...binding,
      costMicros: binding.costMicros + 1
    })
  )
  await cappedFixture.advance(cappedId, 4)
  expect(cappedFixture.sessions.starts).toHaveLength(0)
  expect(cappedFixture.sessions.chats).toHaveLength(0)
  const folderFixture = await openMeasuredFixture(leave, { hostFolders: false })
  const folderId = folderFixture.approved()
  expect(folderFixture.approveMeasured(folderId)).toEqual([])
  await folderFixture.advance(folderId, 6)
  expect(folderFixture.sessions.starts).toHaveLength(0)
  expect(folderFixture.sessions.chats).toHaveLength(0)
})
it('runs a stage-scoped plan through the measured launcher with identical allowances', async () => {
  const plan = fixturePlan({
    scope: 'stage',
    stageId: 'repair',
    nature: 'measured',
    cases: [
      ...fixtureCases(1, { kind: 'defect', handoffDigest: fixtureDigest('handoff-defect') }),
      ...fixtureCases(1, { kind: 'clean-control', handoffDigest: fixtureDigest('handoff-clean') })
    ],
    minimumEvidence: { units: 2, unitsByKind: {}, maximumOmittedShare: 0 }
  })
  const stageRoot = await mkdtemp(join(tmpdir(), 'measured-stage-'))
  const db = new EvaluationsDb(join(stageRoot, 'profile'))
  cleanups.push({ root: stageRoot, folders: [], db })
  const records = readableRecords(db)
  const opened = openExperiment(
    records,
    { nature: 'measured', enforcesLimits: true },
    { projectKey: 'folder:/work', operationId: 'stage-controlled-1', draft: plan },
    1
  )
  expect(opened.ok).toBe(true)
  if (!opened.ok) {
    return
  }
  const run = openRun(records, opened.key)?.run
  if (!run) {
    throw new Error('experiment_not_opened')
  }
  const frozen = run.frozen
  const rows: MeasuredTrial[] = []
  const starts: StartedSpec[] = []
  const stageChats: { operationId: string; sessionId: string }[] = []
  const t0 = new Date(1000000).toISOString()
  const t1 = new Date(1005000).toISOString()
  const stageHosts: MeasuredHosts = {
    accessSupport: async () => ({
      ...QUALIFIED,
      readOnlyTools: ['Read', 'Grep', 'Glob'],
      reason: null
    }),
    startChat: async (input: StartInput) => {
      starts.push({
        operationId: input.operationId,
        workspaceId: input.workspaceId,
        agent: input.agent,
        model: input.model,
        effort: input.effort,
        prompt: input.prompt,
        costMicros: input.limits?.costMicros,
        activeMs: input.limits?.activeMs,
        access: input.access
      })
      const sessionId = `session-${starts.length}`
      stageChats.push({ operationId: input.operationId, sessionId })
      return {
        status: 'started' as const,
        sessionId,
        agent: input.agent,
        model: MODEL,
        startedAt: t0
      }
    },
    readChat: async ({ sessionId }: { sessionId: string }) => {
      const operationId = stageChats.find((chat) => chat.sessionId === sessionId)?.operationId
      if (!operationId) {
        return { found: false as const }
      }
      return {
        found: true as const,
        state: 'ended' as const,
        agentEnded: true,
        startedAt: t0,
        endedAt: t1,
        model: MODEL,
        permissionMode: 'ask',
        cost: {
          micros: 100,
          currency: 'USD' as const,
          quality: 'reported' as const,
          isComplete: true
        },
        limits: {
          costMicros: 1000,
          costEnforcement: 'between-replies' as const,
          deadlineAt: null,
          endedBy: null,
          overrunMicros: null
        },
        newestTurn: { operationId, finishedAt: t1, model: MODEL, outcome: 'completed' as const },
        undelivered: null,
        hasOtherMessages: false
      }
    },
    stop: async () => ({ status: 'stopped' as const }),
    receipt: async ({ operationId }: { operationId: string }) => {
      const sessionId = stageChats.find((chat) => chat.operationId === operationId)?.sessionId
      return sessionId
        ? {
            state: 'started' as const,
            sessionId,
            surface: 'chat' as const,
            agent: 'claude',
            startedAt: t0,
            prompt: 'unconfirmed' as const
          }
        : { state: 'missing' as const }
    }
  }
  const binding: MeasuredBinding = {
    version: 1,
    planDigest: frozen.digest,
    datasetExperimentId: 'dataset-stage-1',
    agent: 'claude',
    model: MODEL,
    effort: 'high',
    costMicros: frozen.plan.limits.perTrial.costMicros,
    activeMs: frozen.plan.limits.perTrial.activeMs,
    contracts: { ...CONTRACTS },
    support: {
      isolated: true,
      workspaceWrites: 'confined',
      filesOutsideWorkspace: 'denied',
      hardCostCap: true
    },
    by: person,
    at: 1000000,
    expiresAt: 1000000 + 86400000,
    state: 'enabled',
    disabledAt: null
  }
  const launcher = measuredLauncher({
    hosts: stageHosts,
    contracts: CONTRACTS,
    projectKey: 'folder:/work',
    binding,
    liveBinding: async () => binding,
    now: () => 1000000,
    materialize: async (trial, sendOperationId) => {
      if (!rows.some((entry) => entry.sendOperationId === sendOperationId)) {
        rows.push({
          version: 1,
          experimentId: frozen.plan.experimentId,
          sendOperationId,
          trialOperationId: trial.operationId,
          ordinal: trial.ordinal,
          caseId: trial.caseId,
          armId: trial.armId,
          repeat: trial.repeat,
          workspaceId: `workspace-${trial.operationId}`,
          bindingDigest: bindingDigestOf(binding),
          hostWorkspaceId: `host-${trial.operationId}`,
          sessionId: null,
          model: null,
          phase: 'opening',
          problem: null,
          spendMicros: null,
          durationMs: null,
          inputDigest: null,
          at: 1000000
        })
      }
      return {
        hostWorkspaceId: `host-${trial.operationId}`,
        prompt: `setup ${trial.armId}\n\ntask ${trial.caseId}`
      }
    },
    noteSession: async (sendOperationId, note) => {
      const row = rows.find((entry) => entry.sendOperationId === sendOperationId)
      if (row) {
        row.sessionId = note.sessionId
        row.model = note.model ?? row.model
        row.problem = note.problem ?? row.problem
        if (row.phase === 'opening') {
          row.phase = 'running'
        }
      }
    },
    seal: async (reference) => {
      const row = rows.find((entry) => entry.sessionId === reference)
      if (row) {
        row.phase = 'sealed'
      }
    },
    abandon: async (sendOperationId) => {
      const row = rows.find((entry) => entry.sendOperationId === sendOperationId)
      if (row) {
        row.phase = 'failed'
      }
    }
  })
  const valueOf = (trial: PlannedTrial) =>
    trial.armId === 'candidate'
      ? trial.caseId.startsWith('defect')
        ? 1
        : 0
      : trial.caseId.startsWith('defect')
        ? 0
        : 1
  const rowForReference = (reference: string) => rows.find((entry) => entry.sessionId === reference)
  const scorer = measuredScorer({
    seal: async (_trial, reference) => {
      const row = rowForReference(reference)
      if (!row) {
        return 'pending'
      }
      row.phase = 'sealed'
      return 'sealed'
    },
    rowFor: (_trial, reference) => rowForReference(reference) ?? null,
    base: async (trial) =>
      fixtureResult(frozen, trial, {
        measurements: { 'verified-correct': { value: valueOf(trial), quality: 'reported' } }
      }),
    infrastructure: (trial, problem) =>
      fixtureResult(frozen, trial, { status: 'infrastructure-failed', failureReason: problem })
  })
  const ports: ExperimentPorts = {
    launcher,
    scorer,
    evaluator: { kind: 'plugin', id: 'evaluator' },
    trialOrigin: (trial, attempt) => {
      const row = rows.find(
        (entry) =>
          entry.sendOperationId === `evaluations:${trialOperationId(trial.operationId, attempt)}`
      )
      return row && row.phase === 'sealed' && row.sessionId ? 'launched' : 'recorded'
    }
  }
  let now = 1000000
  let state = 'waiting'
  let step = 0
  while (state !== 'closed' && step !== 100) {
    step += 1
    now += 15000
    state = await advanceExperiment(records, ports, opened.key, {
      now: () => now,
      deadline: Infinity
    })
  }
  expect(state).toBe('closed')
  expect(starts).toHaveLength(4)
  for (const start of starts) {
    expect(start.access).toBe('restricted')
    expect(start.costMicros).toBe(1000)
    expect(start.activeMs).toBe(10000)
    expect(start.prompt).not.toContain('hidden-marker')
  }
  expect(new Set(starts.map((start) => start.workspaceId)).size).toBe(4)
  const stored = records.state(opened.key)
  if (!stored) {
    throw new Error('experiment_missing')
  }
  const ledger = trialLedgerSchema.parse(stored.state)
  const evidence = trialEvidence(frozen, ledger)
  const valueFor = (armId: string, kind: string) => {
    const caseId = frozen.plan.cases.find((entry) => entry.kind === kind)?.caseId
    const entry = evidence.find(
      (item) => item.trial.armId === armId && item.trial.caseId === caseId
    )
    return entry?.result?.measurements['verified-correct']?.value ?? null
  }
  expect(valueFor('baseline', 'defect')).toBe(0)
  expect(valueFor('baseline', 'clean-control')).toBe(1)
  expect(valueFor('candidate', 'defect')).toBe(1)
  expect(valueFor('candidate', 'clean-control')).toBe(0)
  const verdicts = storedVerdicts(records, 'folder:/work', frozen.digest)
  expect(verdicts).toHaveLength(1)
  expect(verdicts[0].coverage).toMatchObject({ completePairs: 2, omittedPairs: 0 })
})
