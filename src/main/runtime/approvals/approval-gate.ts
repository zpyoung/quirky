import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { AttributedCaller } from '../../../shared/public-rpc/caller-hint'
import type { ApprovalCategory } from '../../../shared/public-rpc/public-method-spec'
import type { AskSpec } from '../../../shared/fork-ask-question-tool/ask-question-schema'
import type { AskEnvelope } from '../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskRegistry } from '../../fork-ask-question-tool/ask-registry'
import { PublicRpcError } from '../rpc/public-rpc-error'

export const APPROVAL_TIMEOUT_MS = 600_000
const UNATTENDED_WAIT_CHUNK_MS = 24 * 60 * 60 * 1000
const APPROVAL_QUESTION_ID = 'approve'
const APPROVAL_REQUEST_ID_PREFIX = 'approval-'

/** Whether an ask was registered by this gate, so only the app's own UI may answer it. */
export function isApprovalRequestId(requestId: string): boolean {
  return requestId.startsWith(APPROVAL_REQUEST_ID_PREFIX)
}

export type ApprovalMode = 'agent' | 'ask'
export type ApprovalRegistry = Pick<AskRegistry, 'register' | 'waitChunk' | 'cancel'>

export type ApprovalRequestOptions = {
  worktreeId?: string | null
  /**
   * The pane whose card should show the question. Null joins the global ask stack that
   * GlobalAskPrompt renders (mobile shows these when they carry a worktreeId). A key no
   * surface docks, such as a chat pane, has no card of its own and relies on GlobalAskPrompt
   * also surfacing chat-session pane asks.
   */
  paneKey?: string | null
  /** Aborts the wait, and cancels the question, when the requesting client goes away. */
  signal?: AbortSignal
  /** Why this call asks regardless of policy; shown on the card under the caller's request. */
  reason?: string
  /**
   * Names the request across calls: a repeat with the same key rejoins its question instead of
   * asking again, and the question outlives this call, staying open until the user answers it.
   */
  rejoinKey?: string
  /** Told the answer to a rejoinable question nobody was waiting on when the user gave it. */
  onLateAnswer?: (approved: boolean) => void
}

type ApprovalGateDeps = {
  /** The raw `agentApprovalPolicy` setting; validated here so a malformed value reads as all `agent`. */
  readPolicy: () => unknown
  registry: () => ApprovalRegistry
}

const ApprovalPolicySchema = z.record(z.string(), z.enum(['agent', 'ask']))

/** The `agentApprovalPolicy` setting out of a store whose typed contract narrows `getSettings()`. */
export function readAgentApprovalPolicySetting(
  store: { getSettings(): object } | null | undefined
): unknown {
  const settings = store?.getSettings()
  return settings && 'agentApprovalPolicy' in settings ? settings.agentApprovalPolicy : undefined
}

function describeRequest(
  caller: AttributedCaller,
  summary: string,
  effects: string[],
  reason: string | undefined
): string {
  const lines = [`${caller.label} wants to: ${summary}`]
  if (reason) {
    lines.push(reason)
  }
  if (effects.length > 0) {
    lines.push('', ...effects.map((effect) => `- ${effect}`))
  }
  return lines.join('\n')
}

/**
 * Holds an agent's gated call until the user answers a confirm question in the app. The policy
 * setting decides which categories need that; everything else passes straight through.
 */
export class ApprovalGate {
  private readonly openByKey = new Map<string, string>()
  private readonly watchedAskIds = new Set<string>()

  constructor(private readonly deps: ApprovalGateDeps) {}

  policyFor(category: ApprovalCategory): ApprovalMode {
    const parsed = ApprovalPolicySchema.safeParse(this.deps.readPolicy())
    return parsed.success ? (parsed.data[category] ?? 'agent') : 'agent'
  }

  /**
   * Resolves once the user approves. Throws `needs_confirmation` with reason `declined` when they
   * refuse or dismiss, and `timed_out` when no answer arrives within APPROVAL_TIMEOUT_MS. With a
   * `rejoinKey` the question is never withdrawn on timeout: it stays open for the user, and the
   * next call with that key waits on it again or collects the answer given meanwhile.
   */
  async require(
    category: ApprovalCategory,
    caller: AttributedCaller,
    summary: string,
    effects: string[],
    options: ApprovalRequestOptions = {}
  ): Promise<'approved'> {
    const registry = this.deps.registry()
    const { rejoinKey } = options
    const rejoined = rejoinKey === undefined ? undefined : this.openByKey.get(rejoinKey)
    const askId =
      rejoined ?? (await this.register(registry, category, caller, summary, effects, options))
    if (rejoinKey !== undefined) {
      this.openByKey.set(rejoinKey, askId)
    }
    const signal = options.signal ?? new AbortController().signal
    const envelope = await registry.waitChunk(askId, APPROVAL_TIMEOUT_MS, signal)
    if (envelope.status === 'registered' || envelope.status === 'pending') {
      if (rejoinKey === undefined) {
        registry.cancel(askId, 'agent')
        throw signal.aborted ? declined(summary) : timedOut(summary)
      }
      this.watchUnattended(registry, rejoinKey, askId, options.onLateAnswer)
      throw stillWaiting(summary)
    }
    if (rejoinKey !== undefined && this.openByKey.get(rejoinKey) === askId) {
      this.openByKey.delete(rejoinKey)
    }
    switch (envelope.status) {
      case 'answered': {
        // a client that left mid-prompt must not have its mutation released by a late yes
        if (approvedIn(envelope) && !signal.aborted) {
          return 'approved'
        }
        throw declined(summary)
      }
      case 'partial':
      case 'declined':
        throw declined(summary)
      case 'timed_out':
      case 'unavailable':
        throw timedOut(summary)
    }
  }

  private async register(
    registry: ApprovalRegistry,
    category: ApprovalCategory,
    caller: AttributedCaller,
    summary: string,
    effects: string[],
    options: ApprovalRequestOptions
  ): Promise<string> {
    const spec: AskSpec = {
      questions: [
        {
          id: APPROVAL_QUESTION_ID,
          type: 'confirm',
          header: 'Approval needed',
          question: describeRequest(caller, summary, effects, options.reason),
          required: true,
          default: false
        }
      ]
    }
    const { askId } = await registry.register(
      spec,
      { paneKey: options.paneKey ?? null, worktreeId: options.worktreeId ?? null },
      { requestId: `${APPROVAL_REQUEST_ID_PREFIX}${category}-${randomUUID()}` }
    )
    return askId
  }

  /**
   * Follows a rejoinable question its caller stopped waiting on. The answer stays with the key for
   * the next repeat to collect; the late-answer callback only tells the caller it can come back.
   */
  private watchUnattended(
    registry: ApprovalRegistry,
    rejoinKey: string,
    askId: string,
    onLateAnswer: ((approved: boolean) => void) | undefined
  ): void {
    if (this.watchedAskIds.has(askId)) {
      return
    }
    this.watchedAskIds.add(askId)
    const never = new AbortController().signal
    const follow = async (): Promise<void> => {
      let envelope = await registry.waitChunk(askId, UNATTENDED_WAIT_CHUNK_MS, never)
      while (envelope.status === 'registered' || envelope.status === 'pending') {
        if (this.openByKey.get(rejoinKey) !== askId) {
          return
        }
        envelope = await registry.waitChunk(askId, UNATTENDED_WAIT_CHUNK_MS, never)
      }
      // a repeat waiting on the same question collects the answer itself, within this tick
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (this.openByKey.get(rejoinKey) !== askId) {
        return
      }
      if (
        envelope.status === 'answered' ||
        envelope.status === 'partial' ||
        envelope.status === 'declined'
      ) {
        onLateAnswer?.(envelope.status === 'answered' && approvedIn(envelope))
      } else {
        this.openByKey.delete(rejoinKey)
      }
    }
    follow()
      .catch((error: unknown) =>
        console.warn('[approvals] lost track of an open approval', askId, error)
      )
      .finally(() => this.watchedAskIds.delete(askId))
  }
}

function approvedIn(envelope: Extract<AskEnvelope, { status: 'answered' }>): boolean {
  const answer = envelope.answers[APPROVAL_QUESTION_ID]
  return answer !== undefined && 'value' in answer && answer.value === true
}

function stillWaiting(summary: string): PublicRpcError {
  return new PublicRpcError(
    'needs_confirmation',
    'timed_out',
    [
      {
        command: 're-run the same command',
        why: 'the approval stays open in Needs You; a re-run rejoins it and proceeds at once if the user approved'
      }
    ],
    { approvalOpen: true },
    `Still waiting on the user's approval for: ${summary}. The question stays open; re-run the same command to rejoin it.`
  )
}

function declined(summary: string): PublicRpcError {
  return new PublicRpcError(
    'needs_confirmation',
    'declined',
    [{ command: 'stop and tell the user it was declined', why: 'retrying asks them again' }],
    undefined,
    `The user declined: ${summary}`
  )
}

function timedOut(summary: string): PublicRpcError {
  return new PublicRpcError(
    'needs_confirmation',
    'timed_out',
    [
      {
        command: 'retry once the user is at Quirky',
        why: 'the approval prompt was not answered in time'
      }
    ],
    undefined,
    `No answer within ${APPROVAL_TIMEOUT_MS / 1000}s for: ${summary}`
  )
}
