import { z } from 'zod'
import { AskCancelParams } from '../rpc-contract/ask-params'
import { QuestionSourceSchema } from './avatar-agent-contract'
import { AvatarAnswerArgs, NonEmpty, localWatcherTarget } from './avatar-verb-arg-schemas'
import { inHostVerb, rpcVerb, targetOf } from './avatar-verb-definition'

const ApprovalRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('chat'), sessionId: NonEmpty, requestId: NonEmpty }),
  z.strictObject({ kind: z.literal('heimdall'), watcherId: NonEmpty })
])

type ApprovalParams =
  | {
      kind: 'chat'
      sessionId: string
      requestId: string
      decision: 'approve' | 'deny'
    }
  | {
      kind: 'heimdall'
      target: ReturnType<typeof localWatcherTarget>
      command: { kind: 'approve' }
      decision: 'approve' | 'deny'
    }

function approvalRoute(args: {
  request: z.infer<typeof ApprovalRequestSchema>
  decision: 'approve' | 'deny'
}): { method: 'agentSession.respondToApproval' | 'heimdall:command'; params: ApprovalParams } {
  if (args.request.kind === 'chat') {
    return {
      method: 'agentSession.respondToApproval',
      params: {
        kind: 'chat',
        sessionId: args.request.sessionId,
        requestId: args.request.requestId,
        decision: args.decision
      }
    }
  }
  return {
    method: 'heimdall:command',
    params: {
      kind: 'heimdall',
      target: localWatcherTarget(args.request.watcherId),
      command: { kind: 'approve' },
      decision: args.decision
    }
  }
}

/** Binds an approval to the request identity and the decision, so a different request re-asks. */
function approvalDigest(params: ApprovalParams): string {
  return params.kind === 'chat'
    ? JSON.stringify(['chat', params.sessionId, params.requestId, params.decision])
    : JSON.stringify(['heimdall', params.target.watcherId, params.decision])
}

/** Verbs that answer for you: a question, an approval, or a withdrawn ask. */
export const AVATAR_ANSWER_VERBS = [
  inHostVerb({
    name: 'question.answer',
    summary:
      'Answer an agent ask, a Heimdall question or escalation, or an orchestration gate, citing the rule that covers it; for a CLI ask card with several questions, supply answer.answers keyed by question id plus answer.skipped for skipped ids, using question ids and option values from ask.snapshot on the item’s host',
    effect: 'mutate',
    tier: 'core',
    keywords: ['reply', 'answer a question', 'respond to ask', 'gate', 'escalation', 'settle'],
    args: z
      .object({
        source: QuestionSourceSchema,
        answer: AvatarAnswerArgs,
        ruleId: NonEmpty.optional()
      })
      .strict()
  }),
  rpcVerb({
    name: 'approval.respond',
    summary: "Approve or deny an agent's tool request or a Heimdall plan",
    effect: 'mutate',
    tier: 'core',
    keywords: ['allow', 'permit', 'deny', 'reject', 'permission', 'tool request', 'approve'],
    args: z
      .object({ request: ApprovalRequestSchema, decision: z.enum(['approve', 'deny']) })
      .strict(),
    methods: ['agentSession.respondToApproval', 'heimdall:command'],
    routes: approvalRoute,
    requestDigest: approvalDigest,
    target: (args, hostId) =>
      args.request.kind === 'heimdall' ? targetOf('watcher', args.request.watcherId, hostId) : null,
    // Heimdall has no deny command, so a denial would otherwise be sent as an approval
    constrain: (params) =>
      params.kind === 'heimdall' && params.decision === 'deny'
        ? 'a Heimdall plan can only be approved; leave it unapproved to deny it'
        : null
  }),
  rpcVerb({
    name: 'ask.cancel',
    method: 'ask.cancel',
    summary: "Withdraw a question that's no longer relevant",
    effect: 'mutate',
    stopsWork: true,
    keywords: ['withdraw', 'dismiss ask', 'cancel question', 'decline', 'stale question'],
    args: AskCancelParams.strict(),
    toParams: (args) => ({ askId: args.askId })
  })
] as const
