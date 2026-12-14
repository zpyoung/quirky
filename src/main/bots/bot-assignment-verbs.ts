import type { BotAssignmentView } from '../../shared/bots/bot-assignment-types'
import type { BotSessionRole } from '../../shared/bots/bot-types'
import { BOT_VERB_ARGS } from '../../shared/bots/bot-verbs'
import { AvatarGateError } from '../avatar/avatar-gate-contract'
import { MercuryAssignmentConflict } from '../mercury-tools/mercury-assignment-port'
import type { BotAssignments } from './bot-assignment-outcomes'
import { BotAssignmentRefusal, childAssignmentId, knownActions } from './bot-assignment-rules'

const ASSIGNMENT_VERBS: ReadonlySet<string> = new Set([
  'bot_assignment_list',
  'bot_assignment_delegate',
  'bot_assignment_result',
  'bot_assignment_evidence',
  'bot_assignment_complete',
  'bot_assignment_cancel',
  'bot_assignment_retry'
])

export function isBotAssignmentVerb(verb: string): boolean {
  return ASSIGNMENT_VERBS.has(verb)
}

function refuse(message: string): AvatarGateError {
  return new AvatarGateError('avatar_verb_refused', message)
}

/** What a bot reads of an assignment: no other bot's private chat, only the shared record. */
function brief(view: BotAssignmentView): Record<string, unknown> {
  return {
    assignmentId: view.assignmentId,
    parentAssignmentId: view.parentAssignmentId,
    botId: view.botId,
    itemId: view.itemId,
    title: view.title,
    kind: view.kind,
    executor: view.executor,
    state: view.state,
    revision: view.revision,
    attempt: view.attempt,
    headSha: view.headSha,
    blockers: view.blockers,
    acceptance: view.acceptance,
    permittedActions: view.permittedActions,
    deadlineAt: view.deadlineAt === null ? null : new Date(view.deadlineAt).toISOString(),
    budgetRef: view.budgetRef,
    reviewOf: view.reviewOf,
    result: view.result,
    evidence: view.evidence.map(({ id, kind, verdict, commitSha, fromAssignmentId, state }) => ({
      id,
      kind,
      verdict,
      commitSha,
      fromAssignmentId,
      state
    }))
  }
}

async function run(
  verb: string,
  args: unknown,
  role: BotSessionRole,
  assignments: BotAssignments
): Promise<unknown> {
  const caller = { kind: 'bot', botId: role.botId } as const
  switch (verb) {
    case 'bot_assignment_list': {
      const { assignmentId } = BOT_VERB_ARGS.bot_assignment_list.parse(args)
      if (assignmentId === undefined) {
        return { assignments: assignments.viewsForBot(role.botId).map(brief) }
      }
      const row = assignments.require(assignmentId)
      const root = assignments.require(row.rootAssignmentId)
      const tree = assignments.subtree(root)
      if (!tree.some(({ botId }) => botId === role.botId)) {
        throw refuse(`Assignment ${assignmentId} is not in a tree you work on.`)
      }
      return { assignments: tree.map((entry) => brief(assignments.view(entry))) }
    }
    case 'bot_assignment_delegate': {
      const input = BOT_VERB_ARGS.bot_assignment_delegate.parse(args)
      const deadlineAt = input.deadline === undefined ? undefined : Date.parse(input.deadline)
      const row = assignments.delegate(caller, input.parentAssignmentId, {
        assignmentId: childAssignmentId(input.parentAssignmentId, input.key),
        botId: input.executor.kind === 'bot' ? input.executor.botId : role.botId,
        title: input.title,
        kind: input.kind,
        executor: input.executor,
        acceptance: input.acceptance ?? [],
        ...(input.permittedActions === undefined
          ? {}
          : { permittedActions: knownActions(input.permittedActions) }),
        ...(deadlineAt === undefined ? {} : { deadlineAt }),
        ...(input.reviewOf === undefined ? {} : { reviewOf: input.reviewOf })
      })
      await assignments.sendWakes()
      return { assignment: brief(assignments.view(row)) }
    }
    case 'bot_assignment_result': {
      const input = BOT_VERB_ARGS.bot_assignment_result.parse(args)
      const outcome = await assignments.submitResult(caller, input)
      return { status: outcome.status, assignment: brief(outcome.view) }
    }
    case 'bot_assignment_evidence': {
      const input = BOT_VERB_ARGS.bot_assignment_evidence.parse(args)
      const outcome = await assignments.recordEvidence(caller, input)
      return { status: outcome.status, assignment: brief(outcome.view) }
    }
    case 'bot_assignment_complete': {
      const { assignmentId, revision } = BOT_VERB_ARGS.bot_assignment_complete.parse(args)
      const outcome = await assignments.complete(caller, assignmentId, revision)
      return { status: outcome.status, assignment: brief(outcome.view) }
    }
    case 'bot_assignment_cancel': {
      const { assignmentId, reason } = BOT_VERB_ARGS.bot_assignment_cancel.parse(args)
      const canceled = await assignments.cancelAssignment(caller, assignmentId, reason)
      return { canceled: canceled.map(({ assignmentId: id }) => id) }
    }
    case 'bot_assignment_retry': {
      const { assignmentId } = BOT_VERB_ARGS.bot_assignment_retry.parse(args)
      const row = await assignments.retry(caller, assignmentId)
      return { assignment: brief(assignments.view(row)) }
    }
    default:
      throw refuse(`${verb} is not a bot verb.`)
  }
}

/**
 * Runs an assignment verb for a bot session. Outsider chats never touch assignments, and every
 * refusal reaches the bot with its code, so it can tell a stale attempt from a broader grant.
 */
export async function runBotAssignmentVerb(
  verb: string,
  args: unknown,
  role: BotSessionRole,
  assignments: BotAssignments | undefined
): Promise<unknown> {
  if (assignments === undefined) {
    throw refuse('Assignments are not available on this host.')
  }
  if (role.origin === 'outsider') {
    throw refuse('An outsider chat cannot read or change assignments.')
  }
  try {
    return await run(verb, args, role, assignments)
  } catch (error) {
    if (error instanceof BotAssignmentRefusal) {
      throw refuse(`${error.code}: ${error.message}`)
    }
    if (error instanceof MercuryAssignmentConflict) {
      throw refuse(`conflict: ${error.message}`)
    }
    throw error
  }
}
