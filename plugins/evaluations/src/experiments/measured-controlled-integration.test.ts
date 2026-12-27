import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { afterEach, expect, it } from 'vitest'
import { smallCase } from '../contracts/dataset-fixture'
import { CaseStore } from '../dataset/case-store'
import { DatasetExperiments } from '../dataset/dataset-experiments'
import type { RepositoryBases } from '../dataset/participant-repository'
import { EvaluationWorkspaces } from '../dataset/evaluation-workspaces'
import { EvaluatorVault } from '../dataset/evaluator-vault'
import { FamilyPartitions } from '../dataset/family-partitions'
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
import { forgetTestPasses, testResults, testedAs, type OpenStore } from './hidden-test-scorer'
import {
  loadMeasuredBinding,
  saveMeasuredBinding,
  type MeasuredBinding,
  type MeasuredTrial
} from './measured-approval'
import { TRIAL_CONTRACTS, type TrialAccessSupport } from './measured-guarantees'
import { measuredLauncher, type MeasuredHosts } from './measured-launcher'
import { measuredScorer } from './measured-seal'
import { advanceMeasured, approveMeasuredRun, forgetMeasuredPasses } from './measured-step'
import { planFile, person } from './recorded-experiment.fixture'
import { recordedPlanSchema } from './recorded-plan'
import { trialOperationId } from './trial-budget'
import { trialLedgerSchema } from './trial-ledger-schema'
import { experimentUsage, trialEvidence } from './trial-ledger'
import type { PlannedTrial } from './trial-schedule'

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
  scriptFor: ScriptFor
) {
  const starts: StartedSpec[] = []
  const chats: ControlledChat[] = []
  const stops: string[] = []
  let loseNext = false
  const startedReply = (chat: ControlledChat) => ({
    status: 'started' as const,
    sessionId: chat.sessionId,
    agent: chat.spec.agent,
    model: MODEL,
    startedAt: new Date(chat.startedAt).toISOString()
  })
  const hosts = {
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
    hosts: hosts as unknown as MeasuredHosts,
    starts,
    chats,
    stops,
    loseNextReply: () => {
      loseNext = true
    }
  }
}
const cleanups: { folders: string[]; db: EvaluationsDb }[] = []
afterEach(async () => {
  forgetMeasuredPasses()
  forgetTestPasses()
  for (const cleanup of cleanups.splice(0)) {
    cleanup.db.close()
    for (const folder of cleanup.folders) {
      await rm(folder, { recursive: true, force: true })
    }
  }
})
const noRepositories: RepositoryBases = {
  export: async () => {
    throw new Error('This case has no repository')
  }
}
type PlanChange = typeof planFile extends (change: infer C) => unknown ? C : never
async function openMeasuredFixture(scriptFor: ScriptFor, options?: { hostFolders?: boolean }) {
  const db = new EvaluationsDb(null)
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
  const vault = await EvaluatorVault.create(secrets, false)
  const projectKey = 'project:shop'
  const cases = new CaseStore(db, vault, projectKey)
  const partitions = new FamilyPartitions(cases, vault)
  const registry: { hostWorkspaceId: string; path: string }[] = []
  const folders: string[] = []
  const hostFolders =
    options?.hostFolders === false
      ? null
      : {
          create: async (name: string) => {
            const path = join(tmpdir(), `quirky-${name}`)
            await mkdir(path, { recursive: true })
            registry.push({ hostWorkspaceId: `host-${name}`, path })
            folders.push(path)
            return { path, hostWorkspaceId: `host-${name}` }
          }
        }
  const workspaces = new EvaluationWorkspaces(db, projectKey, noRepositories, hostFolders)
  const experiments = new DatasetExperiments(cases, partitions, vault, workspaces, noRepositories)
  const store = recordedStore({ cases, partitions, workspaces, experiments, vault })
  cleanups.push({ folders, db })
  for (const value of [smallCase('alpha', 'defect'), smallCase('alpha', 'clean-control')]) {
    const added = cases.add(value, { by: 'owner' })
    cases.saveChecks(
      added.caseKey,
      added.revision,
      [{ part: 'base', passed: true, detail: 'rebuilt' }],
      'owner'
    )
    cases.review(added.caseKey, added.revision, 'admitted', 'owner', 'Read it.')
  }
  partitions.freeze({ alpha: 'development' }, 'owner')
  const sessions = controlledSessions(registry, scriptFor)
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
  const context = {
    sessions: sessions.hosts as unknown as Context['sessions'],
    contracts: CONTRACTS
  }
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
        context
      )
    }
  }
  async function advanceUntilClosed(id: string, maxPasses = 60) {
    let pass = 0
    while (pass !== maxPasses) {
      pass += 1
      await advance(id, 1)
      if (pass === 3) {
        forgetMeasuredPasses()
        forgetTestPasses()
      }
      if (!loadRecorded(store, id).isOpen) {
        return true
      }
    }
    return false
  }
  const inputDigests = (id: string) => {
    const datasetExperimentId = loadRecorded(store, id).value.approval?.datasetExperimentId ?? ''
    return experiments.evaluatorTasks(datasetExperimentId).map((task) => task.inputDigest)
  }
  return {
    store,
    sessions,
    clock,
    approved,
    approveMeasured,
    advance,
    advanceUntilClosed,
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
  fixture.sessions.loseNextReply()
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
  const db = new EvaluationsDb(null)
  cleanups.push({ folders: [], db })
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
  type StageRow = {
    sendOperationId: string
    trialOperationId: string
    sessionId: string | null
    phase: string
  }
  const rows: StageRow[] = []
  const starts: StartedSpec[] = []
  const stageChats: { operationId: string; sessionId: string }[] = []
  const t0 = new Date(1000000).toISOString()
  const t1 = new Date(1005000).toISOString()
  const stageHosts = {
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
  } as unknown as MeasuredHosts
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
          sendOperationId,
          trialOperationId: trial.operationId,
          sessionId: null,
          phase: 'opening'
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
        row.phase = 'running'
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
    rowFor: (_trial, reference) =>
      (rowForReference(reference) ?? null) as unknown as MeasuredTrial | null,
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
