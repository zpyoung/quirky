import { holdKeyOf } from '../../shared/avatar/avatar-hold-keys'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { PipelineStage } from '../../shared/fork-workstreams/workstream-pipeline-types'
import { countWorkstreamQuestions } from '../../shared/fork-workstreams/workstream-questions'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { NotificationDispatchRequest } from '../../shared/notification-settings-types'
import { isQuirkySessionId } from '../../shared/quirky-session-address'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import { isSameWorkspaceId } from '../../shared/workspace-scope'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { getActiveNotificationDeliveryService } from '../notifications/notification-delivery-service'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { PipelineOrchestratorWatchDeps } from './pipeline-orchestrator-watch'
import type { StageNoProgress } from './pipeline-stage-agenda'

export type PendingOrchestratorQuestion = { sessionId: string; promptId: string }

function ownedOrchestratorSession(
  host: StructuredAgentSessionHost | null,
  workstream: Pick<Workstream, 'ownerHostId' | 'home' | 'orchestrator'>
): string | null {
  const { agentSessionId: sessionId, state } = workstream.orchestrator
  if (
    !host ||
    sessionId === null ||
    !isQuirkySessionId(sessionId) ||
    state !== 'running' ||
    workstream.ownerHostId !== LOCAL_EXECUTION_HOST_ID ||
    workstream.home.hostId !== LOCAL_EXECUTION_HOST_ID
  ) {
    return null
  }
  const location = host.deps.store.getRecord(sessionId)?.location
  if (
    location?.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    location.workspaceKind !== 'folder' ||
    !isSameWorkspaceId(workstream.home.workspaceKey, location.workspaceId)
  ) {
    return null
  }
  return sessionId
}

export function readPipelineOrchestratorQuestion(
  host: StructuredAgentSessionHost | null,
  workstream: Pick<Workstream, 'ownerHostId' | 'home' | 'orchestrator'>
): PendingOrchestratorQuestion | null {
  const sessionId = ownedOrchestratorSession(host, workstream)
  if (!host || !sessionId) {
    return null
  }
  const question = host
    .currentWork(sessionId)
    ?.actionablePrompts()
    .find(({ body }) => body.kind === 'question')
  return question ? { sessionId, promptId: question.itemId } : null
}

function isQuietPipelineOrchestrator(
  host: StructuredAgentSessionHost | null,
  workstream: Workstream,
  since: number
): boolean {
  const sessionId = ownedOrchestratorSession(host, workstream)
  if (!host || !sessionId) {
    return false
  }
  const activityAt = host.readJournalActivityAt(sessionId)
  return (
    activityAt !== undefined &&
    activityAt > 0 &&
    activityAt <= since &&
    !host.currentWork(sessionId)?.actionablePrompts().length
  )
}

function pipelineNoProgressNotice(
  workstream: Pick<Workstream, 'id' | 'name' | 'home'>,
  stage: Pick<PipelineStage, 'name'>,
  signal: StageNoProgress
): NotificationDispatchRequest {
  const sessionId = signal.orchestratorSessionId
  return {
    source: 'workstream-milestone',
    title: `${workstream.name}: stage reported no progress`,
    body: `${stage.name} reported no progress and its signal is still unread. Open the workstream to check on it.`,
    notificationId: `workstream-unresponsive-${workstream.id}`,
    attentionKey: `workstream-no-progress:${signal.messageId}:${sessionId}`,
    worktreeId: workstream.home.workspaceKey,
    workstreamId: workstream.id,
    surface: 'agent-session',
    paneKey: structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId),
    isActiveWorktree: false
  }
}

export function pipelineOrchestratorNoticePorts(
  runtime: QuirkyRuntimeService
): Pick<
  PipelineOrchestratorWatchDeps,
  | 'readOrchestratorQuestion'
  | 'isQuietOnNoProgress'
  | 'notifyOrchestratorUnresponsive'
  | 'notifyNoProgress'
> {
  const dispatch = (notice: NotificationDispatchRequest): void => {
    void Promise.resolve(getActiveNotificationDeliveryService()?.dispatch(notice)).catch(
      () => undefined
    )
  }
  return {
    readOrchestratorQuestion: (workstream) =>
      readPipelineOrchestratorQuestion(getStructuredAgentSessionHost(), workstream),
    isQuietOnNoProgress: (workstream, since) => {
      if (!isQuietPipelineOrchestrator(getStructuredAgentSessionHost(), workstream, since)) {
        return false
      }
      const { orchestrator, liaison, decisions } = countWorkstreamQuestions(
        workstream,
        runtime.getAskServices().registry.listOpen()
      )
      return orchestrator + liaison + decisions === 0
    },
    notifyOrchestratorUnresponsive: (workstream, stage, question) =>
      dispatch(pipelineOrchestratorNotice(workstream, stage, question)),
    notifyNoProgress: (workstream, stage, signal) =>
      dispatch(pipelineNoProgressNotice(workstream, stage, signal))
  }
}

export function pipelineOrchestratorNotice(
  workstream: Pick<Workstream, 'id' | 'name' | 'home'>,
  stage: Pick<PipelineStage, 'name'>,
  question?: PendingOrchestratorQuestion
): NotificationDispatchRequest {
  return {
    source: 'pending-ask',
    title: `${workstream.name}: ${question ? 'orchestrator needs you' : 'waiting on orchestrator'}`,
    body: question
      ? `Open the orchestrator chat to answer its question on ${stage.name}.`
      : `Orchestrator has not responded on ${stage.name}`,
    notificationId: `workstream-unresponsive-${workstream.id}`,
    attentionKey: question
      ? `workstream-unresponsive:${workstream.id}:${question.sessionId}:${question.promptId}`
      : `workstream-unresponsive:${workstream.id}`,
    worktreeId: workstream.home.workspaceKey,
    isActiveWorktree: false,
    ...(question
      ? {
          surface: 'agent-session',
          paneKey: structuredAgentSessionPaneKey(
            structuredAgentSessionTabId(question.sessionId),
            question.sessionId
          ),
          holdKey: holdKeyOf({ kind: 'chat-prompt', ...question }),
          workstreamId: workstream.id,
          agentState: 'blocked'
        }
      : {})
  }
}
