import { holdKeyOf, parseHoldKey } from '../../../shared/avatar/avatar-hold-keys'
import type { InboxItemInput } from '../../../shared/avatar/avatar-types'
import type { NeedsYouResolution } from '../../../shared/needs-you/needs-you-types'
import type { NotificationDispatchRequest } from '../../../shared/notification-settings-types'
import type { NeedsYouLedger } from '../../needs-you/needs-you-ledger'
import type { MobileNotificationDispatchEvent } from '../../runtime/runtime-mobile-notification-controller'
import type { AttentionPort, AttentionSubject } from './workflow-launch-ports'

/** What the attention port needs from the host; the host that binds the engine supplies each part. */
export type WorkflowAttentionHost = {
  hostId: string
  /** Null before the ledger exists, in which case alerts still go out. */
  ledger(): Pick<NeedsYouLedger, 'record' | 'resolve' | 'snapshot' | 'openItemForHoldKey'> | null
  /** The desktop's delivery service, or null on a headless host. */
  delivery(): {
    dispatch(request: NotificationDispatchRequest): unknown
  } | null
  dispatchMobile(event: MobileNotificationDispatchEvent): void
  /** Whether the step still carries a Needs attention flag. */
  stepNeedsAttention(runId: string, stepId: string): boolean
  now(): number
  warn(message: string, error?: unknown): void
}

type NotifyInput = Parameters<AttentionPort['notify']>[0]

const NEEDS_ATTENTION_KEY = /^(stuck|launch-uncertain):([^:]+):(.+)$/
const SOURCE_KIND = 'issue-workflow'

/** The Needs you hold key that names what an attention subject is about. */
export function holdKeyForSubject(hostId: string, subject: AttentionSubject): string {
  return subject.kind === 'offer'
    ? holdKeyOf({
        kind: 'issue-workflow',
        hostId,
        subject: { type: 'offer', offerId: subject.offerId }
      })
    : holdKeyOf({
        kind: 'issue-workflow',
        hostId,
        subject: {
          type: 'revision',
          workflowUid: subject.workflowUid,
          rev: subject.rev,
          contentHash: subject.contentHash
        }
      })
}

function attentionHoldKey(hostId: string, runId: string, stepId: string): string {
  return holdKeyOf({
    kind: 'issue-workflow',
    hostId,
    subject: { type: 'attention', runId, stepId }
  })
}

function resolutionFor(
  outcome: Parameters<AttentionPort['resolve']>[1],
  at: number
): NeedsYouResolution {
  switch (outcome) {
    case 'approved':
      return { by: 'you', reason: 'answered', answerLabel: 'Approved', at }
    case 'dismissed':
      return { by: 'you', reason: 'answered', answerLabel: 'Dismissed', at }
    case 'superseded':
      return { by: 'source', reason: 'withdrawn', at }
    case 'ended':
      return { by: 'source', reason: 'source-gone', at }
  }
}

function emptyOrigin(projectLabel: string): NonNullable<InboxItemInput['origin']> {
  return {
    projectLabel,
    workspaceLabel: null,
    workspaceKind: null,
    worktreeId: null,
    paneKey: null,
    workstreamId: null,
    workstreamLabel: null,
    loopLabel: null,
    agentLabel: null
  }
}

/**
 * The host side of the engine's attention port. An offer or a proposed revision becomes a
 * blocking Needs you approval whose hold key names that one offer or that one revision text, and
 * is announced explicitly because the ledger's answer does not promise an alert. A step that
 * needs attention also gets a non-blocking update that ends when the flag clears.
 */
export class WorkflowAttention implements AttentionPort {
  constructor(private readonly host: WorkflowAttentionHost) {}

  request(input: Parameters<AttentionPort['request']>[0]): void {
    const holdKey = holdKeyForSubject(this.host.hostId, input.subject)
    const isOffer = input.subject.kind === 'offer'
    const item: InboxItemInput = {
      kind: 'approval',
      source: { kind: SOURCE_KIND, id: holdKey },
      originalText: input.text,
      floor: null,
      blocked: true,
      informational: false,
      holdKey,
      directNotice: null,
      origin: emptyOrigin(input.projectLabel),
      title: input.title,
      answerOptions: [
        { id: 'approve', label: isOffer ? 'Approve' : 'Accept', recommended: true },
        { id: 'reject', label: isOffer ? 'Dismiss' : 'Reject' }
      ]
    }
    this.record(item)
    this.alert({
      title: input.title,
      body: input.text,
      holdKey,
      attentionKey: holdKey
    })
  }

  resolve(subject: AttentionSubject, outcome: Parameters<AttentionPort['resolve']>[1]): void {
    this.host
      .ledger()
      ?.resolve(
        holdKeyForSubject(this.host.hostId, subject),
        resolutionFor(outcome, this.host.now())
      )
  }

  notify(input: NotifyInput): void {
    const needsAttention = input.attentionKey ? NEEDS_ATTENTION_KEY.exec(input.attentionKey) : null
    if (needsAttention) {
      this.recordNeedsAttention(needsAttention[2], needsAttention[3], input)
    }
    const wantsMobile = input.to.includes('mobile')
    const wantsDesktop = input.to.includes('desktop')
    if (wantsMobile) {
      this.guarded('could not send a mobile alert', () =>
        this.host.dispatchMobile(
          this.mobileEvent(input.title, input.body, input.attentionKey, null)
        )
      )
    }
    const service = wantsDesktop ? this.host.delivery() : null
    if (service) {
      this.guarded('could not send a desktop alert', () =>
        this.dispatchDesktop(service, {
          source: 'needs-you',
          title: input.title,
          body: input.body,
          ...(input.attentionKey ? { attentionKey: input.attentionKey } : {}),
          ...(wantsMobile ? { mobileDeliveredByHost: true } : {})
        })
      )
    }
  }

  /**
   * Ends the Needs attention updates whose step no longer carries the flag. The engine does not
   * announce a cleared flag, so the host calls this after each engine pass.
   */
  reconcileNeedsAttention(): void {
    const ledger = this.host.ledger()
    for (const item of ledger?.snapshot() ?? []) {
      const key = item.kind === 'agent-finished' ? parseHoldKey(item.holdKey) : null
      if (key?.kind !== 'issue-workflow' || key.subject.type !== 'attention') {
        continue
      }
      const { runId, stepId } = key.subject
      if (!this.host.stepNeedsAttention(runId, stepId)) {
        ledger?.resolve(item.holdKey, { by: 'source', reason: 'source-gone', at: this.host.now() })
      }
    }
  }

  private record(item: InboxItemInput): void {
    try {
      this.host.ledger()?.record(item)
    } catch (error) {
      this.host.warn('could not record a Needs you item', error)
    }
  }

  private recordNeedsAttention(runId: string, stepId: string, input: NotifyInput): void {
    const holdKey = attentionHoldKey(this.host.hostId, runId, stepId)
    this.record({
      kind: 'agent-finished',
      source: { kind: SOURCE_KIND, id: holdKey },
      originalText: input.body,
      floor: null,
      blocked: false,
      informational: true,
      holdKey,
      directNotice: null,
      title: input.title
    })
  }

  /**
   * Announces an item the way a hookless wait is announced: through the desktop's delivery
   * service when there is one, else straight to paired phones.
   */
  private alert(request: {
    title: string
    body: string
    holdKey: string
    attentionKey: string
  }): void {
    const service = this.host.delivery()
    if (service) {
      this.guarded('could not alert you', () =>
        this.dispatchDesktop(service, { source: 'needs-you', ...request })
      )
      return
    }
    const itemId = this.host.ledger()?.openItemForHoldKey(request.holdKey)?.id ?? null
    this.guarded('could not alert your phone', () =>
      this.host.dispatchMobile(
        this.mobileEvent(request.title, request.body, request.attentionKey, itemId)
      )
    )
  }

  private dispatchDesktop(
    service: { dispatch(request: NotificationDispatchRequest): unknown },
    request: NotificationDispatchRequest
  ): void {
    void Promise.resolve(service.dispatch(request)).catch((error: unknown) =>
      this.host.warn('could not deliver an alert', error)
    )
  }

  private mobileEvent(
    title: string,
    body: string,
    attentionKey: string | undefined,
    itemId: string | null
  ): MobileNotificationDispatchEvent {
    return {
      type: 'notification',
      emittedAt: this.host.now(),
      source: 'plugin',
      title,
      body,
      ...(attentionKey ? { attentionKey } : {}),
      ...(itemId ? { needsYouItemId: itemId } : {})
    }
  }

  private guarded(message: string, work: () => void): void {
    try {
      work()
    } catch (error) {
      this.host.warn(message, error)
    }
  }
}
