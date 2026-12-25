import { holdFor } from './child-tasks-spending.js'

export function accept(tree, extra) {
  return { tree, outcome: { ok: true, ...extra } }
}

export function refuse(tree, reason, extra) {
  return { tree, outcome: { ok: false, reason, ...extra } }
}

export function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

export function withAttempt(tree, child, attempt, budget = tree.budget) {
  const attempts = child.attempts.map((prior) =>
    prior.attempt === attempt.attempt ? attempt : prior
  )
  return {
    ...tree,
    budget: holdFor(budget, attempt),
    children: { ...tree.children, [child.id]: { ...child, attempts } }
  }
}
