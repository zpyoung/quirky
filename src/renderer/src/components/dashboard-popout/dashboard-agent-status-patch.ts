import type { AgentStatusIpcPayload } from '../../../../shared/agent-status-types'
import {
  dashboardCardDisplayState,
  type DashboardCard,
  type DashboardCardSubagent,
  type DashboardSnapshot
} from '../../../../shared/dashboard-snapshot'
import { dashboardAskSummary } from '../dashboard/dashboard-ask-summary'
import {
  dashboardAgentMessage,
  dashboardPromptText,
  dashboardTaskText,
  nonEmpty
} from '../dashboard/dashboard-card-labels'
import { dashboardBucketForDotState } from '../dashboard/dashboard-card-bucket'
import { dashboardCardDotState } from '../dashboard/dashboard-row-bucket'
import { isAgentTurnUnacknowledged } from '@/attention/agent-attention-acknowledgement'
import { isQuirkyDispatchPrompt } from '@/lib/agent-row-primary-text'
import { isKnownHarnessInjectedUserTurnText } from '../../../../shared/harness-injected-user-turns'

export type DashboardAgentStatusPatchResult = {
  matched: boolean
  needsSnapshotRefresh?: boolean
  snapshot: DashboardSnapshot
}

function patchedSubagents(
  card: DashboardCard,
  event: AgentStatusIpcPayload
): DashboardCardSubagent[] | undefined {
  if (event.subagents === undefined) {
    return card.subagents
  }
  return event.subagents.map((subagent) => ({
    id: `${card.paneKey}\u0000subagent:${subagent.id}`,
    name: subagent.description || subagent.agentType || 'unknown',
    dotState: dashboardCardDotState(subagent.state)
  }))
}

/** Applies an already bounded hook event inside the pop-out renderer. */
export function patchDashboardSnapshotFromAgentStatus(
  snapshot: DashboardSnapshot,
  event: AgentStatusIpcPayload
): DashboardAgentStatusPatchResult {
  if (event.providerSessionOnly) {
    return { matched: true, snapshot }
  }
  const index = snapshot.cards.findIndex((card) => card.paneKey === event.paneKey)
  if (index === -1) {
    return { matched: false, snapshot }
  }
  const card = snapshot.cards[index]
  if (
    event.receivedAt <= (card.statusUpdatedAt ?? 0) ||
    (event.worktreeId !== undefined && event.worktreeId !== card.worktreeId)
  ) {
    return { matched: true, snapshot }
  }

  const stateChanged = event.stateStartedAt > card.stateChangedAt
  const restatesTurn = event.state === 'done' && event.sessionBoundary === true
  // Why ack 0: the event is a live turn and the pop-out holds no acks; the next snapshot has them.
  const unseen =
    stateChanged && !restatesTurn ? isAgentTurnUnacknowledged(0, event.stateStartedAt) : card.unseen
  const dotState = event.state
  const workingMode =
    event.state === 'working' && event.workingMode === 'monitoring' ? event.workingMode : undefined
  const bucket = dashboardBucketForDotState(
    dashboardCardDisplayState({ dotState, workingMode, unseen })
  )
  // dispatch labels belong to the owner snapshot when hooks omit orchestration metadata
  const canPatchTask =
    !isKnownHarnessInjectedUserTurnText(event.prompt) &&
    (event.orchestration !== undefined || !isQuirkyDispatchPrompt(event.prompt))
  const nextCard: DashboardCard = {
    ...card,
    ...(event.agentType ? { agentType: event.agentType } : {}),
    ...(canPatchTask && (event.prompt || event.orchestration)
      ? {
          task: dashboardTaskText(event),
          ...(event.prompt ? { lastUserMessage: nonEmpty(dashboardPromptText(event)) } : {})
        }
      : {}),
    ...(event.lastAssistantMessage !== undefined || event.lastAssistantMessageIsToolOutput === true
      ? { lastAgentMessage: dashboardAgentMessage(event) }
      : {}),
    ...(event.orchestration?.parentPaneKey
      ? { parentPaneKey: event.orchestration.parentPaneKey }
      : {}),
    bucket,
    dotState,
    workingMode,
    unseen,
    stateChangedAt: stateChanged ? event.stateStartedAt : card.stateChangedAt,
    statusUpdatedAt: event.receivedAt,
    finishedAt:
      dotState === 'done' && stateChanged && !restatesTurn ? event.stateStartedAt : card.finishedAt,
    askSummary:
      bucket === 'attention'
        ? event.interactivePrompt !== undefined
          ? dashboardAskSummary(event.interactivePrompt, event.toolName)
          : card.askSummary
        : undefined,
    subagents: patchedSubagents(card, event)
  }
  const cards = snapshot.cards.slice()
  cards[index] = nextCard
  return {
    matched: true,
    // only the owning renderer can resolve a heading without overwriting a chosen name
    needsSnapshotRefresh:
      nextCard.task !== card.task || nextCard.lastUserMessage !== card.lastUserMessage,
    snapshot: { ...snapshot, generatedAt: Math.max(snapshot.generatedAt, event.receivedAt), cards }
  }
}
