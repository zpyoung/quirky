// What a Mercury bot may do on an assignment it carries: report its result, record evidence,
// delegate part of it and complete it, each as its own bot verb through the bots' gate, which keeps
// every check it makes for a Claude bot. A call counts only for a turn Quirky recorded: one you sent,
// or Quirky's wake for that very assignment's current attempt, spending from its budget. A delegated
// subagent's call never reaches these, and nothing here merges, releases, deploys or widens a grant.

import type { z } from 'zod'
import type {
  BotAssignmentAction,
  BotAssignmentEvidenceKind
} from '../../shared/bots/bot-assignment-types'
import { BOT_VERB_ARGS } from '../../shared/bots/bot-verbs'
import type { AvatarGate } from '../avatar/avatar-gate'
import type { MercuryDispatchOrigin } from '../mercury/mercury-dispatch-origins'
import type { MercuryAssignmentRecord } from './mercury-assignment-port'
import { MercuryToolRefusal, type MercuryToolCaller } from './mercury-tool-contract'

/** What the tools read of an assignment before its verb runs. */
export type MercuryCarriedAssignment = Required<
  Pick<
    MercuryAssignmentRecord,
    'assignmentId' | 'botId' | 'state' | 'kind' | 'permittedActions' | 'deadlineAt' | 'budgetRef'
  >
> & { attempt: number }

export type MercuryAssignmentToolSources = {
  gate: Pick<AvatarGate, 'invoke'>
  assignments: { get(assignmentId: string): MercuryCarriedAssignment | null }
  /** Who Quirky recorded sending the caller's turn; null for a turn nothing marked. */
  turnOrigin(caller: MercuryToolCaller): MercuryDispatchOrigin | null
  now?: () => number
}

export type MercuryAssignmentTool = {
  name: string
  description: string
  args: z.ZodType
  run(caller: MercuryToolCaller, args: unknown): Promise<unknown>
}

type Spec<T> = {
  name: string
  verb: string
  description: string
  args: z.ZodType<T>
  /** The assignment the call acts for: the one the turn must be bound to and the bot must carry. */
  anchor(args: T): string
  /** Each entry is a set of actions of which the anchor must have been granted one. */
  needs(args: T, record: MercuryCarriedAssignment): readonly (readonly BotAssignmentAction[])[]
  refusal?(args: T): string | null
}

const EVIDENCE_NEEDS: Readonly<Record<BotAssignmentEvidenceKind, readonly BotAssignmentAction[]>> =
  {
    reproduction: ['reproduce'],
    review: ['review'],
    checks: ['review', 'monitor'],
    monitor: ['monitor']
  }

const SPECS = [
  spec({
    name: 'quirky_assignment_result',
    verb: 'bot_assignment_result',
    description:
      "Report the outcome of an assignment you carry, once per attempt: a summary, the commit and PR it delivers, and evidence links. Name the attempt your wake gave you; a retired attempt's result is refused.",
    args: BOT_VERB_ARGS.bot_assignment_result,
    anchor: (args) => args.assignmentId,
    needs: (args, record) =>
      record.kind !== 'implement'
        ? []
        : [
            ...(args.commitSha === undefined ? [] : [['commit'] as const]),
            ...(args.prUrl === undefined ? [] : [['open-pr'] as const])
          ]
  }),
  spec({
    name: 'quirky_assignment_evidence',
    verb: 'bot_assignment_evidence',
    description:
      'Record review, checks, monitoring or reproduction evidence from the review, monitor or triage assignment you carry (fromAssignmentId) on the work it judges, at the exact head commit; evidence for an older commit is refused.',
    args: BOT_VERB_ARGS.bot_assignment_evidence,
    anchor: (args) => args.fromAssignmentId,
    needs: (args) => [EVIDENCE_NEEDS[args.kind]]
  }),
  spec({
    name: 'quirky_assignment_delegate',
    verb: 'bot_assignment_delegate',
    description:
      'Delegate part of an assignment you carry to another bot or to your own native research. The child inherits your deadline, budget and actions and can never get more.',
    args: BOT_VERB_ARGS.bot_assignment_delegate,
    anchor: (args) => args.parentAssignmentId,
    needs: () => [['delegate']],
    refusal: (args) =>
      args.executor.kind === 'worker'
        ? 'A Mercury bot cannot launch development workers here; delegate to a bot or to native research.'
        : null
  }),
  spec({
    name: 'quirky_assignment_complete',
    verb: 'bot_assignment_complete',
    description:
      'Complete an assignment you carry at the revision you read; refused while anything blocks it. It never merges, releases or deploys.',
    args: BOT_VERB_ARGS.bot_assignment_complete,
    anchor: (args) => args.assignmentId,
    needs: () => []
  })
]

/** The assignment tools a bot's catalog offers, in a fixed order. */
export function mercuryAssignmentTools(
  sources: MercuryAssignmentToolSources
): MercuryAssignmentTool[] {
  return SPECS.map((entry) => entry(sources))
}

function spec<T>(
  definition: Spec<T>
): (sources: MercuryAssignmentToolSources) => MercuryAssignmentTool {
  return (sources) => ({
    name: definition.name,
    description: definition.description,
    args: definition.args,
    run: async (caller, raw) => {
      const parsed = definition.args.safeParse(raw)
      if (!parsed.success) {
        throw new MercuryToolRefusal('invalid_args', parsed.error.issues[0]?.message ?? 'Bad args.')
      }
      const args = parsed.data
      const anchorId = definition.anchor(args)
      const origin = admittedTurn(sources, caller, anchorId)
      const record = carriedAssignment(sources, caller, anchorId, origin)
      const missing = definition
        .needs(args, record)
        .find((anyOf) => !anyOf.some((action) => record.permittedActions.includes(action)))
      if (missing !== undefined) {
        throw refuse(`Assignment ${anchorId} was not granted ${missing.join(' or ')}.`)
      }
      const refusal = definition.refusal?.(args) ?? null
      if (refusal !== null) {
        throw refuse(refusal)
      }
      const outcome = await sources.gate.invoke(caller.sessionId, { verb: definition.verb, args })
      return outcome.result
    }
  })
}

/** The turn's recorded origin, when it may act for `anchorId`: yours, or this bot's wake for it. */
function admittedTurn(
  sources: MercuryAssignmentToolSources,
  caller: MercuryToolCaller,
  anchorId: string
): MercuryDispatchOrigin {
  if (caller.origin === 'delegated') {
    throw new MercuryToolRefusal(
      'scope_refused',
      'A delegated subagent cannot act on assignments; the turn that delegated it reports.'
    )
  }
  const origin = sources.turnOrigin(caller)
  if (origin === null) {
    throw new MercuryToolRefusal(
      'origin_unconfirmed',
      "Quirky didn't record who sent this turn, so it cannot act on an assignment."
    )
  }
  if (origin.kind === 'owner') {
    if (caller.origin !== 'interactive') {
      throw new MercuryToolRefusal('origin_unconfirmed', 'Your owner did not start this turn.')
    }
    return origin
  }
  if (caller.slot.role !== 'bot' || origin.actor !== `bot:${caller.slot.botId}`) {
    throw refuse('This turn was sent for another profile.')
  }
  if (origin.assignmentId === null) {
    throw refuse('Quirky did not send this turn for an assignment.')
  }
  if (origin.assignmentId !== anchorId) {
    throw refuse(
      `This turn was sent for assignment ${origin.assignmentId}; it acts only on that one.`
    )
  }
  return origin
}

/** The open assignment this bot carries, within its deadline and the wake's attempt and budget. */
function carriedAssignment(
  sources: MercuryAssignmentToolSources,
  caller: MercuryToolCaller,
  anchorId: string,
  origin: MercuryDispatchOrigin
): MercuryCarriedAssignment {
  const record = sources.assignments.get(anchorId)
  if (record === null) {
    throw new MercuryToolRefusal('not_found', `No assignment ${anchorId}.`)
  }
  if (caller.role !== 'bot' || caller.slot.role !== 'bot' || record.botId !== caller.slot.botId) {
    throw refuse(`Only the bot carrying ${anchorId} acts on it.`)
  }
  if (record.state !== 'open') {
    throw refuse(`Assignment ${anchorId} is ${record.state}.`)
  }
  if (record.deadlineAt !== null && record.deadlineAt <= (sources.now ?? Date.now)()) {
    throw refuse(`Assignment ${anchorId} ran past its deadline.`)
  }
  if (origin.kind === 'owner') {
    return record
  }
  if ((origin.attempt ?? null) !== record.attempt) {
    throw refuse(
      `This wake was sent for attempt ${origin.attempt ?? 'unknown'}; attempt ${record.attempt} carries ${anchorId} now.`
    )
  }
  if (origin.budgetRef !== record.budgetRef) {
    throw refuse(
      origin.budgetRef === null
        ? `This turn carries no budget, but assignment ${anchorId} spends from ${record.budgetRef}.`
        : `This turn spends from ${origin.budgetRef}, not assignment ${anchorId}'s budget.`
    )
  }
  return record
}

function refuse(message: string): MercuryToolRefusal {
  return new MercuryToolRefusal('not_permitted', message)
}
