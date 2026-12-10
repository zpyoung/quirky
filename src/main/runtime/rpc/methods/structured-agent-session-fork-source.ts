import { completedChatResponses } from '../../../../shared/agent-session-fork-boundary'
import { latestAgentSessionContextClearSequence } from '../../../../shared/agent-session-context-clear'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../../../shared/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session-record'
import type { AgentSessionForkFailure } from '../../../../shared/rpc-contract/structured-agent-session-params'
import {
  segmentOfItem,
  type ItemSegment
} from '../../../native-chat/harness-switch/segment-attribution'

type SourceReader = {
  record: (sessionId: string) => AgentSessionRecord | null
  isWorking: (sessionId: string) => Promise<boolean>
  snapshot: (sessionId: string) => Promise<Pick<AgentJournalSnapshot, 'items' | 'submissions'>>
}

type FrozenForkSource =
  | {
      record: AgentSessionRecord
      items: readonly AgentJournalRenderItem[]
      throughItemId: string
      origin: ItemSegment | null
    }
  | { reason: AgentSessionForkFailure }

function contextChanging(record: AgentSessionRecord): boolean {
  return (
    record.conversationCommand?.phase === 'prepared' ||
    (record.conversationCommand?.command === 'clear' &&
      record.conversationCommand.state === 'unknown') ||
    record.rewind?.phase === 'prepared' ||
    record.rewind?.phase === 'provider-succeeded'
  )
}

/** Follow inherited response ids back to the chat that produced them. Never look off this host or
 *  out of the source workspace, and never recover a missing boundary by copying the current tip. */
export async function frozenForkSource(
  reader: SourceReader,
  initial: AgentSessionRecord,
  throughItemId?: string
): Promise<FrozenForkSource> {
  let record = initial
  const visited = new Set<string>()
  for (;;) {
    const inherited = visited.size > 0
    const unavailable = inherited ? 'original-unavailable' : 'busy'
    if (
      visited.has(record.sessionId) ||
      record.location.executionHostId !== initial.location.executionHostId ||
      record.location.workspaceId !== initial.location.workspaceId ||
      record.location.workspaceKind !== initial.location.workspaceKind ||
      contextChanging(record)
    ) {
      return { reason: unavailable }
    }
    visited.add(record.sessionId)
    const working = await reader.isWorking(record.sessionId)
    const { items, submissions } = await reader.snapshot(record.sessionId)
    const current = reader.record(record.sessionId)
    if (
      !current ||
      contextChanging(current) ||
      current.lease.runtimeFence !== record.lease.runtimeFence ||
      current.providerContextBoundary?.operationId !==
        record.providerContextBoundary?.operationId ||
      current.rewind?.operationId !== record.rewind?.operationId ||
      current.liveSegmentId !== record.liveSegmentId
    ) {
      return { reason: unavailable }
    }
    const undelivered = new Set<string>()
    for (const submission of submissions) {
      if (submission.dispatchState !== 'accepted') {
        undelivered.add(agentJournalSubmissionKey(submission.clientMessageId))
      }
    }
    const timeline = undelivered.size
      ? items.filter((item) => !undelivered.has(item.itemId))
      : items
    const responses = completedChatResponses(timeline, working)
    let selected = throughItemId
    if (selected === undefined) {
      for (const id of responses.keys()) {
        selected = id
      }
    }
    const index = selected === undefined ? undefined : responses.get(selected)
    if (selected === undefined || index === undefined) {
      return { reason: inherited ? 'original-unavailable' : working ? 'busy' : 'no-response' }
    }
    const marker = timeline.find((item) => item.body.kind === 'fork')?.body
    const inheritedEnd = timeline.findLastIndex(
      ({ body }) => body.kind === 'switch' && body.origin === 'fork'
    )
    if (marker?.kind === 'fork' && index < inheritedEnd) {
      const original = reader.record(marker.fromSessionId)
      if (!original) {
        return { reason: 'original-unavailable' }
      }
      record = original
      throughItemId = selected
      continue
    }
    const floor = latestAgentSessionContextClearSequence(timeline)
    const scope = timeline[index]?.turnScope
    const itemsThrough = timeline.slice(0, index + 1).filter((item) => item.sequence > floor)
    if (scope?.kind === 'turn') {
      const receipt = timeline.find(
        (item, position) => position > index && item.itemId === scope.turnItemId
      )
      if (receipt) {
        itemsThrough.push(receipt)
      }
    }
    return {
      record: current,
      // Keep the clear divider out of the child; its provider and cursor refer to the source.
      items: itemsThrough,
      throughItemId: selected,
      origin: segmentOfItem(timeline, current, selected)
    }
  }
}
