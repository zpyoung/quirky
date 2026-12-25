import {
  admissionProblem,
  isAmount,
  isText,
  readReservation,
  reserved
} from './child-tasks-budget.js'
import { accept, refuse, sameJson, withAttempt } from './child-tasks-changes.js'
import {
  budgetRecords,
  childOf,
  heldWorkspaces,
  isDetached,
  latest,
  lineageOf
} from './child-tasks-tree.js'

export const CHILD_TASKS_LIMITS = { children: 128, attempts: 16, depth: 8 }

const RUNNING = ['dispatched', 'working', 'waiting', 'idle']

function readChild(value) {
  const { id, parentId, projectKey, hostId, workspaceId, writes, leaseId, relation } = value ?? {}
  const flags = relation && [
    relation.blocksCompletion,
    relation.cancelWithParent,
    relation.sharesBudget
  ]
  const valid =
    [id, parentId, projectKey, hostId].every(isText) &&
    [workspaceId, leaseId].every((text) => text === null || isText(text)) &&
    typeof writes === 'boolean' &&
    !(writes && workspaceId === null) &&
    flags?.every((flag) => typeof flag === 'boolean')
  if (!valid) {
    return null
  }
  const [blocksCompletion, cancelWithParent, sharesBudget] = flags
  return {
    id,
    parentId,
    projectKey,
    hostId,
    workspaceId,
    writes,
    leaseId,
    relation: { blocksCompletion, cancelWithParent, sharesBudget }
  }
}

function placementProblem(tree, child, ancestors) {
  if (child.id === tree.rootId || ancestors.some(({ id }) => id === child.id)) {
    return 'cycle'
  }
  if (child.projectKey !== tree.projectKey) {
    return 'cross-project'
  }
  if (child.parentId !== tree.rootId && ancestors.length === 0) {
    return 'parent-unknown'
  }
  if (ancestors.some(({ relation }) => isDetached(relation))) {
    return 'delegate-denied'
  }
  if (isDetached(child.relation) && child.writes) {
    return 'write-denied'
  }
  const spendsAbove = ancestors.every(({ relation }) => relation.sharesBudget)
  if (child.relation.sharesBudget && (isDetached(child.relation) || !spendsAbove)) {
    return 'spend-denied'
  }
  return ancestors.length >= CHILD_TASKS_LIMITS.depth ? 'limit-exceeded' : null
}

/** New work needs a parent known to run that hasn't been told to stop. */
function acceptsWork(tree, ancestors) {
  return (
    tree.state === 'open' &&
    tree.decidedBy === null &&
    ancestors.every((ancestor) => {
      const { proof, state, outcome, cancelRequestedAt } = latest(ancestor)
      return !proof && outcome === null && RUNNING.includes(state) && cancelRequestedAt === null
    })
  )
}

function budgetProblem(tree, request, at, order) {
  return tree.allowance
    ? admissionProblem(tree.allowance, budgetRecords(tree), request, at, order)
    : { reason: 'allowance-unknown', allowanceId: request.allowanceId }
}

export function attach(tree, { generation, child: raw, attempt, opId, reservation = null, at }) {
  const child = readChild(raw)
  if (!child || !isAmount(attempt) || attempt === 0 || !isText(opId) || !isAmount(at)) {
    return refuse(tree, 'invalid-event')
  }
  if (generation !== tree.generation) {
    return refuse(tree, 'stale-generation')
  }
  const ancestors = lineageOf(tree, child.parentId)
  const misplaced = placementProblem(tree, child, ancestors)
  if (misplaced) {
    return refuse(tree, misplaced)
  }
  const request = reservation && readReservation(reservation)
  if (reservation && !request) {
    return refuse(tree, 'invalid-operation')
  }
  if (child.relation.sharesBudget !== (request !== null) || (request && request.opId !== opId)) {
    return refuse(tree, request ? 'spend-denied' : 'invalid-operation')
  }
  const existing = childOf(tree, child.id)
  if (existing) {
    const { attempts, ...described } = existing
    if (!sameJson(described, child)) {
      return refuse(tree, 'child-mismatch')
    }
    const prior = attempts.find((each) => each.attempt === attempt)
    if (prior) {
      return prior.opId === opId && sameJson(prior.budget?.request ?? null, request)
        ? accept(tree, { replayed: true, attemptState: prior.state })
        : refuse(tree, 'operation-mismatch')
    }
    if (attempts.some(({ proof }) => !proof)) {
      return refuse(tree, 'attempt-open')
    }
  }
  const siblings = Object.values(tree.children)
  if (siblings.some(({ attempts }) => attempts.some((each) => each.opId === opId))) {
    return refuse(tree, 'operation-mismatch')
  }
  if (attempt !== (existing ? latest(existing).attempt : 0) + 1) {
    return refuse(tree, 'attempt-order')
  }
  if (
    attempt > CHILD_TASKS_LIMITS.attempts ||
    (!existing && siblings.length >= CHILD_TASKS_LIMITS.children)
  ) {
    return refuse(tree, 'limit-exceeded')
  }
  if (!acceptsWork(tree, ancestors)) {
    return refuse(tree, 'parent-not-running')
  }
  if (
    child.writes &&
    heldWorkspaces(tree).some(({ workspaceId }) => workspaceId === child.workspaceId)
  ) {
    return refuse(tree, 'workspace-busy')
  }
  const order = tree.lastOrder + 1
  const problem = request && budgetProblem(tree, request, at, order)
  if (problem) {
    return refuse(tree, problem.reason, problem)
  }
  const added = {
    attempt,
    opId,
    generation,
    state: 'reserved',
    outcome: null,
    basis: null,
    proof: null,
    ran: false,
    sessionId: null,
    delegated: [],
    observedAt: null,
    endedAt: null,
    cancelRequestedAt: null,
    budget: request ? reserved(request, order) : null
  }
  const attempts = [...(existing?.attempts ?? []), added]
  return accept(
    {
      ...tree,
      lastOrder: order,
      children: { ...tree.children, [child.id]: { ...child, attempts } }
    },
    { attemptState: 'reserved' }
  )
}

export function dispatch(tree, { generation, at }, child, attempt) {
  if (generation !== tree.generation) {
    return refuse(tree, 'stale-generation')
  }
  if (attempt.state !== 'reserved') {
    return refuse(tree, 'not-reserved', { attemptState: attempt.state })
  }
  if (!acceptsWork(tree, lineageOf(tree, child.parentId))) {
    return refuse(tree, 'parent-not-running', { attemptState: attempt.state })
  }
  const { budget } = attempt
  const problem = budget && budgetProblem(tree, budget.request, at, budget.order)
  if (problem) {
    return refuse(tree, problem.reason, { ...problem, attemptState: attempt.state })
  }
  const order = tree.lastOrder + 1
  const sent = {
    ...attempt,
    state: 'dispatched',
    budget: budget && { ...budget, state: 'dispatched', order }
  }
  return accept(
    { ...withAttempt(tree, child, sent), lastOrder: order },
    { attemptState: sent.state }
  )
}
