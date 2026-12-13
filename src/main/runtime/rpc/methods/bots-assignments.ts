import {
  BotsAssignParams,
  BotsAssignmentActionParams,
  BotsAssignmentsParams,
  type BotsAssignResult,
  type BotsAssignmentsResult,
  type BotsOkResult
} from '../../../../shared/rpc-contract/bots-params'
import type { BotAssignments } from '../../../bots/bot-assignment-outcomes'
import { MercuryAssignmentConflict } from '../../../mercury-tools/mercury-assignment-port'
import {
  BotAssignmentRefusal,
  childAssignmentId,
  knownActions
} from '../../../bots/bot-assignment-rules'
import type { BotServices } from '../../../bots/bot-services'
import { defineMethod } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { assertBotOwner, assertBotReader, requireBot, requireBots } from './bot-rpc-access'

function requireAssignments(bound: BotServices): BotAssignments {
  if (bound.assignments === undefined) {
    throw new PublicRpcError(
      'unavailable',
      'assignments_unavailable',
      [],
      undefined,
      'This host does not keep bot assignments.'
    )
  }
  return bound.assignments
}

/** A refusal keeps its code, so the desktop and the phone can say why without parsing text. */
async function refusalsAsErrors<T>(body: () => Promise<T>): Promise<T> {
  try {
    return await body()
  } catch (error) {
    if (error instanceof BotAssignmentRefusal) {
      throw new PublicRpcError(
        error.code === 'not-found' ? 'not_found' : 'conflict',
        `assignment_${error.code.replaceAll('-', '_')}`,
        [],
        undefined,
        error.message
      )
    }
    if (error instanceof MercuryAssignmentConflict) {
      throw new PublicRpcError('conflict', 'assignment_conflict', [], undefined, error.message)
    }
    throw error
  }
}

/** Bot assignments for the desktop, the phone and the workstream, gated on `bots.v1`. */
export const BOT_ASSIGNMENT_METHODS = [
  defineMethod({
    name: 'bots.assignments',
    permission: 'workspace',
    params: BotsAssignmentsParams,
    handler: ({ botId, workstreamId }, context): BotsAssignmentsResult => {
      assertBotReader(context)
      const bound = requireBots(context)
      if ((botId === undefined) === (workstreamId === undefined)) {
        throw new PublicRpcError(
          'invalid_argument',
          'assignments_scope',
          [],
          undefined,
          'Name a bot or a workstream.'
        )
      }
      const assignments = requireAssignments(bound)
      if (botId !== undefined) {
        requireBot(bound, botId)
        return { assignments: assignments.viewsForBot(botId) }
      }
      return { assignments: assignments.viewsForWorkstream(workstreamId ?? '') }
    }
  }),
  defineMethod({
    name: 'bots.assign',
    permission: 'workspace',
    params: BotsAssignParams,
    handler: (params, context): Promise<BotsAssignResult> => {
      assertBotOwner(context)
      const bound = requireBots(context)
      requireBot(bound, params.botId)
      const assignments = requireAssignments(bound)
      return refusalsAsErrors(async () => {
        const parentAssignmentId = params.parentAssignmentId ?? null
        const record = assignments.open({
          assignmentId: childAssignmentId(parentAssignmentId ?? 'owner', params.requestId),
          botId: params.botId,
          title: params.title,
          kind: params.kind ?? 'task',
          workstreamId:
            params.workstreamId ??
            (parentAssignmentId === null
              ? null
              : (assignments.get(parentAssignmentId)?.workstreamId ?? null)),
          parentAssignmentId,
          acceptance: params.acceptance,
          owner: 'owner',
          ...(params.permittedActions === undefined
            ? {}
            : { permittedActions: knownActions(params.permittedActions) }),
          ...(params.deadlineAt === undefined ? {} : { deadlineAt: params.deadlineAt }),
          ...(params.budgetRef === undefined ? {} : { budgetRef: params.budgetRef })
        })
        return { assignment: assignments.view(assignments.require(record.assignmentId)) }
      })
    }
  }),
  defineMethod({
    name: 'bots.assignmentAction',
    permission: 'workspace',
    params: BotsAssignmentActionParams,
    handler: ({ assignmentId, action, reason }, context): Promise<BotsOkResult> => {
      assertBotOwner(context)
      const assignments = requireAssignments(requireBots(context))
      return refusalsAsErrors(async () => {
        if (action === 'cancel') {
          await assignments.cancelAssignment(
            { kind: 'owner' },
            assignmentId,
            reason ?? 'Canceled by you'
          )
        } else {
          await assignments.retry({ kind: 'owner' }, assignmentId)
        }
        return { ok: true }
      })
    }
  })
]
