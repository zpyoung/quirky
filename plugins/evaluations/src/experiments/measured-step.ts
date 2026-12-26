import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { DatasetProblem } from '../dataset/case-store'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { decisionReason, type Actor, type DecisionReason } from '../evidence/evidence-records'
import { frontierRulesFrom, publishSettled } from '../search/frontier-publishing'
import { taskText } from './attempt-folder-pages'
import { attemptPlan, openFolders } from './attempt-folders'
import {
  loadRecorded,
  loadRecording,
  recordedOrdinals,
  saveRecorded,
  saveRecording,
  type RecordedExperiment,
  type RecordedStore
} from './attempt-recording'
import { trialLimits } from './experiment-plan'
import type { ExperimentRun } from './experiment-run'
import { advanceExperiment, type ExperimentPorts } from './experiment-runner'
import {
  HIDDEN_TESTS,
  hiddenTestScorer,
  runHiddenTestsOf,
  type OpenStore
} from './hidden-test-scorer'
import {
  bindingDigestOf,
  bindingProblems,
  disableMeasuredBinding,
  loadMeasuredBinding,
  MEASURED_APPROVAL_MS,
  measuredBindingOf,
  measuredTrialBySend,
  measuredTrialBySession,
  trialWasLaunched,
  newMeasuredWorkspaceId,
  openMeasuredTrials,
  removeMeasuredBinding,
  saveMeasuredBinding,
  saveMeasuredTrial,
  type MeasuredBinding,
  type MeasuredProbe,
  type MeasuredTrial
} from './measured-approval'
import { measuredLauncher, type MeasuredHosts } from './measured-launcher'
import {
  abandonDecision,
  drainComplete,
  measuredScorer,
  sealMeasuredTrial,
  type MeasuredSealDeps
} from './measured-seal'
import { recordedArms, statedCondition } from './recorded-plan'
import type { TrialResult } from './trial-result'
import type { PlannedTrial } from './trial-schedule'

export const MEASURED_ACTOR: Actor = { kind: 'plugin', id: 'quirky.evaluations.measured' }

type StepClock = { now(): number; deadline: number }
type ApprovedPlan = NonNullable<ReturnType<typeof attemptPlan>>

/** The verdict publishing the recorded lane does, shared so both lanes settle a frontier alike. */
export function publishVerdicts(
  store: RecordedStore,
  run: ExperimentRun,
  value: RecordedExperiment,
  verdicts: readonly EvaluationVerdict[],
  now: number
): void {
  const rules = frontierRulesFrom(run.frozen.plan, value.approval?.at ?? now)
  for (const verdict of verdicts) {
    // Without one complete pair it says nothing, and as the newest it would hide older results.
    if (verdict.coverage.completePairs === 0 && verdict.outcome === 'inconclusive') {
      continue
    }
    const published = publishSettled(store.records, store.projectKey, verdict, rules, now)
    if (!published.ok) {
      // The verdict stays, because a comparison that can't take it must not undo it.
      const codes = published.reasons.map(({ code }) => code).join(' ')
      console.error('Could not add a verdict to the trade-offs', run.key.stateId, codes)
    }
  }
}

function saveRow(store: RecordedStore, row: MeasuredTrial): void {
  saveMeasuredTrial(store, row, row.phase === 'opening' || row.phase === 'running')
}

/** Backfills sessions whose start reply was lost before a restart, from the host's receipts. */
async function sweepMeasuredSessions(
  store: RecordedStore,
  experimentId: string,
  hosts: MeasuredHosts
): Promise<void> {
  for (const row of openMeasuredTrials(store, experimentId)) {
    if (row.sessionId) {
      continue
    }
    const receipt = await hosts
      .receipt({ projectKey: store.projectKey, operationId: row.sendOperationId })
      .catch(() => null)
    if (receipt?.state === 'started') {
      saveRow(store, {
        ...row,
        sessionId: receipt.sessionId,
        phase: 'running',
        at: Date.now()
      })
    }
  }
}

/** The result for a trial whose session cannot count, with the hidden tests never run for it. */
function measuredInfrastructureResult(
  approved: ApprovedPlan,
  trial: PlannedTrial,
  problem: string,
  row: MeasuredTrial | null
): TrialResult {
  const { value, run } = approved
  const { plan, digest } = run.frozen
  const planned = plan.cases.find(({ caseId }) => caseId === trial.caseId)
  return {
    version: 1,
    operationId: trial.operationId,
    planDigest: digest,
    status: 'infrastructure-failed',
    inputDigest: row?.inputDigest ?? planned?.inputDigest ?? '',
    handoffDigest: planned?.handoffDigest ?? null,
    isolatedSession: true,
    runtime: {
      environment: statedCondition('environment', value.file.environment),
      providers: statedCondition('providers', value.file.providers)
    },
    measurements: {
      'hidden-tests-passed': { value: null, quality: 'unavailable' },
      time: {
        value: row?.durationMs ?? null,
        quality: row?.durationMs == null ? 'unavailable' : 'estimated'
      }
    },
    constraints: value.file.constraints.map((id) => ({
      id,
      status: 'unknown' as const,
      reason: null
    })),
    evidence: [
      {
        id: `measured-${trial.operationId}`,
        digest: null,
        quality: 'unavailable',
        partition: plan.basis.partition,
        nature: plan.nature,
        origin: 'independent',
        observedAt: row?.at ?? 0
      }
    ],
    failureReason: problem,
    interventionMs: null,
    repairs: null,
    finishedAt: row?.at ?? Date.now()
  }
}

/** The prompt one arm gets: its setup, then the participant's task, as a person in its folder sees. */
function measuredPromptFor(
  store: RecordedStore,
  binding: MeasuredBinding,
  experimentId: string,
  trial: PlannedTrial
): string {
  const { value } = loadRecorded(store, experimentId)
  const arm = recordedArms(value.file).find(({ id }) => id === trial.armId)
  if (!arm) {
    throw new DatasetProblem('measured_arm_unknown')
  }
  const prompt = `${arm.setup}\n\n${taskText(store, binding.datasetExperimentId, { taskId: trial.caseId })}`
  if (Buffer.byteLength(prompt) > 60_000) {
    throw new DatasetProblem('measured_prompt_too_large')
  }
  return prompt
}

/**
 * Opens (or reuses) the trial's disposable workspace with only the participant inputs. The trial
 * row is saved before anything is dispatched, so a restart finds the same workspace again.
 */
export async function materializeMeasuredTrial(
  store: RecordedStore,
  binding: MeasuredBinding,
  experimentId: string,
  trial: PlannedTrial,
  sendOperationId: string
): Promise<{ hostWorkspaceId: string; prompt: string }> {
  const prompt = measuredPromptFor(store, binding, experimentId, trial)
  const foundRow = measuredTrialBySend(store, sendOperationId)
  let row: MeasuredTrial
  if (!foundRow) {
    row = {
      version: 1,
      experimentId,
      sendOperationId,
      trialOperationId: trial.operationId,
      ordinal: trial.ordinal,
      caseId: trial.caseId,
      armId: trial.armId,
      repeat: trial.repeat,
      workspaceId: newMeasuredWorkspaceId(),
      bindingDigest: bindingDigestOf(binding),
      hostWorkspaceId: null,
      sessionId: null,
      model: null,
      phase: 'opening',
      problem: null,
      spendMicros: null,
      durationMs: null,
      inputDigest: null,
      at: Date.now()
    }
    const created = row
    store.records.transaction(() => saveRow(store, created))
  } else {
    row = foundRow
  }
  if (row.sessionId) {
    if (!row.hostWorkspaceId) {
      throw new DatasetProblem('measured_workspace_unhosted')
    }
    return { hostWorkspaceId: row.hostWorkspaceId, prompt }
  }
  const existing = store.datasets.workspaces.hostWorkspace(row.workspaceId)
  const directory = store.datasets.workspaces.directory(row.workspaceId)
  if (existing && directory && existsSync(join(directory, 'repository'))) {
    if (!existing.hostWorkspaceId) {
      throw new DatasetProblem('measured_workspace_unhosted')
    }
    if (row.hostWorkspaceId !== existing.hostWorkspaceId) {
      saveRow(store, { ...row, hostWorkspaceId: existing.hostWorkspaceId, at: Date.now() })
    }
    return { hostWorkspaceId: existing.hostWorkspaceId, prompt }
  }
  if (existing) {
    await store.datasets.workspaces.close(row.workspaceId)
    if (!existing.hostWorkspaceId) {
      // A crash before the host folder was recorded can leave its directory under this name, so
      // the trial continues in a fresh workspace instead of colliding with the orphan.
      const rotated: MeasuredTrial = {
        ...row,
        workspaceId: newMeasuredWorkspaceId(),
        at: Date.now()
      }
      store.records.transaction(() => {
        saveRow(store, { ...row, phase: 'failed', problem: 'workspace_rotated', at: Date.now() })
        saveRow(store, rotated)
      })
      row = rotated
    }
  }
  const opened = await store.datasets.experiments.openWorkspace(
    binding.datasetExperimentId,
    trial.caseId,
    row.workspaceId
  )
  if (!opened.hostWorkspaceId) {
    throw new DatasetProblem('measured_workspace_unhosted')
  }
  saveRow(store, { ...row, hostWorkspaceId: opened.hostWorkspaceId, at: Date.now() })
  return { hostWorkspaceId: opened.hostWorkspaceId, prompt }
}

/** Fences measured dispatch and drains in-flight trials; the recorded lane resumes only after. */
export function disableMeasuredRun(store: RecordedStore, experimentId: string, now: number): void {
  disableMeasuredBinding(store, experimentId, now)
}

/**
 * Binds an approved, still-running plan to measured runs, if the host as probed qualifies and
 * nothing has been recorded or opened by hand yet. The reasons say what is missing; an empty
 * list means the binding is saved. Call it for a desktop invocation: the caller owns the actor.
 */
export function approveMeasuredRun(
  store: RecordedStore,
  experimentId: string,
  probe: MeasuredProbe,
  choice: { agent: string; model: string | null; effort: string | null },
  by: Actor
): DecisionReason[] {
  const approved = attemptPlan(store, experimentId)
  if (!approved) {
    return [decisionReason('experiment_not_approved', experimentId)]
  }
  if (approved.ledger.phase !== 'running') {
    return [decisionReason('experiment_ended', experimentId)]
  }
  if (recordedOrdinals(store, experimentId).size > 0) {
    return [decisionReason('measured_recordings_exist', experimentId)]
  }
  if (openFolders(store, experimentId).length > 0) {
    return [decisionReason('measured_folders_open', experimentId)]
  }
  if (openMeasuredTrials(store, experimentId).length > 0) {
    return [decisionReason('measured_in_flight', experimentId)]
  }
  const { plan, digest } = approved.run.frozen
  const binding = measuredBindingOf({
    planDigest: digest,
    datasetExperimentId: approved.approval.datasetExperimentId,
    agent: choice.agent,
    model: choice.model,
    effort: choice.effort,
    costMicros: plan.limits.perTrial.costMicros,
    activeMs: plan.limits.perTrial.activeMs,
    probe,
    by,
    at: Date.now(),
    expiresAt: plan.limits.deadlineAt ?? Date.now() + MEASURED_APPROVAL_MS
  })
  const problems = bindingProblems(binding, probe, {
    planDigest: digest,
    limits: trialLimits(plan)
  })
  if (problems.length > 0) {
    return problems
  }
  store.records.transaction(() => saveMeasuredBinding(store, experimentId, binding))
  return []
}

/** Resolves a refused send's row: never-sent closes, a found session backfills, unknown stays. */
export async function abandonMeasuredSend(
  store: RecordedStore,
  hosts: MeasuredHosts,
  sendOperationId: string
): Promise<void> {
  const row = measuredTrialBySend(store, sendOperationId)
  if (!row) {
    return
  }
  const receipt = await hosts
    .receipt({ projectKey: store.projectKey, operationId: sendOperationId })
    .catch(() => null)
  const decision = abandonDecision(row, receipt?.state ?? null)
  if (decision === 'never_sent') {
    saveRow(store, {
      ...row,
      phase: 'failed',
      problem: 'never_sent',
      at: Date.now()
    })
    await store.datasets.workspaces.close(row.workspaceId).catch(() => {})
  } else if (decision === 'backfill_session' && receipt?.state === 'started') {
    saveRow(store, {
      ...row,
      sessionId: receipt.sessionId,
      phase: 'running',
      at: Date.now()
    })
  }
}

function measuredPorts(
  store: RecordedStore,
  approved: ApprovedPlan,
  binding: MeasuredBinding,
  hosts: MeasuredHosts,
  contracts: Readonly<Record<string, number>>,
  startTests: () => Promise<void>,
  experimentId: string
): ExperimentPorts {
  const { datasets } = store
  const taskOf = (taskId: string) =>
    datasets.experiments
      .evaluatorTasks(binding.datasetExperimentId)
      .find((item) => item.taskId === taskId)
  const sealDeps: MeasuredSealDeps = {
    hosts,
    projectKey: store.projectKey,
    loadRow: (reference) => measuredTrialBySession(store, reference),
    saveRow: (row) => saveRow(store, row),
    participantOf: (taskId) => taskOf(taskId)?.body?.participant ?? null,
    inputDigestOf: (taskId) => taskOf(taskId)?.inputDigest ?? null,
    collect: (workspaceId, inputs) => datasets.workspaces.collect(workspaceId, inputs),
    saveRecording: (row, saved) =>
      store.records.transaction(() =>
        saveRecording(store, experimentId, row.ordinal, {
          ended: saved.ended,
          durationMs: saved.durationMs,
          spend: saved.spendMicros === null ? null : { currency: 'USD', micros: saved.spendMicros },
          isNewSession: true,
          environment: approved.value.file.environment,
          providers: approved.value.file.providers,
          repair: null,
          input: saved.inputDigest,
          operationId: row.trialOperationId,
          change: saved.change,
          by: MEASURED_ACTOR,
          at: saved.at
        })
      ),
    closeWorkspace: (workspaceId) => datasets.workspaces.close(workspaceId),
    now: Date.now
  }
  const launcher = measuredLauncher({
    liveBinding: async () => {
      const live = loadMeasuredBinding(store, experimentId)
      return live?.state === 'enabled' ? live : null
    },
    hosts,
    contracts,
    projectKey: store.projectKey,
    binding,
    materialize: (trial, sendOperationId) =>
      materializeMeasuredTrial(store, binding, experimentId, trial, sendOperationId),
    noteSession: async (sendOperationId, note) => {
      const row = measuredTrialBySend(store, sendOperationId)
      if (!row) {
        console.error('Measured session without a trial row', sendOperationId)
        return
      }
      saveRow(store, {
        ...row,
        sessionId: note.sessionId,
        model: note.model ?? row.model,
        problem: note.problem ?? row.problem,
        phase: row.phase === 'opening' ? 'running' : row.phase,
        at: Date.now()
      })
    },
    seal: async (reference) => {
      await sealMeasuredTrial(sealDeps, reference)
    },
    abandon: (sendOperationId) => abandonMeasuredSend(store, hosts, sendOperationId)
  })
  const base = hiddenTestScorer(
    store,
    approved,
    (ordinal) => loadRecording(store, experimentId, ordinal),
    startTests
  )
  return {
    launcher,
    scorer: measuredScorer({
      seal: (_trial, reference) => sealMeasuredTrial(sealDeps, reference),
      rowFor: (_trial, reference) => measuredTrialBySession(store, reference),
      base: (trial, reference) => base.score(trial, reference),
      infrastructure: (trial, problem, row) =>
        measuredInfrastructureResult(approved, trial, problem, row)
    }),
    evaluator: HIDDEN_TESTS,
    trialOrigin: (trial) =>
      trialWasLaunched(store, binding, trial.operationId) ? 'launched' : 'recorded',
    onDecided: (verdicts, now) =>
      publishVerdicts(store, approved.run, approved.value, verdicts, now)
  }
}

function closeRecordedExperiment(store: RecordedStore, experimentId: string): void {
  store.records.transaction(() => {
    const current = loadRecorded(store, experimentId)
    if (current.isOpen) {
      saveRecorded(store, experimentId, current.revision, current.value, false)
    }
  })
}

async function measuredPass(
  store: RecordedStore,
  experimentId: string,
  startTests: () => Promise<void>,
  clock: StepClock,
  context: Pick<Context, 'sessions' | 'contracts'>
): Promise<void> {
  const binding = loadMeasuredBinding(store, experimentId)
  if (!binding) {
    return
  }
  const approved = attemptPlan(store, experimentId)
  if (!approved) {
    return
  }
  await store.datasets.workspaces.closeEndedAttempts()
  await sweepMeasuredSessions(store, experimentId, context.sessions)
  const ports = measuredPorts(
    store,
    approved,
    binding,
    context.sessions,
    context.contracts,
    startTests,
    experimentId
  )
  if ((await advanceExperiment(store.records, ports, approved.run.key, clock)) === 'closed') {
    closeRecordedExperiment(store, experimentId)
  }
  if (binding.state === 'disabling' && drainComplete(openMeasuredTrials(store, experimentId))) {
    // Drained on positive evidence only: every trial row reached a terminal phase. Elapsed time
    // proves nothing about a session whose outcome never arrived, so an unknown row keeps the
    // binding (and the recorded lane gated) until its receipt resolves it.
    removeMeasuredBinding(store, experimentId)
  }
}

/** One pass at a time for each measured experiment, whether the panel or the job asks. */
const advancingMeasured = new Map<string, Promise<void>>()

export function advanceMeasured(
  openStore: OpenStore,
  projectKey: string,
  experimentId: string,
  clock: StepClock,
  context: Pick<Context, 'sessions' | 'contracts'>
): Promise<void> {
  const key = JSON.stringify([projectKey, experimentId])
  const known = advancingMeasured.get(key)
  if (known) {
    return known
  }
  const work = openStore((store) =>
    measuredPass(
      store,
      experimentId,
      () => runHiddenTestsOf(openStore, projectKey, experimentId),
      clock,
      context
    )
  ).finally(() => {
    if (advancingMeasured.get(key) === work) {
      advancingMeasured.delete(key)
    }
  })
  advancingMeasured.set(key, work)
  return work
}

export function forgetMeasuredPasses(): void {
  advancingMeasured.clear()
}
