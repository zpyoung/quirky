import { withoutOldClientLine } from '../../../shared/avatar/avatar-agent-contract'
import { holdKeyOf } from '../../../shared/avatar/avatar-hold-keys'
import { INBOX_ITEM_TITLE_MAX, type InboxItemInput } from '../../../shared/avatar/avatar-types'
import { isTerminalAskStatus } from '../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskRegistryEvent } from '../../../shared/fork-ask-question-tool/ask-question-schema'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { isAvatarFloorRequestId } from '../../avatar/avatar-floor-hold'
import { isApprovalRequestId } from '../../runtime/approvals/approval-gate'
import { describeItemOrigin } from './item-origin'
import {
  readHostLedger,
  stamped,
  type NeedsYouLedgerReader,
  type NeedsYouResolutionDraft
} from './ledger-port'

export type ApprovalSourceDeps = {
  ledger: NeedsYouLedgerReader
  /** The request id an ask was registered under; an approval's starts with the gate's prefix. */
  requestIdOf: (askId: string) => string | null
  now: () => number
}

const APPROVAL_WANTS_TO = /^(.+?) wants to: /

function approvalAnswer(result: AskRegistryEvent['result']): boolean | null {
  const answer = result?.answers.approve ?? result?.answers.allow
  return answer && 'value' in answer && typeof answer.value === 'boolean' ? answer.value : null
}

/**
 * How an ask that ended reads in Recent: answered or declined by you, timed out, or gone with
 * its source. The one place both `ask` and `approval` items take their resolution from.
 */
export function askEndResolution(
  event: Pick<AskRegistryEvent, 'status' | 'result'>,
  kind: 'ask' | 'approval'
): NeedsYouResolutionDraft {
  if (event.status === 'timed_out') {
    return { by: 'source', reason: 'timed-out' }
  }
  if (event.status === 'unavailable') {
    return { by: 'source', reason: 'source-gone' }
  }
  if (event.status === 'declined') {
    return {
      by: 'you',
      reason: 'answered',
      answerLabel: kind === 'approval' ? 'Rejected' : 'Declined'
    }
  }
  const approved = approvalAnswer(event.result)
  const label =
    kind === 'approval'
      ? approved === null
        ? undefined
        : approved
          ? 'Approved'
          : 'Rejected'
      : event.result?.summary.split('\n')[0]?.slice(0, 200)
  return { by: 'you', reason: 'answered', ...(label ? { answerLabel: label } : {}) }
}

/**
 * Items for approval asks: the confirm questions the approval gate raises for a gated call, and the
 * holds on avatar and bot calls, which only you may answer. Recorded when the ask registers and ended when it reaches any final status.
 */
export class ApprovalSource {
  constructor(
    private readonly deps: ApprovalSourceDeps = {
      ledger: readHostLedger,
      requestIdOf: () => null,
      now: Date.now
    }
  ) {}

  observe(event: AskRegistryEvent): void {
    const holdKey = holdKeyOf({
      kind: 'approval',
      hostId: LOCAL_EXECUTION_HOST_ID,
      askId: event.askId
    })
    if (isTerminalAskStatus(event.status)) {
      this.deps
        .ledger()
        ?.resolve(holdKey, stamped(askEndResolution(event, 'approval'), this.deps.now))
      return
    }
    if (event.status !== 'registered' || event.spec === undefined) {
      return
    }
    const requestId = this.deps.requestIdOf(event.askId)
    if (
      requestId === null ||
      !(isApprovalRequestId(requestId) || isAvatarFloorRequestId(requestId))
    ) {
      return
    }
    const asked = event.spec.questions.map((question) => question.question).join('\n')
    // this row is drawn by an updated client, so the old-client notice would only send you elsewhere
    const text = isAvatarFloorRequestId(requestId) ? withoutOldClientLine(asked) : asked
    const [firstLine = text, ...rest] = text.split('\n')
    const { review } = event.spec
    const requester = APPROVAL_WANTS_TO.exec(firstLine)?.[1]
    const input: InboxItemInput = {
      kind: 'approval',
      source: {
        kind: 'ask',
        id: event.askId,
        ...(event.worktreeId ? { worktreeId: event.worktreeId } : {})
      },
      originalText: text,
      floor: null,
      blocked: true,
      informational: false,
      holdKey,
      directNotice: null,
      origin: describeItemOrigin({
        worktreeId: event.worktreeId,
        paneKey: event.paneKey,
        agentLabel: requester ?? null
      }),
      title: firstLine.slice(0, INBOX_ITEM_TITLE_MAX),
      ...(rest.some((line) => line.trim() !== '') ? { context: rest.join('\n').trim() } : {}),
      ...(review !== undefined && isAvatarFloorRequestId(requestId) ? { review } : {})
    }
    this.deps.ledger()?.record(input)
  }
}

/** Follows the ask registry's lifecycle for approvals; returns the unsubscribe. */
export function trackApprovalAsks(
  registry: { onAskChanged(listener: (event: AskRegistryEvent) => void): () => void },
  requestIdOf: (askId: string) => string | null
): () => void {
  const source = new ApprovalSource({ ledger: readHostLedger, requestIdOf, now: Date.now })
  return registry.onAskChanged((event) => source.observe(event))
}
