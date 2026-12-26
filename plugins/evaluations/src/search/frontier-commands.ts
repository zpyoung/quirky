import { z } from 'zod'
import {
  answer,
  isEvaluator,
  uploads,
  type DatasetContext,
  type WithProjectDb
} from '../dataset/dataset-commands'
import { DatasetProblem, holdsSealedCases } from '../dataset/case-store'
import { EvaluatorVault } from '../dataset/evaluator-vault'
import { isSameActor, sha256Schema, tokenSchema } from '../evidence/evidence-records'
import { ownerActor } from '../evidence/owner-actor'
import { handoffToDeployment } from '../deployments/deployment-handoff'
import { deploymentPlanFileSchema } from '../deployments/deployment-plan'
import { openDeployment } from '../deployments/deployment-store'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { EXPERIMENT, openRun } from '../experiments/experiment-run'
import { storedVerdicts } from '../experiments/experiment-results'
import type { EvaluationsDb } from '../store/evaluations-db'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import { openRecords } from '../records/sealed-records'
import { configurationNames } from './frontier-names'
import type { FrontierEvent } from './frontier-records'
import { describeEntry, describeFrontier, summarizeFrontier } from './frontier-report'
import {
  freezeIntendedCandidate,
  FRONTIER,
  invalidateFrontiers,
  isDamaged,
  loadFrontier,
  type LoadedFrontier
} from './frontier-store'

const LIST_LIMIT = 50

const projectKey = z.string().min(1)
const frontierId = tokenSchema

const readInput = z.discriminatedUnion('view', [
  z.strictObject({ projectKey, view: z.literal('list') }),
  z.strictObject({
    projectKey,
    view: z.literal('frontier'),
    frontierId,
    offset: z.number().int().nonnegative().default(0)
  }),
  z.strictObject({
    projectKey,
    view: z.literal('entry'),
    frontierId,
    configuration: sha256Schema
  })
])
const actInput = z.discriminatedUnion('action', [
  z.strictObject({
    projectKey,
    action: z.literal('name-candidate'),
    frontierId,
    /** Of the comparison that the person was looking at. */
    digest: sha256Schema,
    choice: sha256Schema
  }),
  z.strictObject({
    projectKey,
    action: z.literal('handoff'),
    frontierId,
    uploadId: z.string().min(1).max(64)
  }),
  z.strictObject({
    projectKey,
    action: z.literal('withdraw'),
    frontierId,
    kind: z.enum(['candidate-withdrawn', 'provider-drift']),
    subject: sha256Schema,
    note: z.string().trim().min(1).max(2000)
  })
])

async function openedRecords({ secrets }: DatasetContext, db: EvaluationsDb) {
  return openRecords(db, await EvaluatorVault.open(secrets, holdsSealedCases(db)))
}

function explained<T>(work: () => T): T {
  try {
    return work()
  } catch (error) {
    if (isDamaged(error)) {
      throw new DatasetProblem('frontier_changed_in_store')
    }
    throw error
  }
}

function load(records: EvaluationRecords, key: StateKey): LoadedFrontier {
  const loaded = explained(() => loadFrontier(records, key))
  if (loaded === null) {
    throw new DatasetProblem('frontier_unknown')
  }
  return loaded
}

function listFrontiers(records: EvaluationRecords, project: string) {
  const keys = records.openStates(project, FRONTIER).toReversed()
  return {
    count: keys.length,
    frontiers: keys.slice(0, LIST_LIMIT).map((key) => {
      try {
        const loaded = load(records, key)
        const chosen = loaded.record.entries.filter(
          ({ result }) => result.configurationDigest === loaded.intended?.configurationDigest
        )
        return summarizeFrontier(key, loaded, configurationNames(records, project, chosen))
      } catch (error) {
        // One damaged comparison must not hide the others.
        if (error instanceof DatasetProblem) {
          return { frontierId: key.stateId, isDamaged: true }
        }
        throw error
      }
    })
  }
}

export async function readFrontiers(
  context: DatasetContext,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = readInput.parse(rawInput)
  const { projectKey: project } = input
  return withProjectDb(project, (db) =>
    answer<object>(async () => {
      const records = await openedRecords(context, db)
      if (!isEvaluator(context)) {
        if (input.view !== 'list') {
          throw new Error('scope_denied')
        }
        // A paired device gets a count only: names and results can tell what was tested.
        return { count: records.openStates(project, FRONTIER).length }
      }
      if (input.view === 'list') {
        return listFrontiers(records, project)
      }
      const key = { projectKey: project, kind: FRONTIER, stateId: input.frontierId }
      const loaded = load(records, key)
      const nameOf = configurationNames(records, project, loaded.record.entries)
      if (input.view === 'frontier') {
        return describeFrontier(key, loaded, nameOf, input.offset)
      }
      const entry = describeEntry(records, key, loaded, input.configuration, nameOf)
      if (!entry) {
        throw new DatasetProblem('frontier_unknown')
      }
      return entry
    })
  )
}

/** Only what this comparison shows can be withdrawn, so a wrong digest can't block later results. */
function isShown({ record }: LoadedFrontier, { kind, subject }: FrontierEvent): boolean {
  return kind === 'provider-drift'
    ? record.rules.basis.providers === subject
    : record.rows.some(
        ({ configurationDigest, isBaseline }) => configurationDigest === subject && !isBaseline
      )
}

/** Every stored verdict of the project, wherever its experiment keeps it. */
function allVerdicts(records: EvaluationRecords, project: string): EvaluationVerdict[] {
  const keys = [
    ...records.openStates(project, EXPERIMENT),
    ...records.closedStates(project, EXPERIMENT)
  ]
  return keys.flatMap((key) => {
    const run = openRun(records, key)?.run
    return run ? storedVerdicts(records, project, run.frozen.digest) : []
  })
}

export async function changeFrontiers(
  context: DatasetContext,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = actInput.parse(rawInput)
  const person = ownerActor(context)
  const { projectKey: project } = input
  return withProjectDb(project, (db) =>
    answer<object>(async () => {
      const records = await openedRecords(context, db)
      const key = { projectKey: project, kind: FRONTIER, stateId: input.frontierId }
      const loaded = load(records, key)
      if (input.action === 'name-candidate') {
        const { digest, choice: chosenId } = input
        const choice = { mode: 'ask' as const, order: [], chosenId, incumbentId: null }
        const named = freezeIntendedCandidate(
          records,
          key,
          { digest, choice, namedBy: person },
          Date.now()
        )
        return named.ok
          ? { ok: true }
          : { reasons: named.reasons.map(({ code, subject }) => ({ code, subject })) }
      }
      if (input.action === 'handoff') {
        const draft = uploads.take(`${project}/${input.uploadId}`, 'invalid_deployment')
        const parsed = deploymentPlanFileSchema.safeParse(draft)
        if (!parsed.success) {
          const paths = [...new Set(parsed.error.issues.map(({ path }) => path.join('.')))]
          return {
            reasons: paths.map((path) => ({ code: 'plan_malformed', subject: path }))
          }
        }
        if (loaded.intended === null) {
          return {
            reasons: [
              {
                code: 'handoff_candidate_not_named',
                subject: input.frontierId
              }
            ]
          }
        }
        const file = parsed.data
        // The reviewer in the file must be the person handing it over now, never a forged actor.
        if (!isSameActor(file.reviewer.actor, person)) {
          return {
            reasons: [
              {
                code: 'deployment_reviewer_not_caller',
                subject: file.reviewer.decisionId
              }
            ]
          }
        }
        const handed = handoffToDeployment({
          record: loaded.record,
          intended: loaded.intended,
          verdicts: allVerdicts(records, project),
          deploymentId: file.deploymentId,
          name: file.name,
          author: file.author,
          candidate: file.candidate,
          prior: file.prior,
          scoring: file.scoring,
          shortlistDigest: file.shortlistDigest,
          reviewer: file.reviewer,
          budget: file.budget,
          minimumUnits: file.minimumUnits,
          observationWindowMs: file.observationWindowMs,
          liveTrialPercent: file.liveTrialPercent,
          criticalConstraints: file.criticalConstraints,
          now: Date.now()
        })
        if (!handed.ok) {
          return {
            reasons: handed.reasons.map(({ code, subject }) => ({ code, subject }))
          }
        }
        const opened = openDeployment(
          records,
          project,
          handed.frozen,
          Date.now(),
          loaded.record.rules.basis.providers
        )
        return opened.ok
          ? { ok: true, deploymentId: file.deploymentId }
          : {
              reasons: opened.reasons.map(({ code, subject }) => ({ code, subject }))
            }
      }
      const { kind, subject, note } = input
      const event = { kind, subject, note, by: person, at: Date.now() }
      if (!isShown(loaded, event)) {
        throw new DatasetProblem('frontier_unknown')
      }
      explained(() => invalidateFrontiers(records, project, event))
      return { ok: true }
    })
  )
}
