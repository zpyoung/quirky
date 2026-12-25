import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  actorSchema,
  decisionReason,
  epochMsSchema,
  sha256Schema,
  tokenSchema,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import { refuse, type Result } from './deployment-change'
import type { Action } from './deployment-service'
import { projectRoutes } from './route-records'
import { projectRules } from './rule-records'
import {
  previewRoutes,
  routeDecisionSchema,
  routingTaskSchema,
  selectorEnvironmentSchema,
  selectRoute,
  type RouteDecision,
  type RoutingTask,
  type SelectorEnvironment,
  type SelectorInput
} from './selection-rules'

const DECISION_DOCUMENT = 'route-decision'

const settingsSchema = z.strictObject({
  enabled: z.boolean(),
  mode: z.enum(['recommend', 'apply'])
})

const settingsChangeSchema = settingsSchema.extend({
  operationId: tokenSchema,
  actor: actorSchema,
  at: epochMsSchema
})

/** The last change is what holds now. */
const selectorSchema = z.strictObject({
  version: z.literal(1),
  changes: z.array(settingsChangeSchema).min(1)
})

type Settings = z.infer<typeof settingsSchema>
type SettingsChange = z.infer<typeof settingsChangeSchema>

/** With the documents behind the digests, all that `selectRoute` was given. */
const decisionRecordSchema = z.strictObject({
  version: z.literal(1),
  runId: tokenSchema,
  task: routingTaskSchema,
  environment: selectorEnvironmentSchema,
  settings: settingsSchema,
  ruleDigests: z.array(sha256Schema),
  routeDigests: z.array(sha256Schema),
  decision: routeDecisionSchema,
  at: epochMsSchema
})

export type RouteDecisionRecord = z.infer<typeof decisionRecordSchema>

const settingsKey = (projectKey: string): StateKey => ({
  projectKey,
  kind: 'route-selector',
  stateId: 'settings'
})

/** Who chose what, oldest first. */
export function selectorHistory(records: EvaluationRecords, projectKey: string): SettingsChange[] {
  const stored = records.state(settingsKey(projectKey))
  return stored === null ? [] : selectorSchema.parse(stored.state).changes
}

/** Until a person decides otherwise, the selector only recommends. */
export function selectorSettings(
  records: EvaluationRecords,
  projectKey: string
): Settings & { revision: number } {
  const changes = selectorHistory(records, projectKey)
  const { enabled, mode } = changes.at(-1) ?? { enabled: true, mode: 'recommend' as const }
  return { enabled, mode, revision: changes.length }
}

export function setSelector(
  records: EvaluationRecords,
  projectKey: string,
  { operationId, expectedRevision, enabled, mode }: Settings & Action,
  actor: Actor,
  now: number
): Result {
  if (actor.kind !== 'user') {
    return refuse('owner_is_not_a_user', actor.id)
  }
  const key = settingsKey(projectKey)
  return records.transaction((): Result => {
    const changes = selectorHistory(records, projectKey)
    const earlier = changes.find((entry) => entry.operationId === operationId)
    if (earlier) {
      return earlier.enabled === enabled && earlier.mode === mode
        ? { ok: true, replayed: true, reasons: [] }
        : refuse('operation_conflict', operationId)
    }
    const revision = changes.length
    if (revision !== expectedRevision) {
      return refuse('state_changed', key.stateId)
    }
    const change: SettingsChange = { operationId, actor, at: now, enabled, mode }
    const state = { version: 1, changes: [...changes, change] }
    if (revision === 0) {
      records.openState(key, { documentDigest: null, state, at: now })
    } else {
      records.saveState(key, revision, { state, isOpen: true, at: now })
    }
    return { ok: true, reasons: [] }
  })
}

function selectorInput(
  records: EvaluationRecords,
  projectKey: string,
  environment: SelectorEnvironment
): { input: SelectorInput; ruleDigests: string[]; routeDigests: string[] } {
  const { enabled, mode } = selectorSettings(records, projectKey)
  const { rules, digests: ruleDigests } = projectRules(records, projectKey)
  const { routes, digests: routeDigests } = projectRoutes(records, projectKey)
  return { input: { ...environment, enabled, mode, rules, routes }, ruleDigests, routeDigests }
}

/** What the rules of now would say about past tasks. It stores and sends nothing. */
export function previewProject(
  records: EvaluationRecords,
  projectKey: string,
  tasks: readonly RoutingTask[],
  environment: SelectorEnvironment
): ReturnType<typeof previewRoutes> {
  return previewRoutes(tasks, selectorInput(records, projectKey, environment).input)
}

const decisionId = (runId: string): string => canonicalDigest('route-decision-run', runId)

export function routeDecisionOf(
  records: EvaluationRecords,
  projectKey: string,
  runId: string
): RouteDecisionRecord | null {
  const stored = records.document(projectKey, DECISION_DOCUMENT, decisionId(runId))
  return stored === null ? null : decisionRecordSchema.parse(stored)
}

/** Decides once per run. A repeat gets the first answer, even after a rule or route has changed. */
export function decideForRun(
  records: EvaluationRecords,
  projectKey: string,
  { runId, task, environment }: Pick<RouteDecisionRecord, 'runId' | 'task' | 'environment'>
):
  | { ok: true; replayed: boolean; decision: RouteDecision }
  | { ok: false; reasons: DecisionReason[] } {
  return records.transaction(() => {
    const stored = routeDecisionOf(records, projectKey, runId)
    if (stored) {
      return canonicalJson(stored.task) === canonicalJson(task)
        ? { ok: true, replayed: true, decision: stored.decision }
        : { ok: false, reasons: [decisionReason('run_conflict', runId)] }
    }
    if (task.cohort.projectKey !== projectKey) {
      return { ok: false, reasons: [decisionReason('task_other_project', runId)] }
    }
    const { input, ruleDigests, routeDigests } = selectorInput(records, projectKey, environment)
    const { enabled, mode, now } = input
    const record: RouteDecisionRecord = {
      version: 1,
      runId,
      task,
      environment,
      settings: { enabled, mode },
      ruleDigests,
      routeDigests,
      decision: selectRoute(task, input),
      at: now
    }
    records.putDocument(projectKey, DECISION_DOCUMENT, decisionId(runId), record, now)
    return { ok: true, replayed: false, decision: record.decision }
  })
}
