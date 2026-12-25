import { BUDGET_VERSION, emptyBudget, foldBudget } from './budget-reservations.js'
import { isAmount, isText } from './budget-reservations-requests.js'
import { attach, CHILD_TASKS_LIMITS, dispatch } from './child-tasks-attach.js'
import { accept, refuse, sameJson } from './child-tasks-changes.js'
import { bind, end, lostSight, observe, stopRequested, usage } from './child-tasks-evidence.js'
import {
  budgetStateOf,
  describeBudget,
  holdFor,
  readChildAllowance
} from './child-tasks-spending.js'
import {
  bottomUp,
  childOf,
  childrenOf,
  completionOf,
  heldWorkspaces,
  isDetached,
  isSettled,
  latest,
  lineageOf,
  unstopped
} from './child-tasks-tree.js'

export { heldWorkspaces, providerChildRelation } from './child-tasks-tree.js'
export { CHILD_TASKS_LIMITS }

export const CHILD_TASKS_VERSION = 1

const POLICIES = ['all-settled', 'fail-fast', 'first-settled']

function open(tree, event) {
  const { rootId, projectKey, hostId, generation, policy, sessionId = null, allowance } = event
  if (
    ![rootId, projectKey, hostId].every(isText) ||
    !isAmount(generation) ||
    !POLICIES.includes(policy) ||
    !(sessionId === null || isText(sessionId))
  ) {
    return refuse(tree, 'invalid-event')
  }
  const limits = allowance ? readChildAllowance(allowance) : null
  if (allowance && !limits) {
    return refuse(tree, 'invalid-allowance')
  }
  const allowanceId = limits?.id ?? null
  const opening = { rootId, projectKey, hostId, policy, sessionId, allowanceId }
  const opened =
    limits && foldBudget(tree?.budget ?? emptyBudget(), { type: 'open', allowance: limits })
  if (tree) {
    // The first deadline and limits stand. A new generation comes in through `resume`.
    const isSame = Object.entries(opening).every(([key, value]) => tree[key] === value)
    return isSame && (!opened || opened.outcome.replayed)
      ? accept(tree, { replayed: true })
      : refuse(tree, 'parent-mismatch')
  }
  return accept({
    version: CHILD_TASKS_VERSION,
    ...opening,
    budget: opened?.state ?? emptyBudget(),
    generation,
    state: 'open',
    decidedBy: null,
    children: {}
  })
}

/** A new parent process has seen nothing yet, so all running work is unverifiable until looked at. */
function resume(tree, { generation, at }) {
  if (!isAmount(generation) || !isAmount(at)) {
    return refuse(tree, 'invalid-event')
  }
  if (generation === tree.generation) {
    return accept(tree, { replayed: true })
  }
  if (generation < tree.generation) {
    return refuse(tree, 'stale-generation')
  }
  const children = Object.entries(tree.children).map(([id, child]) => [
    id,
    { ...child, attempts: child.attempts.map((attempt) => lostSight(attempt, at)) }
  ])
  return accept({ ...tree, generation, children: Object.fromEntries(children) })
}

/** `by` null is the root. Anyone else may only stop work beneath itself, never a peer or parent. */
function mayCancel(tree, by, target) {
  const lineage = target === null ? [] : lineageOf(tree, target)
  if (target !== null && lineage.length === 0) {
    return false
  }
  if (by === null) {
    return lineage.every(({ relation }) => relation.cancelWithParent)
  }
  const canceller = childOf(tree, by)
  if (!canceller || isDetached(canceller.relation) || latest(canceller).proof) {
    return false
  }
  const depth = lineage.indexOf(canceller)
  return depth > 0 && lineage.slice(0, depth).every(({ relation }) => relation.cancelWithParent)
}

function cancel(tree, { generation, by = null, childId = null, at }) {
  if (!isAmount(at)) {
    return refuse(tree, 'invalid-event')
  }
  if (generation !== tree.generation) {
    return refuse(tree, 'stale-generation')
  }
  if (!mayCancel(tree, by, childId)) {
    return refuse(tree, 'cancel-denied')
  }
  const follow = ({ relation }) => relation.cancelWithParent
  const target = childId === null ? null : childOf(tree, childId)
  const reached = [
    ...bottomUp(tree, target?.id ?? tree.rootId, follow),
    ...(target ? [target] : [])
  ]
  const children = reached.map((child) => [
    child.id,
    { ...child, attempts: child.attempts.map((attempt) => stopRequested(attempt, at)) }
  ])
  const stopped = children.flatMap(([, { attempts }]) => attempts)
  const next = {
    ...tree,
    budget: stopped.reduce(holdFor, tree.budget),
    state: target ? tree.state : 'cancelling',
    children: { ...tree.children, ...Object.fromEntries(children) }
  }
  return accept(next, sameJson(next, tree) ? { replayed: true } : {})
}

function close(tree, { generation }) {
  if (generation !== tree.generation) {
    return refuse(tree, 'stale-generation')
  }
  const { status, result, blockers } = completionOf(tree)
  const owned = unstopped(tree, ({ relation }) => !isDetached(relation))
  return status === 'complete' && owned.length === 0
    ? accept({ ...tree, state: 'closed', result })
    : refuse(tree, 'children-open', { blockers: blockers.length > 0 ? blockers : owned })
}

const TREE_EVENTS = { open, resume, attach, cancel, close }
const ATTEMPT_EVENTS = { dispatch, bind, observe, end, usage }

function decide(tree) {
  if (tree.policy === 'all-settled' || tree.decidedBy !== null || tree.state !== 'open') {
    return tree
  }
  const settled = childrenOf(tree, tree.rootId)
    .filter(({ relation }) => relation.blocksCompletion)
    .filter(
      (child) =>
        isSettled(tree, child) &&
        (tree.policy === 'first-settled' || latest(child).outcome !== 'succeeded')
    )
  const first = settled.reduce(
    (best, child) => (!best || latest(child).endedAt < latest(best).endedAt ? child : best),
    null
  )
  return first ? { ...tree, decidedBy: first.id } : tree
}

function applyToAttempt(tree, event) {
  const child = isText(event.childId) ? childOf(tree, event.childId) : undefined
  const attempt = child?.attempts.find((each) => each.attempt === event.attempt)
  if (!child || !attempt) {
    return refuse(tree, 'child-unknown')
  }
  return isAmount(event.at)
    ? ATTEMPT_EVENTS[event.type](tree, event, child, attempt)
    : refuse(tree, 'invalid-event')
}

/** The budget has its own version, and its rules can't read another one. */
function isReadable({ version, budget }) {
  return version === CHILD_TASKS_VERSION && budget?.version === BUDGET_VERSION
}

export function foldChildTasks(tree, event) {
  if (tree && !isReadable(tree)) {
    return refuse(tree, 'unsupported-version')
  }
  if (!tree && event.type !== 'open') {
    return refuse(tree, 'parent-unknown')
  }
  const isAttemptEvent = Object.hasOwn(ATTEMPT_EVENTS, event.type)
  if (!isAttemptEvent && !Object.hasOwn(TREE_EVENTS, event.type)) {
    return refuse(tree, 'invalid-event')
  }
  if (tree?.state === 'closed' && ['attach', 'dispatch', 'cancel', 'close'].includes(event.type)) {
    return event.type === 'close'
      ? accept(tree, { replayed: true })
      : refuse(tree, 'parent-not-running')
  }
  const { tree: next, outcome } = isAttemptEvent
    ? applyToAttempt(tree, event)
    : TREE_EVENTS[event.type](tree, event)
  return { tree: outcome.ok ? decide(next) : next, outcome }
}

/** What to stop now, children before their parents. */
export function requestedStops(tree) {
  return unstopped(tree, () => true).filter(({ childId, attempt }) =>
    childOf(tree, childId).attempts.some(
      (each) => each.attempt === attempt && each.cancelRequestedAt !== null
    )
  )
}

function roleOf(relation) {
  return relation.blocksCompletion ? 'required' : isDetached(relation) ? 'observer' : 'background'
}

export function describeChildTasks(tree) {
  if (!isReadable(tree)) {
    return null
  }
  return {
    version: CHILD_TASKS_VERSION,
    rootId: tree.rootId,
    projectKey: tree.projectKey,
    hostId: tree.hostId,
    generation: tree.generation,
    policy: tree.policy,
    state: tree.state,
    completion:
      tree.state === 'closed'
        ? { status: 'complete', result: tree.result, decidedBy: tree.decidedBy, blockers: [] }
        : completionOf(tree),
    children: Object.values(tree.children).map((child) => {
      const { generation: _generation, ran: _ran, basis: _basis, ...current } = latest(child)
      const { attempts, ...described } = child
      return {
        ...described,
        role: roleOf(child.relation),
        ...current,
        attempts: attempts.length,
        budgetState: budgetStateOf(tree.budget, current.opId)
      }
    }),
    heldWorkspaces: heldWorkspaces(tree),
    pendingStops: requestedStops(tree),
    budget: describeBudget(tree)
  }
}
