/** Reads an own key, so an ID such as `constructor` never finds an inherited value. */
export function childOf(tree, id) {
  return Object.hasOwn(tree.children, id) ? tree.children[id] : undefined
}

export function childrenOf(tree, parentId) {
  return Object.values(tree.children).filter((child) => child.parentId === parentId)
}

/** The child and everything above it, nearest first. The root is not a child. */
export function lineageOf(tree, id) {
  const levels = []
  for (let child = childOf(tree, id); child; child = childOf(tree, child.parentId)) {
    levels.push(child)
  }
  return levels
}

export function latest(child) {
  return child.attempts.at(-1)
}

/** Nobody waits for it and nobody may stop it, so it may only watch. */
export function isDetached({ blocksCompletion, cancelWithParent }) {
  return !blocksCompletion && !cancelWithParent
}

export function budgetRecords(tree) {
  return Object.values(tree.children).flatMap(({ attempts }) =>
    attempts.flatMap(({ budget }) => (budget ? [budget] : []))
  )
}

/** How a provider's own child relates to the session that started it, by the host's kinds. */
export function providerChildRelation(kind) {
  return { blocksCompletion: kind !== 'monitor', cancelWithParent: true, sharesBudget: true }
}

/** Children first, so nothing is asked to stop while work it started is still unasked. */
export function bottomUp(tree, parentId, follow) {
  return childrenOf(tree, parentId)
    .filter(follow)
    .flatMap((child) => [...bottomUp(tree, child.id, follow), child])
}

function attemptBlocker({ state, outcome }) {
  if (state === 'done') {
    return outcome === 'unknown' ? 'outcome-unknown' : null
  }
  return { reserved: 'not-started', dispatched: 'running', working: 'running' }[state] ?? state
}

/** Why a child is not finished yet, including the work it started itself. */
function settleBlockers(tree, child) {
  const blockers = []
  const add = (attempt, reason) =>
    blockers.push({ childId: child.id, attempt: attempt.attempt, reason })
  const current = latest(child)
  const own = attemptBlocker(current)
  if (own) {
    add(current, own)
  }
  for (const attempt of child.attempts) {
    if (attempt !== current && !attempt.proof) {
      add(attempt, 'not-stopped')
    }
    if (attempt.delegated.some(({ kind }) => providerChildRelation(kind).blocksCompletion)) {
      add(attempt, 'delegated-work')
    }
  }
  return [...blockers, ...requiredBlockers(tree, child.id)]
}

function requiredBlockers(tree, parentId) {
  return childrenOf(tree, parentId)
    .filter(({ relation }) => relation.blocksCompletion)
    .flatMap((child) => settleBlockers(tree, child))
}

export function isSettled(tree, child) {
  return settleBlockers(tree, child).length === 0
}

function stopBlockers(child) {
  return child.attempts
    .filter(({ proof }) => !proof)
    .map(({ attempt }) => ({ childId: child.id, attempt, reason: 'not-stopped' }))
}

/** Every attempt that may still write. A reservation counts, since its work may start next. */
export function unstopped(tree, follow) {
  return bottomUp(tree, tree.rootId, () => true)
    .filter(follow)
    .flatMap(stopBlockers)
}

const SEVERITY = ['succeeded', 'cancelled', 'failed']

function worstOutcome(children) {
  return children.reduce((worst, child) => {
    const { outcome } = latest(child)
    return SEVERITY.indexOf(outcome) > SEVERITY.indexOf(worst) ? outcome : worst
  }, 'succeeded')
}

/** What is owed below a stop: proof wherever a cancel reaches, a finish from required work it can't. */
function owedBlockers(tree, child) {
  const { blocksCompletion, cancelWithParent } = child.relation
  if (!cancelWithParent) {
    return blocksCompletion ? settleBlockers(tree, child) : []
  }
  return [
    ...childrenOf(tree, child.id).flatMap((each) => owedBlockers(tree, each)),
    ...stopBlockers(child)
  ]
}

export function completionOf(tree) {
  const required = childrenOf(tree, tree.rootId).filter(({ relation }) => relation.blocksCompletion)
  const winner = tree.decidedBy === null ? undefined : childOf(tree, tree.decidedBy)
  const decided = winner !== undefined && isSettled(tree, winner)
  const cancelling = tree.state === 'cancelling'
  // The parent still owns the work a first result left behind: it stops it or waits for it.
  const blockers = cancelling
    ? childrenOf(tree, tree.rootId).flatMap((child) => owedBlockers(tree, child))
    : required.flatMap((child) =>
        decided && child !== winner ? owedBlockers(tree, child) : settleBlockers(tree, child)
      )
  const known = decided || cancelling || blockers.length === 0
  const result = decided
    ? latest(winner).outcome
    : cancelling
      ? 'cancelled'
      : required.length === 0
        ? 'none'
        : worstOutcome(required)
  return {
    status: blockers.length === 0 ? 'complete' : known ? 'settling' : 'waiting',
    result: known ? result : null,
    decidedBy: decided ? tree.decidedBy : null,
    blockers
  }
}

/** The workspaces a child may still write to. Don't hand one to another writer. */
export function heldWorkspaces(tree) {
  return unstopped(tree, ({ writes }) => writes).map(({ childId, attempt }) => ({
    workspaceId: childOf(tree, childId).workspaceId,
    childId,
    attempt
  }))
}
