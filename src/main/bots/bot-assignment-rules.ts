import { createHash } from 'node:crypto'
import {
  BOT_ASSIGNMENT_ACTIONS,
  BOT_ASSIGNMENT_MAX_CHILDREN,
  BOT_ASSIGNMENT_MAX_DEPTH,
  BOT_ASSIGNMENT_NATIVE_ACTIONS,
  BOT_ASSIGNMENT_OWNER_ONLY_ACTIONS,
  type BotAssignmentAction,
  type BotAssignmentExecutor,
  type BotAssignmentRefusalCode
} from '../../shared/bots/bot-assignment-types'

/** A refusal the caller can name: a bot sees the message, tests and RPC callers read the code. */
export class BotAssignmentRefusal extends Error {
  constructor(
    readonly code: BotAssignmentRefusalCode,
    message: string
  ) {
    super(message)
  }
}

export function refuseAssignment(code: BotAssignmentRefusalCode, message: string): never {
  throw new BotAssignmentRefusal(code, message)
}

/** What the rules need to know about an ancestor of a new assignment. */
export type BotAssignmentLineage = {
  assignmentId: string
  botId: string
  executor: BotAssignmentExecutor
  permittedActions: BotAssignmentAction[]
  deadlineAt: number | null
  budgetRef: string | null
  depth: number
  state: 'open' | 'done' | 'canceled'
}

export type BotAssignmentRequest = {
  assignmentId: string
  botId: string
  executor: BotAssignmentExecutor
  permittedActions: readonly string[] | undefined
  deadlineAt: number | null | undefined
  budgetRef: string | null | undefined
}

/** The terms a new assignment gets once it passed every check. */
export type BotAssignmentTerms = {
  permittedActions: BotAssignmentAction[]
  deadlineAt: number | null
  budgetRef: string | null
  depth: number
}

const BUDGET_CAP = /^usd-micros:(\d{1,12})$/

/** A spending cap in micro-dollars from a `usd-micros:<n>` reference, or null for any other ref. */
export function budgetCap(ref: string | null): number | null {
  const match = ref === null ? null : BUDGET_CAP.exec(ref)
  return match?.[1] === undefined ? null : Number(match[1])
}

/** A child budget no wider than its parent's: the same reference, or a smaller cap within it. */
function withinBudget(child: string | null, parent: string | null): boolean {
  if (child === parent) {
    return true
  }
  const childCap = budgetCap(child)
  const parentCap = budgetCap(parent)
  return childCap !== null && parentCap !== null && childCap <= parentCap
}

const OWNER_ONLY: ReadonlySet<string> = new Set(BOT_ASSIGNMENT_OWNER_ONLY_ACTIONS)
const GRANTABLE: ReadonlySet<string> = new Set(BOT_ASSIGNMENT_ACTIONS)

/** A child's ID from its parent and the parent's own name for it, so a replay finds the same one. */
export function childAssignmentId(parentAssignmentId: string, key: string): string {
  const digest = createHash('sha256')
    .update(`${parentAssignmentId}\u0000${key}`, 'utf8')
    .digest('hex')
  return `basg_${digest.slice(0, 32)}`
}

/** Reads requested actions by name; an owner-only or unknown one is refused, never dropped. */
export function knownActions(requested: readonly string[]): BotAssignmentAction[] {
  const actions: BotAssignmentAction[] = []
  for (const action of requested) {
    if (OWNER_ONLY.has(action)) {
      refuseAssignment(
        'owner-policy',
        `${action} stays behind your owner's own policy; no assignment can grant it.`
      )
    }
    const known = BOT_ASSIGNMENT_ACTIONS.find((value) => value === action)
    if (known === undefined || !GRANTABLE.has(action)) {
      refuseAssignment('broader-grant', `${action} is not an action an assignment can grant.`)
    }
    if (!actions.includes(known)) {
      actions.push(known)
    }
  }
  return actions
}

/**
 * Checks a new assignment against its lineage, nearest ancestor first, and returns the terms it
 * gets. A child inherits what it leaves out and is refused anything broader than its parent: an
 * action, a later deadline or another budget. Canceled lineages, cycles through a carrier, excess
 * depth and fan-out are refused before anything is written.
 */
export function assignmentTerms(
  request: BotAssignmentRequest,
  lineage: readonly BotAssignmentLineage[],
  openSiblings: number
): BotAssignmentTerms {
  const parent = lineage[0]
  const requested =
    request.permittedActions === undefined ? undefined : knownActions(request.permittedActions)
  if (request.executor.kind === 'native') {
    const outside = requested?.find((action) => !BOT_ASSIGNMENT_NATIVE_ACTIONS.includes(action))
    if (outside !== undefined) {
      refuseAssignment('broader-grant', `Native research may only read; ${outside} is refused.`)
    }
  }
  if (parent === undefined) {
    if (request.executor.kind !== 'bot') {
      refuseAssignment('depth', 'A top-level assignment goes to a bot, which then delegates.')
    }
    return {
      permittedActions: requested ?? [...BOT_ASSIGNMENT_ACTIONS],
      deadlineAt: request.deadlineAt ?? null,
      budgetRef: request.budgetRef ?? null,
      depth: 0
    }
  }
  const closed = lineage.find((ancestor) => ancestor.state !== 'open')
  if (closed !== undefined) {
    refuseAssignment(
      closed.state === 'canceled' ? 'canceled' : 'closed',
      `Assignment ${closed.assignmentId} is ${closed.state}; it takes no new children.`
    )
  }
  if (lineage.some((ancestor) => ancestor.assignmentId === request.assignmentId)) {
    refuseAssignment('cycle', 'An assignment cannot be its own ancestor.')
  }
  const executor = request.executor
  if (
    executor.kind === 'bot' &&
    lineage.some(
      (ancestor) => ancestor.executor.kind === 'bot' && ancestor.botId === executor.botId
    )
  ) {
    refuseAssignment(
      'cycle',
      'That bot already carries an assignment above this one; delegating back to it is circular.'
    )
  }
  if (parent.executor.kind === 'native') {
    refuseAssignment('depth', 'Native research cannot delegate further.')
  }
  const depth = parent.depth + 1
  if (depth > BOT_ASSIGNMENT_MAX_DEPTH) {
    refuseAssignment('depth', `Assignments nest at most ${BOT_ASSIGNMENT_MAX_DEPTH} deep.`)
  }
  if (openSiblings >= BOT_ASSIGNMENT_MAX_CHILDREN) {
    refuseAssignment(
      'fanout',
      `An assignment has at most ${BOT_ASSIGNMENT_MAX_CHILDREN} children; finish or cancel one first.`
    )
  }
  if (!parent.permittedActions.includes('delegate')) {
    refuseAssignment('broader-grant', `Assignment ${parent.assignmentId} may not delegate.`)
  }
  if (request.executor.kind === 'worker' && !parent.permittedActions.includes('launch-worker')) {
    refuseAssignment(
      'broader-grant',
      `Assignment ${parent.assignmentId} may not launch development workers.`
    )
  }
  const inherited =
    request.executor.kind === 'native'
      ? parent.permittedActions.filter((action) => BOT_ASSIGNMENT_NATIVE_ACTIONS.includes(action))
      : parent.permittedActions
  const actions = requested ?? inherited
  const broader = actions.find((action) => !parent.permittedActions.includes(action))
  if (broader !== undefined) {
    refuseAssignment(
      'broader-grant',
      `${broader} is broader than assignment ${parent.assignmentId} was granted.`
    )
  }
  const deadlineAt = request.deadlineAt ?? parent.deadlineAt
  if (parent.deadlineAt !== null && (deadlineAt === null || deadlineAt > parent.deadlineAt)) {
    refuseAssignment('broader-grant', 'A child cannot run past its parent’s deadline.')
  }
  const budgetRef = request.budgetRef ?? parent.budgetRef
  if (!withinBudget(budgetRef, parent.budgetRef)) {
    refuseAssignment(
      'broader-grant',
      'A child spends from its parent’s budget, at most the cap its parent has.'
    )
  }
  return { permittedActions: actions, deadlineAt, budgetRef, depth }
}

export type BotAssignmentCarrier = {
  assignmentId: string
  botId: string
  executor: BotAssignmentExecutor
  sessions: readonly string[]
}

/** Who actually does an assignment's work: the bot for its own or native work, else its workers. */
function carriers(assignment: BotAssignmentCarrier): string[] {
  if (assignment.executor.kind !== 'worker') {
    return [`bot:${assignment.botId}`]
  }
  return assignment.sessions.length === 0
    ? [`worker:${assignment.assignmentId}`]
    : assignment.sessions.map((session) => `session:${session}`)
}

/** A reviewer must be independent of the work it judges: never the bot or session that did it. */
export function assertIndependentReviewer(
  implementer: BotAssignmentCarrier,
  reviewer: BotAssignmentCarrier
): void {
  const done = carriers(implementer)
  if (
    reviewer.assignmentId === implementer.assignmentId ||
    carriers(reviewer).some((carrier) => done.includes(carrier))
  ) {
    refuseAssignment('self-review', 'A review must come from someone other than the implementer.')
  }
}
