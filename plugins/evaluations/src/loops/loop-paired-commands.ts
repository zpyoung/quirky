import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { answer, openDatasets, type WithProjectDb } from '../dataset/dataset-commands'
import { canonicalDigest } from '../evidence/canonical-digest'
import { sha256Schema, tokenSchema } from '../evidence/evidence-records'
import { loadRecording, recordedStore } from '../experiments/attempt-recording'
import { closeFolder, folderOf } from '../experiments/attempt-folders'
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
import { policyOf } from './loop-cohorts'
import {
  digestOfLoopPolicy,
  loopPolicyDigestOf,
  loopRecommendationScope,
  revalidateLoopRecommendation
} from './loop-recommendation'
import {
  candidateHypothesisReasons,
  loopCandidateScope,
  loopPolicyCandidateDigest,
  type LoopPolicyCandidate
} from './loop-policy-candidate'
import {
  createLoopPairedRun,
  deriveLoopComparison,
  loopArmBindingDrift,
  loopArmPolicySchema,
  loopArmSubject,
  loopFindWork,
  openLoopFolders,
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
  }),
  z.strictObject({
    projectKey,
    action: z.literal('abandon-loop-attempt'),
    runId: tokenSchema,
    workspaceId: tokenSchema
  }),
  z.strictObject({
    projectKey,
    action: z.literal('abandon-loop-paired-run'),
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
  const verdict =
    recommendation &&
    revalidateLoopRecommendation(recommendation, {
      loops: judged,
      isHistoryComplete:
        isGranted && isLoopHistoryComplete(judged, loops.sync(), loops.isObserving()),
      familyOf: familyMapOf(db, projectKey),
      familyDigest: familyGroupingOf(db, projectKey)?.digest ?? null,
      ruleDigest: outcomeRuleDigest(db, projectKey),
      withdrawnScopes: loops.withdrawnScopes(),
      selectedPolicyDigest: loops.policyChoiceDigest(candidate.conditions)
    })
  const hypothesis = recommendation && {
    evidence: recommendation.evidence,
    invalidReasons: verdict?.ok === false ? verdict.reasons : []
  }
  reasons.push(
    ...candidateHypothesisReasons(candidate, hypothesis).map(({ code, subject }) => ({
      code,
      subject
    }))
  )
  return reasons
}

export const isGrantedNow = async (context: Context, projectKey: string): Promise<boolean> =>
  context.projects
    .catalog()
    .then(({ approved }) => approved.includes(projectKey))
    .catch(() => false)

export async function recordedStoreFor(context: Context, db: EvaluationsDb, projectKey: string) {
  const { path } = await context.profile.directory()
  const datasets = await openDatasets(context, db, projectKey, {
    hostFolders: attemptHostFolders(path)
  })
  return { datasets, store: recordedStore(datasets) }
}

/**
 * Ends the folders of a project's runs. Call it before the runs are deleted: afterwards no page lists
 * those folders, and one that stays open holds back hidden tests in every project.
 */
export async function closeLoopFolders(
  context: Context,
  db: EvaluationsDb,
  projectKey: string
): Promise<void> {
  const runs = new StoredLoops(db, projectKey).pairedRuns()
  if (runs.length === 0) {
    return
  }
  const { store } = await recordedStoreFor(context, db, projectKey)
  for (const { runId } of runs) {
    for (const { workspaceId } of openFolders(store, runId)) {
      await closeFolder(store, workspaceId)
    }
  }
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
        if (
          loops
            .pairedRuns()
            .some(
              (run) =>
                run.candidateDigest === input.candidateDigest && !loops.isPairedRunOver(run.runId)
            )
        ) {
          return {
            ok: false,
            reasons: [{ code: 'loop_run_already_open', subject: input.candidateDigest }]
          }
        }
        // The actual approved setups, from public sources only: the candidate's own
        // policy record and a loop that ran the baseline policy. Either one missing
        // or drifted from its pinned digest refuses before anything is registered.
        const candidatePolicy = loopArmPolicySchema.safeParse(candidate.policy)
        const judged = judgeLoops(db, input.projectKey, loops, Date.now())
        const baselineLoop = judged.find(
          (loop) =>
            loop.summary !== null && loopPolicyDigestOf(loop) === candidate.baselinePolicyDigest
        )
        const baselinePolicy =
          baselineLoop?.summary === null || baselineLoop?.summary === undefined
            ? null
            : loopArmPolicySchema.safeParse(policyOf(baselineLoop.summary))
        if (
          !candidatePolicy.success ||
          !baselinePolicy?.success ||
          digestOfLoopPolicy(candidatePolicy.data) !== candidate.policyDigest ||
          digestOfLoopPolicy(baselinePolicy.data) !== candidate.baselinePolicyDigest
        ) {
          return {
            ok: false,
            reasons: [{ code: 'loop_arm_setup_unavailable', subject: input.candidateDigest }]
          }
        }
        const datasets = await openDatasets(context, db, input.projectKey).catch(() => null)
        if (!datasets) {
          return {
            ok: false,
            reasons: [{ code: 'loop_dataset_unavailable', subject: input.candidateDigest }]
          }
        }
        // Consent is re-asked after the await above, before registering anything.
        const grantedNow = await isGrantedNow(context, input.projectKey)
        if (!grantedNow) {
          return {
            ok: false,
            reasons: [{ code: 'loop_history_incomplete', subject: input.projectKey }]
          }
        }
        // Final validation, registration and storing run in one database
        // transaction (nested store transactions join it): candidate, duplicate
        // guard, intactness and every pinned case are re-queried inside, and
        // any refusal or thrown error rolls the registration back with the run,
        // so a failed start never orphans an experiment without its run.
        const refused = new Error('loop_start_refused')
        let refusal: LoopRefusal[] | null = null
        const bail = (reasons: LoopRefusal[]): never => {
          refusal = reasons
          throw refused
        }
        let run: LoopPairedRun
        try {
          run = db.transaction(() => {
            const pinnedCandidate = loops
              .candidates()
              .find((item) => loopPolicyCandidateDigest(item) === input.candidateDigest)
            if (!pinnedCandidate) {
              refusal = [{ code: 'loop_candidate_not_intact', subject: input.candidateDigest }]
              throw refused
            }
            const reasonsNow = candidateIntactReasons(
              db,
              input.projectKey,
              loops,
              pinnedCandidate,
              grantedNow
            )
            if (reasonsNow.length > 0) {
              bail(reasonsNow)
            }
            if (
              loops
                .pairedRuns()
                .some(
                  (item) =>
                    item.candidateDigest === input.candidateDigest &&
                    !loops.isPairedRunOver(item.runId)
                )
            ) {
              bail([{ code: 'loop_run_already_open', subject: input.candidateDigest }])
            }
            const freeze = datasets.partitions.get(pinnedCandidate.dataset.freezeId)
            for (const pinned of pinnedCandidate.cases) {
              let digest: string | null = null
              let cohortMatches = false
              try {
                const stored = datasets.cases.get(pinned.caseKey, pinned.revision)
                digest = stored.digest
                cohortMatches =
                  stored.facts.taskClass === pinnedCandidate.cohort.taskClass &&
                  stored.facts.risk === pinnedCandidate.cohort.risk
              } catch {
                digest = null
              }
              const member = freeze.members.find(
                (item) =>
                  item.caseKey === pinned.caseKey &&
                  item.revision === pinned.revision &&
                  item.digest === pinned.digest &&
                  item.partition === 'validation'
              )
              if (!member || digest !== pinned.digest || !cohortMatches) {
                bail([{ code: 'loop_run_case_mismatch', subject: pinned.caseKey }])
              }
            }
            const registered = datasets.experiments.register(
              pinnedCandidate.dataset.freezeId,
              'shortlist',
              [loopArmSubject('candidate', candidatePolicy.data)],
              loopArmSubject('baseline', baselinePolicy.data)
            )
            const tasks = datasets.experiments.evaluatorTasks(registered.experimentId)
            const cases: LoopPairedRun['cases'] = []
            for (const pinned of pinnedCandidate.cases) {
              const task = tasks.find((item) => item.caseKey === pinned.caseKey)
              if (!task) {
                refusal = [{ code: 'loop_run_case_mismatch', subject: pinned.caseKey }]
                throw refused
              }
              cases.push({
                caseKey: pinned.caseKey,
                revision: pinned.revision,
                digest: pinned.digest,
                taskId: task.taskId
              })
            }
            const created = createLoopPairedRun({
              runId: `looprun-${randomUUID()}`,
              candidate: pinnedCandidate,
              candidateDigest: input.candidateDigest,
              datasetExperimentId: registered.experimentId,
              cases,
              baselinePolicy: baselinePolicy.data,
              candidatePolicy: candidatePolicy.data,
              now: Date.now()
            })
            loops.savePairedRun(created, Date.now())
            return created
          })
        } catch (error) {
          if (error === refused && refusal !== null) {
            return { ok: false, reasons: refusal }
          }
          throw error
        }
        return { ok: true, run }
      }
      const found = runKnown(input.runId)
      if (!('runId' in found)) {
        return { ok: false, reasons: found }
      }
      const run = found
      // Cleanup first, before any candidate guard: closing folders deletes only
      // disposable work, so it stays reachable after revocation, withdrawal or
      // a vanished candidate, scoped to this exact project and run, and never
      // returns a path.
      if (input.action === 'abandon-loop-attempt' || input.action === 'abandon-loop-paired-run') {
        const { store } = await recordedStoreFor(context, db, input.projectKey)
        if (input.action === 'abandon-loop-attempt') {
          const folder = folderOf(store, input.workspaceId)
          if (folder.experimentId !== run.runId) {
            return { ok: false, reasons: [{ code: 'loop_run_unknown', subject: input.runId }] }
          }
          await closeFolder(store, input.workspaceId)
          return { ok: true }
        }
        const folders = openFolders(store, run.runId)
        for (const folder of folders) {
          await closeFolder(store, folder.workspaceId)
        }
        return { ok: true, closed: folders.length }
      }
      const drift = () => loopArmBindingDrift(run).map((code) => ({ code, subject: run.runId }))
      // A derived comparison is immutable: derive returns it as-is forever, and
      // every other action on a closed run is refused before any new work.
      const existingComparison = loops.comparisons().find((item) => item.runId === run.runId)
      if (existingComparison) {
        if (input.action === 'derive-loop-comparison') {
          // Even the immutable closed result is data: fresh grant and integrity
          // are rechecked before any of it is returned.
          const grantedNow = await isGrantedNow(context, input.projectKey)
          const candidateNow = candidateOfRun(run)
          const reasons = [
            ...(candidateNow
              ? candidateIntactReasons(db, input.projectKey, loops, candidateNow, grantedNow)
              : [{ code: 'loop_candidate_not_intact', subject: run.candidateDigest }]),
            ...drift()
          ]
          if (reasons.length > 0) {
            return { ok: false, reasons }
          }
          return { ok: true, comparison: existingComparison }
        }
        return { ok: false, reasons: [{ code: 'loop_run_closed', subject: run.runId }] }
      }
      const candidate = candidateOfRun(run)
      if (!candidate) {
        return {
          ok: false,
          reasons: [{ code: 'loop_candidate_not_intact', subject: run.candidateDigest }]
        }
      }
      const reasons = [
        ...candidateIntactReasons(db, input.projectKey, loops, candidate, isGranted),
        ...drift()
      ]
      if (reasons.length > 0) {
        return { ok: false, reasons }
      }
      const { datasets, store } = await recordedStoreFor(context, db, input.projectKey)
      // Consent, closed state and snapshot are recomputed after every await
      // above, immediately before any folder opens, seals, scores or derives.
      const grantedNow = await isGrantedNow(context, input.projectKey)
      const reasonsNow = [
        ...candidateIntactReasons(db, input.projectKey, loops, candidate, grantedNow),
        ...drift()
      ]
      if (reasonsNow.length > 0) {
        return { ok: false, reasons: reasonsNow }
      }
      const closedNow = loops.comparisons().find((item) => item.runId === run.runId)
      if (closedNow) {
        if (input.action === 'derive-loop-comparison') {
          return { ok: true, comparison: closedNow }
        }
        return { ok: false, reasons: [{ code: 'loop_run_closed', subject: run.runId }] }
      }
      const findWork = loopFindWork(run, () => loops.isPairedRunOver(run.runId))
      if (input.action === 'open-loop-attempt') {
        await openAttemptFolders(store, run.runId, Date.now() + PANEL_BUDGET_MS, findWork)
        // Revalidated again after opening, before any path is exposed: on
        // refusal the folders stay stored for resume or abandon, unleaked.
        const grantedAfterOpen = await isGrantedNow(context, input.projectKey)
        const reasonsAfterOpen = loops.isPairedRunOver(run.runId)
          ? [{ code: 'loop_run_closed', subject: run.runId }]
          : [
              ...candidateIntactReasons(db, input.projectKey, loops, candidate, grantedAfterOpen),
              ...drift()
            ]
        if (reasonsAfterOpen.length > 0) {
          return { ok: false, reasons: reasonsAfterOpen }
        }
        return { ok: true, folders: openLoopFolders(store, run) }
      }
      if (input.action === 'take-loop-attempt') {
        const folder = folderOf(store, input.workspaceId)
        const planned = scheduleOf(run).find((item) => item.operationId === folder.operationId)
        if (folder.experimentId !== run.runId || !planned) {
          return { ok: false, reasons: [{ code: 'loop_run_unknown', subject: input.runId }] }
        }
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
          findWork
        )
        return { ok: true }
      }
      if (input.action === 'score-loop-paired-run') {
        // Between attempts, scoring stops itself if consent was revoked or the
        // run closed meanwhile; what was already scored stays scored.
        const { scored, stopped } = await scoreLoopPairedRun(store, run, async () => {
          if (!(await isGrantedNow(context, input.projectKey))) {
            return true
          }
          return loops.isPairedRunOver(run.runId)
        })
        return { ok: true, scored, stopped }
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
