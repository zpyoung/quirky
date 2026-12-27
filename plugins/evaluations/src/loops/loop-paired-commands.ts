import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { answer, openDatasets, type WithProjectDb } from '../dataset/dataset-commands'
import { canonicalDigest } from '../evidence/canonical-digest'
import { sha256Schema, tokenSchema } from '../evidence/evidence-records'
import { loadRecording, recordedStore } from '../experiments/attempt-recording'
import {
  attemptHostFolders,
  openAttemptFolders,
  openFolders,
  takeResult
} from '../experiments/attempt-folders'
import { evaluatorCases } from '../experiments/experiment-approval'
import { ownerActor } from '../evidence/owner-actor'
import { OutcomeLedger } from '../outcomes/outcome-ledger'
import { familyGroupingOf, familyMapOf } from '../proposals/task-families'
import type { EvaluationsDb } from '../store/evaluations-db'
import { judgeLoops } from './loop-outcomes'
import { loopRecommendationScope, revalidateLoopRecommendation } from './loop-recommendation'
import {
  loopCandidateScope,
  loopPolicyCandidateDigest,
  type LoopPolicyCandidate
} from './loop-policy-candidate'
import {
  createLoopPairedRun,
  deriveLoopComparison,
  loopArmSubject,
  loopFindWork,
  scheduleOf,
  scoreLoopPairedRun,
  type LoopPairedRun
} from './loop-paired-run'
import { isLoopHistoryComplete } from './loop-report'
import { StoredLoops } from './loop-store'

const PANEL_BUDGET_MS = 10_000
const projectKey = z.string().min(1)

/**
 * The paired-execution actions, parsed here so the main loops command stays within
 * its size budget. Owner-requested only; every action revalidates the grant, the
 * candidate's approval window, withdrawals and drift before touching a store.
 */
export const loopPairedActionSchema = z.discriminatedUnion('action', [
  z.strictObject({
    projectKey,
    action: z.literal('start-loop-paired-run'),
    candidateDigest: sha256Schema
  }),
  z.strictObject({ projectKey, action: z.literal('open-loop-attempt'), runId: tokenSchema }),
  z.strictObject({
    projectKey,
    action: z.literal('take-loop-attempt'),
    runId: tokenSchema,
    workspaceId: tokenSchema,
    ended: z.enum(['answered', 'timed-out']),
    durationMs: z.number().int().nonnegative().nullable(),
    spendMicros: z.number().int().nonnegative().nullable(),
    isNewSession: z.boolean()
  }),
  z.strictObject({ projectKey, action: z.literal('score-loop-paired-run'), runId: tokenSchema }),
  z.strictObject({
    projectKey,
    action: z.literal('derive-loop-comparison'),
    runId: tokenSchema
  })
])

/** The success rule in force, by digest. Null when the project has none. */
export function outcomeRuleDigest(db: EvaluationsDb, project: string): string | null {
  const [current] = new OutcomeLedger(db, project).rules()
  return current === undefined ? null : canonicalDigest('outcome-rule', current.rule)
}

type LoopRefusal = { code: string; subject: string | null }

/**
 * Why a pinned candidate may not be executed or derived from right now: expired
 * owner approval, withdrawal, revoked sharing, or drift in the loops, families or
 * rule behind its hypothesis. Recomputed from the stores on every execution path.
 */
function candidateIntactReasons(
  db: EvaluationsDb,
  projectKey: string,
  loops: StoredLoops,
  candidate: LoopPolicyCandidate,
  isGranted: boolean
): LoopRefusal[] {
  const reasons: LoopRefusal[] = []
  if (Date.now() > candidate.reviewer.expiresAt) {
    reasons.push({
      code: 'loop_candidate_approval_expired',
      subject: candidate.reviewer.decisionId
    })
  }
  if (loops.withdrawnScopes().includes(loopCandidateScope(candidate))) {
    reasons.push({ code: 'loop_policy_withdrawn', subject: candidate.policyDigest })
  }
  const judged = judgeLoops(db, projectKey, loops, Date.now())
  const recommendation = loops
    .recommendations()
    .find(
      (rec) =>
        loopRecommendationScope(rec.conditions, rec.policyDigest) === loopCandidateScope(candidate)
    )
  if (!recommendation) {
    reasons.push({ code: 'loop_candidate_not_intact', subject: candidate.policyDigest })
    return reasons
  }
  const verdict = revalidateLoopRecommendation(recommendation, {
    loops: judged,
    isHistoryComplete:
      isGranted && isLoopHistoryComplete(judged, loops.sync(), loops.isObserving()),
    familyOf: familyMapOf(db, projectKey),
    familyDigest: familyGroupingOf(db, projectKey)?.digest ?? null,
    ruleDigest: outcomeRuleDigest(db, projectKey),
    withdrawnScopes: loops.withdrawnScopes(),
    selectedPolicyDigest: loops.policyChoiceDigest(candidate.conditions)
  })
  if (!verdict.ok) {
    reasons.push(...verdict.reasons.map(({ code, subject }) => ({ code, subject })))
  }
  return reasons
}

const isGrantedNow = async (context: Context, projectKey: string): Promise<boolean> =>
  context.projects
    .catalog()
    .then(({ approved }) => approved.includes(projectKey))
    .catch(() => false)

async function recordedStoreFor(context: Context, db: EvaluationsDb, projectKey: string) {
  const { path } = await context.profile.directory()
  const datasets = await openDatasets(context, db, projectKey, {
    hostFolders: attemptHostFolders(path)
  })
  return { datasets, store: recordedStore(datasets) }
}

/**
 * Runs one paired-execution action, or returns null when the input is not one.
 * The grant is re-asked after every async boundary, never remembered from an
 * earlier read: a project withdrawn mid-run stops new work at once.
 */
export async function handleLoopPairedAction(
  context: Context,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const parsed = loopPairedActionSchema.safeParse(rawInput)
  if (!parsed.success) {
    return null
  }
  const input = parsed.data
  const person = ownerActor(context)
  const isGranted = await isGrantedNow(context, input.projectKey)
  return withProjectDb(input.projectKey, (db) =>
    answer<object>(async () => {
      const loops = new StoredLoops(db, input.projectKey)
      const candidateOfRun = (run: LoopPairedRun): LoopPolicyCandidate | undefined =>
        loops.candidates().find((item) => loopPolicyCandidateDigest(item) === run.candidateDigest)
      const runKnown = (runId: string): LoopPairedRun | LoopRefusal[] => {
        const run = loops.pairedRuns().find((item) => item.runId === runId)
        return run ?? [{ code: 'loop_run_unknown', subject: runId }]
      }
      if (input.action === 'start-loop-paired-run') {
        const candidate = loops
          .candidates()
          .find((item) => loopPolicyCandidateDigest(item) === input.candidateDigest)
        if (!candidate) {
          return {
            ok: false,
            reasons: [{ code: 'loop_candidate_not_intact', subject: input.candidateDigest }]
          }
        }
        const reasons = candidateIntactReasons(db, input.projectKey, loops, candidate, isGranted)
        if (reasons.length > 0) {
          return { ok: false, reasons }
        }
        const datasets = await openDatasets(context, db, input.projectKey).catch(() => null)
        if (!datasets) {
          return {
            ok: false,
            reasons: [{ code: 'loop_dataset_unavailable', subject: input.candidateDigest }]
          }
        }
        const registered = datasets.experiments.register(
          candidate.dataset.freezeId,
          'shortlist',
          [loopArmSubject('candidate', candidate.policyDigest)],
          loopArmSubject('baseline', candidate.baselinePolicyDigest)
        )
        const tasks = datasets.experiments.evaluatorTasks(registered.experimentId)
        const cases: LoopPairedRun['cases'] = []
        for (const pinned of candidate.cases) {
          let digest: string | null = null
          try {
            digest = datasets.cases.get(pinned.caseKey, pinned.revision).digest
          } catch {
            digest = null
          }
          const task = tasks.find((item) => item.caseKey === pinned.caseKey)
          if (!task || digest !== pinned.digest) {
            return {
              ok: false,
              reasons: [{ code: 'loop_run_case_mismatch', subject: pinned.caseKey }]
            }
          }
          cases.push({
            caseKey: pinned.caseKey,
            revision: pinned.revision,
            digest: pinned.digest,
            taskId: task.taskId
          })
        }
        const run = createLoopPairedRun({
          runId: `looprun-${randomUUID()}`,
          candidate,
          candidateDigest: input.candidateDigest,
          datasetExperimentId: registered.experimentId,
          cases,
          now: Date.now()
        })
        loops.savePairedRun(run, Date.now())
        return { ok: true, run }
      }
      const found = runKnown(input.runId)
      if (!('runId' in found)) {
        return { ok: false, reasons: found }
      }
      const run = found
      const candidate = candidateOfRun(run)
      if (!candidate) {
        return {
          ok: false,
          reasons: [{ code: 'loop_candidate_not_intact', subject: run.candidateDigest }]
        }
      }
      const reasons = candidateIntactReasons(db, input.projectKey, loops, candidate, isGranted)
      if (reasons.length > 0) {
        return { ok: false, reasons }
      }
      const isClosed = loops.comparisons().some((item) => item.runId === run.runId)
      const { datasets, store } = await recordedStoreFor(context, db, input.projectKey)
      if (input.action === 'open-loop-attempt') {
        await openAttemptFolders(
          store,
          run.runId,
          Date.now() + PANEL_BUDGET_MS,
          loopFindWork(run, isClosed)
        )
        const schedule = scheduleOf(run)
        return {
          ok: true,
          folders: openFolders(store, run.runId).map((folder) => ({
            workspaceId: folder.workspaceId,
            arm: folder.arm,
            caseKey:
              schedule.find((item) => item.operationId === folder.operationId)?.caseKey ?? null,
            path: folder.path
          }))
        }
      }
      if (input.action === 'take-loop-attempt') {
        await takeResult(
          store,
          input.workspaceId,
          {
            ended: input.ended,
            durationMs: input.durationMs,
            spend:
              input.spendMicros === null ? null : { currency: 'USD', micros: input.spendMicros },
            isNewSession: input.isNewSession,
            environment: null,
            providers: null,
            repair: null
          },
          person,
          loopFindWork(run, isClosed)
        )
        return { ok: true }
      }
      if (input.action === 'score-loop-paired-run') {
        const scored = await scoreLoopPairedRun(store, run)
        return { ok: true, scored }
      }
      const recordings = scheduleOf(run).map((attempt) =>
        loadRecording(store, run.runId, attempt.ordinal)
      )
      const caseDigests = run.cases.map((pinned) => {
        try {
          return {
            caseKey: pinned.caseKey,
            digest: datasets.cases.get(pinned.caseKey, pinned.revision).digest
          }
        } catch {
          return { caseKey: pinned.caseKey, digest: null }
        }
      })
      const comparison = deriveLoopComparison({
        run,
        recordings,
        results: datasets.experiments.evaluatorResults(run.datasetExperimentId),
        evaluatorCases: evaluatorCases(store, run.datasetExperimentId),
        caseDigests,
        isUnreplayable:
          datasets.experiments.get(run.datasetExperimentId).unreplayableReason !== null,
        now: Date.now()
      })
      loops.saveComparison(comparison, Date.now())
      return { ok: true, comparison }
    })
  )
}
