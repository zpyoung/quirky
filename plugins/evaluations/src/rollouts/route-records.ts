import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  actorSchema,
  decisionReason,
  epochMsSchema,
  sha256Schema,
  tokenSchema,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import { VERDICT_DOCUMENT } from '../experiments/experiment-run'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import {
  approveRoute,
  reopenApprovedRoute,
  type ApprovedRoute,
  type RouteRecord,
  type RouteResult
} from './approved-route'
import { refuse, type Result } from './deployment-change'
import type { Action } from './deployment-service'
import type { DeploymentState } from './deployment-state'
import {
  assessRouteDrift,
  reinstateRoute,
  suspendRoute,
  type DriftPolicy,
  type RouteDrift,
  type RouteRun
} from './route-drift'
import { deploymentKey, readableDeployment, readDeployment } from './stored-deployment'

const ROUTE = 'route'

const routeChangeSchema = z.strictObject({
  operationId: tokenSchema,
  kind: z.enum(['approve', 'withdraw', 'suspend', 'reinstate']),
  /** Null when nobody asked for it, as with drift. */
  actor: actorSchema.nullable(),
  at: epochMsSchema,
  /** The route as it was afterwards, which stays in the documents. */
  digest: sha256Schema
})

/** `digest` in the last change is the route of now. */
const routeStateSchema = z.strictObject({
  version: z.literal(1),
  changes: z.array(routeChangeSchema).min(1)
})

type RouteChange = z.infer<typeof routeChangeSchema>
type StoredRoute = { revision: number; changes: RouteChange[]; digest: string; record: unknown }

const routeKey = (projectKey: string, deploymentId: string): StateKey => ({
  projectKey,
  kind: ROUTE,
  stateId: deploymentId
})

function readRoute(records: EvaluationRecords, key: StateKey): StoredRoute | null {
  const stored = records.state(key)
  const changes = stored ? routeStateSchema.parse(stored.state).changes : []
  const digest = changes.at(-1)?.digest
  if (stored === null || digest === undefined) {
    return null
  }
  const record = records.document(key.projectKey, ROUTE, digest)
  return { revision: stored.revision, changes, digest, record }
}

/** 0 before the first approval. */
export function routeRevision(records: EvaluationRecords, deployment: StateKey): number {
  return readRoute(records, routeKey(deployment.projectKey, deployment.stateId))?.revision ?? 0
}

function saveRoute(
  records: EvaluationRecords,
  key: StateKey,
  stored: StoredRoute | null,
  route: ApprovedRoute,
  change: Omit<RouteChange, 'digest'>
): void {
  const digest = canonicalDigest(ROUTE, route)
  const { at } = change
  const state = { version: 1, changes: [...(stored?.changes ?? []), { ...change, digest }] }
  records.putDocument(key.projectKey, ROUTE, digest, route, at)
  if (stored === null) {
    records.openState(key, { documentDigest: null, state, at })
  } else {
    records.saveState(key, stored.revision, { state, isOpen: true, at })
  }
}

/** One decision of a person about the route of one deployment. */
function decideRoute(
  records: EvaluationRecords,
  deployment: StateKey,
  { operationId, expectedRevision }: Action,
  kind: RouteChange['kind'],
  actor: Actor,
  now: number,
  change: (route: ApprovedRoute | null, state: DeploymentState) => RouteResult
): Result {
  if (actor.kind !== 'user') {
    return refuse('owner_is_not_a_user', actor.id)
  }
  const key = routeKey(deployment.projectKey, deployment.stateId)
  return records.transaction((): Result => {
    const { lifecycle } = readDeployment(records, deployment)
    const stored = readRoute(records, key)
    const earlier = stored?.changes.find((entry) => entry.operationId === operationId)
    if (earlier) {
      return earlier.kind === kind
        ? { ok: true, replayed: true, reasons: [] }
        : refuse('operation_conflict', operationId)
    }
    if ((stored?.revision ?? 0) !== expectedRevision) {
      return refuse('state_changed', key.stateId)
    }
    const current = stored && reopenApprovedRoute(stored.record, lifecycle)
    const next = current && !current.ok ? current : change(current?.route ?? null, lifecycle)
    if (!next.ok) {
      return next
    }
    saveRoute(records, key, stored, next.route, { operationId, kind, actor, at: now })
    return { ok: true, reasons: [] }
  })
}

type RouteTerms = Pick<RouteRecord, 'providers' | 'mandatoryChecks' | 'expiresAt'>

/** Makes or renews the route of a promoted deployment. It can't lift a suspension. */
export function approveStoredRoute(
  records: EvaluationRecords,
  deployment: StateKey,
  action: Action,
  terms: RouteTerms,
  actor: Actor,
  now: number
): Result {
  return decideRoute(records, deployment, action, 'approve', actor, now, (route, state) =>
    approveRoute(state, terms, route)
  )
}

const noRoute = (code: string, subject: string): RouteResult => ({
  ok: false,
  reasons: [decisionReason(code, subject)]
})

/** For good. The next decision no longer uses it; past ones keep the route they were made with. */
export function withdrawStoredRoute(
  records: EvaluationRecords,
  deployment: StateKey,
  action: Action,
  actor: Actor,
  now: number
): Result {
  return decideRoute(records, deployment, action, 'withdraw', actor, now, (route) =>
    route === null || route.status === 'withdrawn'
      ? noRoute(route ? 'route_withdrawn' : 'route_unknown', deployment.stateId)
      : { ok: true, route: { ...route, status: 'withdrawn', suspension: null } }
  )
}

/** Needs an experiment that our runner stored and that began after the suspension. */
export function reinstateStoredRoute(
  records: EvaluationRecords,
  deployment: StateKey,
  action: Action,
  { verdict, providers }: { verdict: EvaluationVerdict; providers: string | null },
  actor: Actor,
  now: number
): Result {
  const { projectKey, stateId } = deployment
  return decideRoute(records, deployment, action, 'reinstate', actor, now, (route) =>
    route === null
      ? noRoute('route_unknown', stateId)
      : records.document(projectKey, VERDICT_DOCUMENT, evaluationVerdictDigest(verdict)) === null
        ? noRoute('verdict_not_recorded', verdict.id)
        : reinstateRoute(route, verdict, { providers, now })
  )
}

/** Run on a schedule. Null when there is no route that can still be suspended. */
export function checkRouteDrift(
  records: EvaluationRecords,
  deployment: StateKey,
  evidence: { earlier: readonly RouteRun[]; recent: readonly RouteRun[]; policy: DriftPolicy },
  now: number
): RouteDrift | null {
  const key = routeKey(deployment.projectKey, deployment.stateId)
  return records.transaction(() => {
    const stored = readRoute(records, key)
    const current =
      stored && reopenApprovedRoute(stored.record, readDeployment(records, deployment).lifecycle)
    if (!current?.ok || current.route.status !== 'approved') {
      return null
    }
    const { route } = current
    const drift = assessRouteDrift({ route, ...evidence })
    const next = suspendRoute(route, drift, now)
    if (next !== route) {
      const operationId = `drift:${stored?.revision ?? 0}`
      saveRoute(records, key, stored, next, { operationId, kind: 'suspend', actor: null, at: now })
    }
    return drift
  })
}

export type ProjectRoutes = {
  /** Withdrawn, suspended and expired ones too, so that a decision can say why it left them out. */
  routes: ApprovedRoute[]
  digests: string[]
  /** Their deployment no longer vouches for them, such as after a rollback, or can't be read. */
  unusable: { deploymentId: string; reasons: DecisionReason[] }[]
}

export function projectRoutes(records: EvaluationRecords, projectKey: string): ProjectRoutes {
  const found: ProjectRoutes = { routes: [], digests: [], unusable: [] }
  for (const key of records.openStates(projectKey, ROUTE)) {
    const stored = readRoute(records, key)
    const deployment = readableDeployment(records, deploymentKey(projectKey, key.stateId))
    const current =
      stored &&
      (deployment
        ? reopenApprovedRoute(stored.record, deployment.lifecycle)
        : noRoute('deployment_unreadable', key.stateId))
    if (stored && current?.ok) {
      found.routes.push(current.route)
      found.digests.push(stored.digest)
    } else if (current && !current.ok) {
      found.unusable.push({ deploymentId: key.stateId, reasons: current.reasons })
    }
  }
  return found
}
