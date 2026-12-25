import { randomUUID } from 'node:crypto'
import type {
  AskReviewedChange,
  AskSpec
} from '../../shared/fork-ask-question-tool/ask-question-schema'
import { AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE } from '../../shared/avatar/avatar-agent-contract'
import {
  AVATAR_FLOOR_HOLD_TIMEOUT_MS,
  AVATAR_FLOOR_REQUEST_ID_PREFIX,
  AVATAR_FLOOR_VERIFIED_REQUEST_ID_PREFIX
} from '../../shared/avatar/avatar-types'
import {
  isTerminalAskEnvelope,
  type AskEnvelope
} from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import { avatarFloorPaneKey } from '../../shared/avatar/avatar-floor-pane-key'
import type { AskRegistry } from '../fork-ask-question-tool/ask-registry'

const FLOOR_QUESTION_ID = 'allow'

export const AVATAR_FLOOR_REASON_VALUES = [
  'destructive',
  'irreversible',
  'runs-command',
  'scope-change',
  'out-of-scope',
  'busy-folder',
  'rule-removal',
  'uncapped-loop',
  'inbox-starts-work',
  'no-rule',
  'approved-action',
  'reads-credentials',
  'user-talking',
  'settings',
  'unsolicited',
  'outsider',
  'reviewed-change'
] as const
export type AvatarFloorReason = (typeof AVATAR_FLOOR_REASON_VALUES)[number]

const REASON_TEXT: Record<AvatarFloorReason, string> = {
  destructive: 'It is destructive.',
  irreversible: "It can't be undone.",
  'runs-command': 'It makes Quirky run a command.',
  'scope-change': 'It changes what the work is meant to do or how it is accepted.',
  'out-of-scope': 'It acts on something outside what this turn is about.',
  'busy-folder': 'An agent is already working in that folder.',
  'rule-removal': 'It removes a rule that limits the avatar.',
  'uncapped-loop': 'The loop has no iteration cap.',
  'inbox-starts-work': "It starts work you didn't ask for, from a prompt the avatar wrote.",
  'no-rule': 'No rule of yours covers this answer.',
  'approved-action': 'What it approves would itself need your approval.',
  'reads-credentials': 'It may read passwords or keys, which always needs your approval.',
  'user-talking': 'You are talking to that agent right now.',
  settings: 'It changes your settings.',
  unsolicited:
    "It acts on something outside what this turn is about, after reading an agent's output.",
  outsider: 'This chat is under the outsider floor.',
  'reviewed-change': 'It saves a change that always needs your review first.'
}

export type AvatarFloorCommand = { command: string; repo: string | null }

export type AvatarFloorHoldInput = {
  sessionId: string
  reasons: AvatarFloorReason[]
  /** What the avatar wants to do, in one line. */
  summary: string
  /** Every command the call would run, shown verbatim. */
  commands: AvatarFloorCommand[]
  /** Every prompt the call would hand an agent, shown verbatim. */
  prompts: string[]
  /** The verbatim words of the item that led to the call, when one did. */
  originalText: string | null
  outsiderSender?: string
  actionDetails?: string[]
  worktreeId: string | null
  /** Why an allow rule you confirmed did not cover this call. */
  ruleLimit?: string
  /**
   * Marks a hold your client must be able to show exactly: the host-built lines of what would run,
   * from fresh state and never from the avatar's words.
   */
  verified?: { display: string[] }
  /** The plugin record a verified hold would change, whose whole change is in `verified.display`. */
  review?: AskReviewedChange
  /** The bot whose call this is; its hold also becomes a Needs you row, since no one may be watching its chat. */
  botName?: string
  /** Names the hold for good, so asking again after a restart re-opens the same card. */
  requestKey?: string
  /** Stores a deadline on the card, so it times out even if Quirky restarts with no one waiting on it. */
  timeoutMs?: number
  /** Told the ask id as soon as the card is up, before anyone can answer it. */
  onRegistered?: (askId: string) => void
  /** Told the ask id once you approve the card. */
  onApproved?: (askId: string) => void
}

export type AvatarFloorOutcome = 'approved' | 'declined' | 'cancelled' | 'timed-out'

/** An outcome with the time the card was settled, which can be long before anyone reads it. */
export type AvatarFloorAnswer = { outcome: AvatarFloorOutcome; at: number }

export type AvatarFloorRegistry = Pick<AskRegistry, 'register' | 'waitChunk' | 'cancel'>

const BOT_HOLD_MARKER = 'bot-'
const SINGLE_CALL_REQUEST_ID = new RegExp(
  `^(?:${AVATAR_FLOOR_VERIFIED_REQUEST_ID_PREFIX}|${AVATAR_FLOOR_REQUEST_ID_PREFIX})(?:${BOT_HOLD_MARKER})?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$`
)

/** Lets the card's own deadline end it first; ending it from the wait would record a cancel. */
const CARD_DEADLINE_GRACE_MS = 1_000

/** True for an ask the floor registered, so ask listeners can skip it. */
export function isAvatarFloorRequestId(requestId: string): boolean {
  return requestId.startsWith(AVATAR_FLOOR_REQUEST_ID_PREFIX)
}

/** True for a floor hold on a bot's call; both floor prefixes still lead, so only you may answer it. */
export function isBotFloorRequestId(requestId: string): boolean {
  return (
    requestId.startsWith(`${AVATAR_FLOOR_REQUEST_ID_PREFIX}${BOT_HOLD_MARKER}`) ||
    requestId.startsWith(`${AVATAR_FLOOR_VERIFIED_REQUEST_ID_PREFIX}${BOT_HOLD_MARKER}`)
  )
}

/** True for a hold only its waiting call can act on; one named by a `requestKey` is reopened after a restart. */
export function isSingleCallFloorRequestId(requestId: string): boolean {
  return SINGLE_CALL_REQUEST_ID.test(requestId)
}

function describeHold(input: AvatarFloorHoldInput): string {
  const lines = [`${input.botName ?? 'The avatar'} wants to: ${input.summary}`, '']
  lines.push(...input.reasons.map((reason) => REASON_TEXT[reason]))
  if (input.ruleLimit !== undefined) {
    lines.push(input.ruleLimit)
  }
  if (input.outsiderSender !== undefined) {
    lines.push(`Started by ${input.outsiderSender} · outsider floor`)
  }
  if (input.verified !== undefined) {
    lines.push('', ...input.verified.display)
  }
  if (input.actionDetails !== undefined) {
    lines.push('', 'Exact action:', ...input.actionDetails)
  }
  if (input.commands.length > 0) {
    lines.push('', 'Commands it would run:')
    for (const { command, repo } of input.commands) {
      lines.push(repo === null ? `- ${command}` : `- in ${repo}: ${command}`)
    }
  }
  for (const prompt of input.prompts) {
    lines.push('', 'Prompt it would give the agent, verbatim:', prompt)
  }
  if (input.originalText !== null) {
    if (input.outsiderSender === undefined) {
      lines.push('', 'What led to this, verbatim:', input.originalText)
    } else {
      let width = 3
      for (const [run] of input.originalText.matchAll(/`{3,}/g)) {
        width = Math.max(width, run.length + 1)
      }
      const fence = '`'.repeat(width)
      lines.push('', 'What led to this, verbatim:', fence, input.originalText, fence)
    }
  }
  if (input.verified !== undefined) {
    lines.push(AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE)
  }
  return lines.join('\n')
}

/**
 * Holds an avatar call for you: a confirm card on the avatar's pane, answered in the app. Resolves
 * `approved` only on an explicit yes. No is `declined`, backing out is `cancelled`, and no answer
 * within `timeoutMs` (600 s by default) is `timed-out`. It never goes through `ApprovalGate`,
 * whose categories are keyed to settings.
 */
export async function holdForYou(
  registry: AvatarFloorRegistry,
  input: AvatarFloorHoldInput,
  signal: AbortSignal = new AbortController().signal
): Promise<AvatarFloorOutcome> {
  const spec: AskSpec = {
    questions: [
      {
        id: FLOOR_QUESTION_ID,
        type: 'confirm',
        header: `${input.botName ?? 'The avatar'} needs you`,
        question: describeHold(input),
        required: true,
        default: false
      }
    ],
    ...(input.review === undefined ? {} : { review: input.review })
  }
  const { askId } = await registry.register(
    spec,
    { paneKey: avatarFloorPaneKey(input.sessionId), worktreeId: input.worktreeId },
    {
      requestId: `${
        input.verified === undefined
          ? AVATAR_FLOOR_REQUEST_ID_PREFIX
          : AVATAR_FLOOR_VERIFIED_REQUEST_ID_PREFIX
      }${input.botName === undefined ? '' : BOT_HOLD_MARKER}${input.requestKey ?? randomUUID()}`,
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs })
    }
  )
  input.onRegistered?.(askId)
  const waitMs =
    input.timeoutMs === undefined
      ? AVATAR_FLOOR_HOLD_TIMEOUT_MS
      : input.timeoutMs + CARD_DEADLINE_GRACE_MS
  const outcome = await settleHold(registry, askId, waitMs, signal)
  if (outcome === 'approved') {
    input.onApproved?.(askId)
  }
  return outcome
}

/** The answer already stored for the verified hold named by `requestKey`, or null while it is open. */
export function storedFloorAnswer(
  registry: Pick<AskRegistry, 'settledRequest'>,
  requestKey: string
): AvatarFloorAnswer | null {
  const settled =
    registry.settledRequest(`${AVATAR_FLOOR_VERIFIED_REQUEST_ID_PREFIX}${requestKey}`) ??
    registry.settledRequest(
      `${AVATAR_FLOOR_VERIFIED_REQUEST_ID_PREFIX}${BOT_HOLD_MARKER}${requestKey}`
    )
  return settled === null
    ? null
    : { outcome: floorOutcome(settled.envelope), at: settled.settledAt }
}

/** Closes the open card of a hold named by `requestKey` that no one waits on any more. */
export function closeFloorCard(
  registry: Pick<AskRegistry, 'listOpen' | 'settleOvertaken'>,
  requestKey: string
): void {
  const card = registry
    .listOpen()
    .find(
      ({ requestId }) => isAvatarFloorRequestId(requestId) && requestId.endsWith(`-${requestKey}`)
    )
  if (card !== undefined) {
    registry.settleOvertaken(card.askId, 'This request expired before you answered it.')
  }
}

async function settleHold(
  registry: AvatarFloorRegistry,
  askId: string,
  waitMs: number,
  signal: AbortSignal
): Promise<AvatarFloorOutcome> {
  const envelope = await registry.waitChunk(askId, waitMs, signal)
  if (!isTerminalAskEnvelope(envelope)) {
    registry.cancel(askId, 'agent')
    return signal.aborted ? 'declined' : 'timed-out'
  }
  const outcome = floorOutcome(envelope)
  return outcome === 'approved' && signal.aborted ? 'declined' : outcome
}

function floorOutcome(envelope: AskEnvelope): AvatarFloorOutcome {
  switch (envelope.status) {
    case 'answered': {
      const answer = envelope.answers[FLOOR_QUESTION_ID]
      return answer && 'value' in answer && answer.value === true ? 'approved' : 'declined'
    }
    case 'partial':
      return 'declined'
    case 'declined':
      return 'cancelled'
    case 'timed_out':
    case 'unavailable':
    case 'registered':
    case 'pending':
      return 'timed-out'
  }
}
