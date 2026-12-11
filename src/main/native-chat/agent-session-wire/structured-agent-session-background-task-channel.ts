import { isSingleUseApprovalOption } from '../../../shared/agent-session-approval-scope'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { CheckApprovalScope } from '../../fork-workstreams/pipeline-check-approval'
import type { AgentSessionCurrentRequestsRead } from '../../../shared/agent-session-current-requests-wire'
import { readCurrentRequestsPiece } from './agent-session-current-requests'
import type {
  AgentSessionBackgroundTaskState,
  AgentSessionHistoryRequest,
  AgentSessionHistoryResult
} from '../../../shared/agent-session-wire'
import type { AgentChildWorkView } from '../../../shared/agent-status-child-work-view'
import { structuredChildWorkLegacyTasks } from '../../../shared/structured-agent-session-child-work-legacy'
import { structuredRunningChildWork } from '../../../shared/agent-child-work-listing'
import { readStructuredAgentSessionHistoryResult } from './structured-agent-session-history-result'
import { hostStructuredAgentSessionCurrentWork } from './structured-agent-session-host-current-work'
import type { AgentSessionHistoryScope } from './agent-session-history-page'
import type {
  AgentSessionSubscribers,
  AgentSessionSubscribeInput
} from './structured-agent-session-subscribers'
import type { StructuredAgentSessionConversations } from './structured-agent-session-conversations'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from './structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from './structured-agent-session-provider-child'

/** The chat strip's roster: the host's running child records for one session, the same selection
 *  the session list carries, with the legacy task rows an older client reads derived from them. No
 *  running child, and none the host failed to record, is `null`, and the strip hides. Each
 *  subscriber's frames carry it; see `agent-session-subscriber-frame-fields`. */
export class StructuredAgentSessionBackgroundTaskChannel {
  constructor(
    private readonly deps: StructuredAgentSessionHostDeps,
    private readonly sessions: StructuredAgentSessionConversations,
    private readonly subscribers: AgentSessionSubscribers,
    /** The host's accessor: opens a conversation at rest, and never starts an agent. */
    private readonly conversation: (
      sessionId: string
    ) => Promise<StructuredAgentSessionHostSession>,
    private readonly readChildWork: (sessionId: string) => AgentChildWorkView[] | undefined,
    private readonly childWorkIncomplete: (sessionId: string) => boolean = () => false
  ) {}

  /** `scope` is for in-process readers; a wire request reads every agent's rows. */
  async history(
    request: AgentSessionHistoryRequest,
    scope?: AgentSessionHistoryScope
  ): Promise<AgentSessionHistoryResult> {
    const journal = (await this.conversation(request.sessionId)).journal
    const work = hostStructuredAgentSessionCurrentWork(
      { store: this.deps.store, sessions: this.sessions },
      request.sessionId
    )
    const result = readStructuredAgentSessionHistoryResult({
      journal,
      record: this.deps.store.getRecord(request.sessionId),
      request,
      scope,
      ...(work ? { work } : {})
    })
    const backgroundTasks = this.read(request.sessionId)
    const queue = this.subscribers.readQueuePublication(request.sessionId)
    const hostNow = this.deps.now?.() ?? Date.now()
    return {
      ...result,
      page: {
        ...result.page,
        hostNow,
        // A stale history answer never replaces newer live subscription state;
        // the client's reducer keeps live-over-history precedence.
        ...(queue !== undefined
          ? {
              queuedMessages: queue.queuedMessages,
              queuePause: queue.queuePause,
              nextQueuedMessageId: queue.nextQueuedMessageId
            }
          : {}),
        backgroundTasks
      }
    }
  }

  async currentRequests(
    request: AgentSessionCurrentRequestsRead,
    checkApproval?: {
      scopeOf: (record: AgentSessionRecord) => CheckApprovalScope
      owner: boolean
    }
  ) {
    await this.conversation(request.sessionId)
    const work = hostStructuredAgentSessionCurrentWork(
      { store: this.deps.store, sessions: this.sessions },
      request.sessionId
    )
    if (!work) {
      throw new Error('Current requests unavailable')
    }
    const projection = work.requestProjection(request.sessionId)
    if (!checkApproval || !projection.items.some((item) => item.body.kind === 'approval')) {
      return readCurrentRequestsPiece(projection, request)
    }
    const record = this.deps.store.getRecord(request.sessionId)
    const scope = record && checkApproval.scopeOf(record)
    const readPreview = this.deps.adapter.readShellApprovalPreview
    if (!record || !scope) {
      return readCurrentRequestsPiece(projection, request)
    }
    if (request.version !== projection.marker.version) {
      return readCurrentRequestsPiece(projection, request)
    }
    const turn = work.activeTurn()?.item.itemId
    const mayPreview =
      checkApproval.owner &&
      scope === 'current' &&
      projection.items.length === 1 &&
      (request.cursor ?? 0) === 0
    let changed = false
    const items = projection.items.map((item) => {
      if (item.body.kind !== 'approval' || item.body.subject) {
        return item
      }
      const preview = readPreview?.({
        sessionId: request.sessionId,
        itemId: item.itemId,
        fence: record.lease.runtimeFence
      })
      if (preview === false) {
        return item
      }
      const detail =
        mayPreview &&
        turn !== undefined &&
        item.turnScope?.kind === 'turn' &&
        item.turnScope.turnItemId === turn
          ? (preview ?? null)
          : null
      changed = true
      return {
        ...item,
        body: {
          kind: 'approval' as const,
          title:
            detail !== null
              ? 'Allow Bash?'
              : preview === undefined
                ? 'Permission request (preview unavailable)'
                : 'Allow Bash? (preview unavailable)',
          detail,
          ...(detail === null
            ? { description: 'Command preview unavailable. Check the source before approving.' }
            : {}),
          options: item.body.options.filter(isSingleUseApprovalOption),
          resolution: item.body.resolution
        }
      }
    })
    if (!changed) {
      return readCurrentRequestsPiece(projection, request)
    }
    const page = readCurrentRequestsPiece({ ...projection, items, json: undefined }, request)
    if (!mayPreview || page.nextCursor === null) {
      return page
    }
    // A preview is a single complete owner response, not part of a shared paged cursor.
    const withheld = items.map((item) =>
      item.body.kind === 'approval' ? { ...item, body: { ...item.body, detail: null } } : item
    )
    return readCurrentRequestsPiece({ ...projection, items: withheld, json: undefined }, request)
  }

  /** Resolves once the conversation is open and the subscriber holds its opening frame. */
  async subscribe(input: AgentSessionSubscribeInput): Promise<() => void> {
    const session = await this.conversation(input.sessionId)
    return this.subscribers.open({
      ...input,
      journal: session.journal,
      fence: structuredAgentSessionConversationFence(this.deps.store, input.sessionId)
    })
  }

  /** The session's child records changed; subscribers whose roster differs get the new one. */
  publish(sessionId: string): void {
    if (this.sessions.get(sessionId)) {
      this.subscribers.republishBackgroundTasks(
        sessionId,
        structuredAgentSessionConversationFence(this.deps.store, sessionId)
      )
    }
  }

  /** Always an answer, never "unknown": the child records are the roster whether or not a provider
   *  holds the session, and a parent row the store lacks has no children in it. */
  read(sessionId: string): AgentSessionBackgroundTaskState | null {
    const session = this.sessions.get(sessionId)
    const views = structuredRunningChildWork((session && this.readChildWork(sessionId)) ?? [])
    // Untracked work keeps the strip, and its Stop, even with nothing listed.
    const incomplete = this.childWorkIncomplete(sessionId)
    if (!session || (views.length === 0 && !incomplete)) {
      return null
    }
    const stops = this.deps.adapter.backgroundTaskStops?.(sessionId)
    const { tasks, settledTasks } = structuredChildWorkLegacyTasks(views, session.params.provider)
    return {
      state: 'monitoring',
      ...(tasks ? { tasks } : {}),
      ...(settledTasks ? { settledTasks } : {}),
      ...(stops?.supportsTaskStop ? { supportsTaskStop: true } : {}),
      // A session no live provider holds has nothing a stop could reach.
      ...(stops?.supportsStopAll ? {} : { supportsStopAll: false }),
      children: views,
      ...(incomplete ? { incomplete: true } : {})
    }
  }
}
