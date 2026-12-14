// Assigning work to a bot, as the Avatar proposes it: a planned item with a title and acceptance
// criteria under one stable assignment id. Nothing starts a planned item by itself.

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { MercuryAssignmentConflict } from './mercury-assignment-port'
import {
  ABSENT,
  emptyPlan,
  live,
  parse,
  type MercuryBotEditingPort
} from './mercury-bot-editing-port'
import {
  MercuryToolRefusal,
  plannedId,
  type MercuryProposalOperation,
  type MercuryProposalPlan
} from './mercury-tool-contract'

const BotRef = z.string().min(1).describe('A bot id, or @key for one an earlier plan item creates.')

const assignArgs = z
  .object({
    botId: BotRef,
    title: z.string().trim().min(1).max(200),
    workstreamId: z.string().min(1).optional(),
    acceptance: z.array(z.string().trim().min(1).max(300)).max(10).optional()
  })
  .strict()
const assignPayload = z.union([
  z
    .object({
      assignmentId: z.string(),
      botId: z.string(),
      title: z.string(),
      workstreamId: z.string().nullable(),
      acceptance: z.array(z.string())
    })
    .strict(),
  z.object({ cancel: z.literal(true) }).strict()
])

export function botAssign(port: MercuryBotEditingPort): MercuryProposalOperation {
  const planAssign = (payload: z.infer<typeof assignPayload>, assignmentId: string) => {
    if ('cancel' in payload) {
      const record = port.assignments.get(assignmentId)
      if (record === null || record.state !== 'open') {
        return emptyPlan('assignment', assignmentId)
      }
      return assignmentPlan(
        assignmentId,
        record.itemId,
        payload,
        `cancel the assignment ${record.title}`,
        [`Cancel the planned item "${record.title}".`]
      )
    }
    return assignmentPlan(assignmentId, ABSENT, payload, `assign ${payload.title}`, [
      `Open a planned item "${payload.title}" for ${payload.botId}; nothing starts it by itself.`,
      ...(payload.workstreamId === null ? [] : [`Workstream: ${payload.workstreamId}`]),
      ...payload.acceptance.map((line) => `Accept when: ${line}`)
    ])
  }
  return {
    name: 'bot_assign',
    description:
      'Propose assigning work to a bot: a planned item with a title and acceptance criteria. Nothing starts it by itself.',
    roles: ['avatar'],
    args: assignArgs,
    plan: (_caller, args, context) => {
      const { id: botId, planned } = plannedId(String(args.botId), 'bot', context)
      if (planned === null && live(port, botId) === null) {
        throw new MercuryToolRefusal('not_found', `No bot ${botId} exists.`)
      }
      const assignmentId = `asg_${randomUUID()}`
      return planAssign(
        {
          assignmentId,
          botId,
          title: String(args.title),
          workstreamId: typeof args.workstreamId === 'string' ? args.workstreamId : null,
          acceptance: z.array(z.string()).parse(args.acceptance ?? [])
        },
        assignmentId
      )
    },
    replan: (_caller, target, payload) => planAssign(parse(assignPayload, payload), target.id),
    apply: async (actor, target, baseRevision, payload) => {
      const parsed = assignPayload.safeParse(payload)
      if (!parsed.success || actor.role !== 'avatar') {
        return { state: 'refused', reason: 'The proposed assignment no longer validates.' }
      }
      if ('cancel' in parsed.data) {
        const canceled = await port.assignments.cancel(target.id)
        return canceled
          ? { state: 'applied', revision: `canceled:${target.id}`, rollback: {} }
          : { state: 'stale', revision: `closed:${target.id}`, freshDiff: [] }
      }
      if (live(port, parsed.data.botId) === null) {
        return { state: 'refused', reason: 'That bot no longer exists.' }
      }
      if (baseRevision !== ABSENT || port.assignments.get(target.id) !== null) {
        return { state: 'stale', revision: `open:${target.id}`, freshDiff: [] }
      }
      try {
        const record = port.assignments.open({ ...parsed.data, parentAssignmentId: null })
        return { state: 'applied', revision: record.itemId, rollback: { cancel: true } }
      } catch (error) {
        if (error instanceof MercuryAssignmentConflict) {
          return { state: 'refused', reason: error.message }
        }
        throw error
      }
    },
    recover: async (target) => {
      const record = port.assignments.get(target.id)
      return record === null
        ? { state: 'not_applied' }
        : {
            state: 'applied',
            result: { state: 'applied', revision: record.itemId, rollback: { cancel: true } }
          }
    }
  }
}

function assignmentPlan(
  assignmentId: string,
  baseRevision: string,
  payload: Record<string, unknown>,
  summary: string,
  diff: string[]
): MercuryProposalPlan {
  return {
    target: { kind: 'assignment', id: assignmentId },
    baseRevision,
    payload,
    summary,
    affected: [`assignment ${assignmentId}`],
    permissionChanges: [],
    diff
  }
}
