import type { AvatarRuleContext } from '../../shared/avatar/avatar-rules'
import type { AvatarTarget, TurnScope } from '../../shared/avatar/avatar-types'
import type { AskReviewedChange } from '../../shared/fork-ask-question-tool/ask-question-schema'
import type { AvatarVerb } from '../../shared/avatar/avatar-verb-definition'
import type { BotSessionRole } from '../../shared/bots/bot-types'
import type { AvatarAgentPort } from './avatar-agent-message'
import type { AvatarBotVerbPort, GateBotPort } from './avatar-gate-bots'
import type {
  AvatarGateError,
  AvatarGateErrorCode,
  AvatarHoldPort,
  AvatarInHostPort,
  AvatarSessionPort,
  AvatarTurnContext
} from './avatar-gate-contract'
import type {
  AvatarFloorCommand,
  AvatarFloorHoldInput,
  AvatarFloorOutcome,
  AvatarFloorReason
} from './avatar-floor-hold'
import type { AvatarQuestionAnswerer } from './avatar-question-answer'
import { AVATAR_LOCAL_HOST_ID, type AvatarRpcPort } from './avatar-rpc-port'
import type { AvatarStores } from './avatar-stores'
import { ownHoldRegistration, type AvatarGateHoldIds } from './avatar-gate-hold-ids'
import type { AvatarIssueRequests } from './avatar-issue-request'
import type { AvatarHeldCallReply } from './avatar-held-call-reply'
import type { ResolvedAvatarTarget } from './avatar-target-resolution'

export type AvatarGateDeps = {
  session: AvatarSessionPort
  stores: AvatarStores
  rpc: AvatarRpcPort
  hold: AvatarHoldPort
  inHost: AvatarInHostPort
  questions: AvatarQuestionAnswerer
  agent: AvatarAgentPort
  holdForYou(input: AvatarFloorHoldInput, signal?: AbortSignal): Promise<AvatarFloorOutcome>
  /** True when the method has a destructive spec or an approval category. */
  isDestructive(method: string, params: unknown): boolean
  /** This host first, then every connected paired host. */
  hostIds(): string[]
  now?: () => number
  /** Set on the bots' gate: its callers are bot sessions, checked against the bot catalog. */
  bots?: GateBotPort
  /** Set on the avatar's gate: runs its verbs that draft and message bots. */
  botVerbs?: AvatarBotVerbPort
  /**
   * How long a card may hold the avatar's turn. Past it the call finishes on the card's answer
   * and logs its outcome as `avatar.heldCall` for the avatar. Unset, every card holds the turn.
   */
  heldCallReplyMs?: number
  /** Set on the avatar's gate: where its own cards' ask ids are remembered. */
  ownHolds?: Pick<AvatarGateHoldIds, 'remember' | 'markApproved' | 'markReleased'>
}

/** One verb call as the gate is handling it. A dry run logs and holds nothing. */
export type CallFrame = {
  sessionId: string
  turn: AvatarTurnContext | null
  verb: AvatarVerb
  hostId: string
  target: AvatarTarget | null
  dryRun: boolean
  signal?: AbortSignal
  /** The batch owns file-loss review and binds its evidence to the host's final removal. */
  reviewedWorktreeBatch?: true
  /** The bot whose session makes the call; absent for the avatar. */
  bot?: BotSessionRole
  /** The avatar call's link to its card; shared by every copy of the frame. */
  heldReply?: AvatarHeldCallReply
  /** The ask id of the avatar gate's own card you approved for this call. */
  approvedHoldAskId?: string
  /** The agents read in the turn before this call; reads made later can't have prompted it. */
  agentReads?: readonly string[]
}

export type AvatarHoldCard = {
  summary: string
  commands: AvatarFloorCommand[]
  prompts?: string[]
  actionDetails?: string[]
  worktreeId: string | null
  verified?: { display: string[] }
  /** The plugin record a verified card would change. */
  review?: AskReviewedChange
  /** Why an allow rule you confirmed did not cover this call. */
  ruleLimit?: string
}

/** The optional parts of a hold card, as the floor hold takes them, and where its ask id is kept. */
export function holdCardDetails(
  card: AvatarHoldCard,
  frame: CallFrame,
  ownHolds: AvatarGateDeps['ownHolds']
): Pick<
  AvatarFloorHoldInput,
  'actionDetails' | 'verified' | 'review' | 'ruleLimit' | 'onRegistered' | 'onApproved'
> {
  return {
    ...(card.actionDetails === undefined ? {} : { actionDetails: card.actionDetails }),
    ...(card.verified === undefined ? {} : { verified: card.verified }),
    ...(card.review === undefined ? {} : { review: card.review }),
    ...(card.ruleLimit === undefined ? {} : { ruleLimit: card.ruleLimit }),
    ...ownHoldRegistration(ownHolds, frame, card)
  }
}

/** What the planning code of each verb kind needs from the gate. Internal to `avatar-gate*`. */
export type AvatarGateServices = {
  readonly deps: AvatarGateDeps
  readonly issueRequests: AvatarIssueRequests
  now(): number
  summarize(frame: CallFrame): string
  refuse(
    frame: CallFrame,
    code: AvatarGateErrorCode,
    message: string,
    detail?: Record<string, unknown>
  ): AvatarGateError
  turnScope(turn: AvatarTurnContext | null): Promise<TurnScope | null>
  agentReadTargets(turn: AvatarTurnContext | null): readonly string[]
  /** The agents read before this call was made, as the call's card and recheck both see them. */
  agentReadsFor(frame: CallFrame): readonly string[]
  resolveTarget(frame: CallFrame, target: AvatarTarget): Promise<ResolvedAvatarTarget>
  /**
   * Throws a refusal; otherwise the id of the allow rule that applies, or null.
   * `requestedByUser` requires a target-checked, pinned merge, not merely a user turn.
   */
  applyActionRules(
    frame: CallFrame,
    context: AvatarRuleContext,
    requestedByUser?: boolean
  ): string | null
  floor(frame: CallFrame, reasons: AvatarFloorReason[], card: AvatarHoldCard): Promise<void>
}

/** The host id a tool call names: this host when absent, else the paired runtime's id. */
export function hostIdFrom(host: string | undefined): string {
  if (host === undefined || host === AVATAR_LOCAL_HOST_ID) {
    return AVATAR_LOCAL_HOST_ID
  }
  return host.startsWith('runtime:') ? host : `runtime:${encodeURIComponent(host)}`
}

/**
 * False once the call's turn was stopped, its session replaced, or another turn began. A call
 * released to finish on its card's answer no longer belongs to a turn, only to its session.
 */
export function isCallFrameCurrent(svc: AvatarGateServices, frame: CallFrame): boolean {
  return (
    frame.signal?.aborted !== true &&
    svc.deps.session.currentSessionId() === frame.sessionId &&
    (frame.heldReply?.isReleased === true ||
      svc.deps.session.currentTurn()?.turnId === frame.turn?.turnId)
  )
}
