import { holdKeyOf } from '../../shared/avatar/avatar-hold-keys'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { PipelineStage } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { NotificationDispatchRequest } from '../../shared/notification-settings-types'
import { isQuirkySessionId } from '../../shared/quirky-session-address'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import { isSameWorkspaceId } from '../../shared/workspace-scope'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'

export type PendingOrchestratorQuestion = { sessionId: string; promptId: string }

export function readPipelineOrchestratorQuestion(
  host: StructuredAgentSessionHost | null,
  workstream: Pick<Workstream, 'ownerHostId' | 'home' | 'orchestrator'>
): PendingOrchestratorQuestion | null {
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
  const question = host
    .currentWork(sessionId)
    ?.actionablePrompts()
    .find(({ body }) => body.kind === 'question')
  return question ? { sessionId, promptId: question.itemId } : null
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
