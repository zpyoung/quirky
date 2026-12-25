import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { evaluationVerdictDigest } from '../evidence/evaluation-verdict'
import { configurationDigest, type Actor } from '../evidence/evidence-records'
import { VERDICT_DOCUMENT } from '../experiments/experiment-run'
import type { EvaluationRecords } from '../records/evaluation-records'
import { readableRecords } from '../records/readable-records.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import {
  CANDIDATE,
  COHORT,
  COST,
  deployment,
  FOLLOW_UP,
  outcomeOf,
  PRIOR,
  promoted,
  PROVIDERS,
  QUALITY,
  selection,
  sha,
  START,
  verdictFor
} from './deployment-fixtures'
import { deploymentDigest } from './deployment-record'
import { stopDeployment } from './deployment-service'
import {
  decideForRun,
  previewProject,
  routeDecisionOf,
  selectorHistory,
  selectorSettings,
  setSelector
} from './route-decisions'
import type { DriftPolicy, RouteRun } from './route-drift'
import {
  approveStoredRoute,
  checkRouteDrift,
  projectRoutes,
  reinstateStoredRoute,
  routeRevision,
  withdrawStoredRoute
} from './route-records'
import { projectRules, saveRule, withdrawRule } from './rule-records'
import type { RoutingTask, SelectionRule, SelectorEnvironment } from './selection-rules'
import { openShadowLedger } from './shadow-ledger'
import { DEPLOYMENT, deploymentKey, recordOf } from './stored-deployment'

const PROJECT = COHORT.projectKey
const NOW = START + 10
const key = deploymentKey(PROJECT, deployment.id)
const person: Actor = { kind: 'user', id: 'owner' }
const agent: Actor = { kind: 'agent', id: 'worker' }
const terms = {
  providers: ['provider-a'],
  mandatoryChecks: ['tests'],
  expiresAt: START * 2
}

let db: EvaluationsDb
let records: EvaluationRecords

beforeEach(() => {
  db = new EvaluationsDb(null)
  records = readableRecords(db)
  const digest = deploymentDigest(deployment)
  records.putDocument(PROJECT, DEPLOYMENT, digest, deployment, START)
  records.openState(key, {
    documentDigest: digest,
    state: recordOf({
      lifecycle: { ...promoted, selection: { ...selection, active: CANDIDATE } },
      shadow: openShadowLedger(deployment)
    }),
    at: START
  })
})
afterEach(() => db.close())

const codesOf = (result: { ok: boolean; reasons?: { code: string }[] }) =>
  result.ok ? [] : (result.reasons ?? []).map(({ code }) => code)
const by = (operationId: string, expectedRevision = routeRevision(records, key)) => ({
  operationId,
  expectedRevision
})
const approve = (operationId = 'approve', change: Partial<typeof terms> = {}) =>
  approveStoredRoute(records, key, by(operationId), { ...terms, ...change }, person, NOW)
const statuses = () => projectRoutes(records, PROJECT).routes.map(({ status }) => status)

const policy: DriftPolicy = {
  metrics: [QUALITY],
  constraints: ['permissions'],
  confidence: 0.95,
  minimumUnits: 20,
  followUpMs: FOLLOW_UP,
  providerDigests: { 'provider-a': PROVIDERS }
}
const failedRun: RouteRun = {
  runId: 'run-1',
  taskId: 'task-1',
  cohort: COHORT,
  configuration: CANDIDATE,
  provider: 'provider-a',
  assignedAt: START,
  outcome: outcomeOf('run-1', NOW, { constraints: [{ id: 'permissions', status: 'failed' }] })
}
const drift = (recent: RouteRun[], now = NOW) =>
  checkRouteDrift(records, key, { earlier: [], recent, policy }, now)

const rule: SelectionRule = {
  version: 1,
  id: 'ordinary',
  revision: 1,
  projectKey: PROJECT,
  when: { taskClasses: null, risks: null, signals: {} },
  targets: [configurationDigest(CANDIDATE)],
  comparison: {
    metrics: [{ ...QUALITY, tolerance: 0.01, limit: 0.5 }, COST],
    constraints: ['permissions'],
    order: ['cost', 'correct']
  },
  minimumUnits: 40,
  minimumFollowUpMs: 1000,
  expiresAt: START * 2,
  rollbackTarget: PRIOR,
  provenance: ['experiment-1']
}
const environment: SelectorEnvironment = {
  availableProviders: ['provider-a'],
  projectChecks: ['tests'],
  now: NOW,
  fallback: null,
  userChoice: null
}
const task = (taskId = 'task-1'): RoutingTask => ({
  taskId,
  cohort: COHORT,
  signals: [],
  decidedAt: NOW
})
const decide = (runId: string, taskId?: string) =>
  decideForRun(records, PROJECT, { runId, task: task(taskId), environment })

describe('an approved route', () => {
  it('needs a person and a current screen, and takes each action once', () => {
    expect(codesOf(approveStoredRoute(records, key, by('a'), terms, agent, NOW))).toEqual([
      'owner_is_not_a_user'
    ])
    const first = by('approve')
    const again = () => approveStoredRoute(records, key, first, terms, person, NOW)
    expect(again()).toMatchObject({ ok: true })
    expect(again()).toMatchObject({ ok: true, replayed: true })
    expect(codesOf(withdrawStoredRoute(records, key, first, person, NOW))).toEqual([
      'operation_conflict'
    ])
    expect(codesOf(withdrawStoredRoute(records, key, by('late', 0), person, NOW))).toEqual([
      'state_changed'
    ])
    expect(statuses()).toEqual(['approved'])
  })

  it('stays withdrawn', () => {
    approve()
    expect(withdrawStoredRoute(records, key, by('withdraw'), person, NOW).ok).toBe(true)
    expect(statuses()).toEqual(['withdrawn'])
    expect(codesOf(approve('again'))).toEqual(['route_withdrawn'])
  })

  it('is suspended once for drift, and returns only on a fresh experiment that we stored', () => {
    approve()
    expect(drift([])?.status).toBe('unknown')
    expect(statuses()).toEqual(['approved'])
    expect(drift([failedRun])?.status).toBe('suspend')
    expect(drift([failedRun], NOW + 5)).toBeNull()
    expect(projectRoutes(records, PROJECT).routes).toMatchObject([
      { status: 'suspended', suspension: { at: NOW } }
    ])
    expect(codesOf(approve('again'))).toEqual(['route_suspended'])

    const verdict = verdictFor(
      CANDIDATE,
      { correct: 0.9, cost: 90 },
      { id: 'verdict-2', startedAt: NOW + 1, decidedAt: NOW + 2 }
    )
    const reinstate = (actor: Actor) => {
      const evidence = { verdict, providers: PROVIDERS }
      return reinstateStoredRoute(records, key, by('reinstate'), evidence, actor, NOW + 3)
    }
    expect(codesOf(reinstate(person))).toEqual(['verdict_not_recorded'])
    const digest = evaluationVerdictDigest(verdict)
    records.putDocument(PROJECT, VERDICT_DOCUMENT, digest, verdict, NOW + 2)
    expect(codesOf(reinstate(agent))).toEqual(['owner_is_not_a_user'])
    expect(reinstate(person).ok).toBe(true)
    expect(statuses()).toEqual(['approved'])
  })

  it('is gone as soon as its deployment is rolled back', () => {
    approve()
    saveRule(records, PROJECT, rule, person, NOW)
    expect(decide('run-1')).toMatchObject({ decision: { kind: 'rule' } })
    expect(stopDeployment(records, key, 'stop', person, NOW).ok).toBe(true)
    expect(projectRoutes(records, PROJECT)).toMatchObject({
      routes: [],
      unusable: [{ deploymentId: deployment.id, reasons: [{ code: 'deployment_not_promoted' }] }]
    })
    expect(decide('run-2')).toMatchObject({ decision: { kind: 'pause' } })
  })
})

it('leaves out a route whose deployment can not be read, and keeps the others', () => {
  approve()
  db.db.prepare("UPDATE evaluation_states SET state_json = '{}' WHERE kind = 'deployment'").run()
  expect(projectRoutes(records, PROJECT)).toMatchObject({
    routes: [],
    unusable: [{ deploymentId: deployment.id, reasons: [{ code: 'deployment_unreadable' }] }]
  })
})

describe('a rule', () => {
  it('changes one revision at a time, and refuses the second of two edits', () => {
    expect(codesOf(saveRule(records, PROJECT, rule, agent, NOW))).toEqual(['owner_is_not_a_user'])
    expect(saveRule(records, PROJECT, rule, person, NOW).ok).toBe(true)
    expect(saveRule(records, PROJECT, rule, person, NOW)).toMatchObject({ replayed: true })
    const mine = { ...rule, revision: 2, minimumUnits: 50 }
    const theirs = { ...rule, revision: 2, minimumUnits: 60 }
    expect(saveRule(records, PROJECT, mine, person, NOW).ok).toBe(true)
    for (const late of [theirs, { ...rule, minimumUnits: 1 }, rule]) {
      expect(codesOf(saveRule(records, PROJECT, late, person, NOW))).toEqual(['state_changed'])
    }
    expect(projectRules(records, PROJECT).rules).toEqual([mine])
    expect(codesOf(withdrawRule(records, PROJECT, rule, person, NOW))).toEqual(['state_changed'])
    expect(withdrawRule(records, PROJECT, mine, person, NOW).ok).toBe(true)
    expect(projectRules(records, PROJECT).rules).toEqual([])
    expect(saveRule(records, PROJECT, { ...rule, revision: 3 }, person, NOW).ok).toBe(true)
    expect(projectRules(records, PROJECT).rules).toMatchObject([{ revision: 3 }])
  })
})

describe('a decision', () => {
  beforeEach(() => {
    approve()
    saveRule(records, PROJECT, rule, person, NOW)
  })

  it('only recommends until a person turns that off', () => {
    expect(decide('run-1')).toMatchObject({
      decision: { kind: 'rule', apply: false, configuration: CANDIDATE }
    })
    const set = (actor: Actor, operationId: string, mode: 'apply' | 'recommend' = 'apply') =>
      setSelector(
        records,
        PROJECT,
        { operationId, expectedRevision: 0, enabled: true, mode },
        actor,
        NOW
      )
    expect(codesOf(set(agent, 'a'))).toEqual(['owner_is_not_a_user'])
    expect(set(person, 'a').ok).toBe(true)
    expect(set(person, 'a')).toMatchObject({ ok: true, replayed: true })
    expect(codesOf(set(person, 'a', 'recommend'))).toEqual(['operation_conflict'])
    expect(codesOf(set(person, 'b'))).toEqual(['state_changed'])
    expect(selectorHistory(records, PROJECT)).toEqual([
      { operationId: 'a', actor: person, at: NOW, enabled: true, mode: 'apply' }
    ])
    expect(selectorSettings(records, PROJECT)).toMatchObject({ mode: 'apply', revision: 1 })
    expect(decide('run-2')).toMatchObject({ decision: { apply: true } })
  })

  it('is made once per run and keeps what it was made from', () => {
    const first = decide('run-1')
    withdrawStoredRoute(records, key, by('withdraw'), person, NOW)
    expect(decide('run-1')).toEqual({ ...first, replayed: true })
    expect(codesOf(decide('run-1', 'task-2'))).toEqual(['run_conflict'])
    const stored = routeDecisionOf(records, PROJECT, 'run-1')
    expect(stored).toMatchObject({ settings: { mode: 'recommend' }, environment, task: task() })
    const [ruleDigest, routeDigest] = [stored?.ruleDigests[0], stored?.routeDigests[0]]
    expect(records.document(PROJECT, 'selection-rule', ruleDigest ?? sha('0'))).toEqual(rule)
    expect(records.document(PROJECT, 'route', routeDigest ?? sha('0'))).toMatchObject({
      status: 'approved'
    })
    expect(decide('run-2')).toMatchObject({ decision: { kind: 'pause' } })
  })

  it('previews past tasks without writing anything', () => {
    const count = () => db.db.prepare('SELECT total_changes() AS changes').get()?.changes
    const before = count()
    const { decisions } = previewProject(records, PROJECT, [task(), task('task-2')], environment)
    expect(decisions).toMatchObject([{ kind: 'rule' }, { kind: 'rule' }])
    expect(count()).toBe(before)
  })
})
