import { agentSessionProviderHandleChainHead } from '../../../../../../shared/agent-session-provider-handle'
import { worktreeIdsEqual } from '../../../../../../shared/worktree/id'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { isResumableStructuredAgentSessionRecord } from '../../../../../native-chat/agent-session-wire/structured-agent-session-resume-eligibility'
import { resolveLineageRunningSession } from '../../../../orchestration/structured-session-lineage'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import type { StructuredWorkerIdentity } from '../../../../structured-worker-identity'

export type ClosedWorkerChat = {
  root: string
  sessionId: string
  worktreeId: string
  fence: number
  structured: StructuredWorkerIdentity | null
}

function requireClosedChatRecord(root: string, worktreeId: string) {
  const host = getStructuredAgentSessionHost()
  const lineage = resolveLineageRunningSession(host?.deps.store ?? null, root)
  if (
    !host ||
    lineage.kind !== 'here' ||
    !worktreeIdsEqual(lineage.record.location.workspaceId, worktreeId)
  ) {
    throw new OrchestrationError(
      'dispatch_inactive',
      'The worker chat’s saved conversation could not be verified in its workspace.'
    )
  }
  const { record, sessionId } = lineage
  const index = host.getPersistedVisibleSessionTabIndex()
  if (
    !index.present ||
    index.sessionIds.includes(sessionId) ||
    !isResumableStructuredAgentSessionRecord(record) ||
    record.pendingHandoff ||
    !agentSessionProviderHandleChainHead(record.providerHandleChain)
  ) {
    throw new OrchestrationError(
      'dispatch_inactive',
      'The worker chat is not provably closed with a resumable provider conversation.'
    )
  }
  return { host, sessionId, record }
}

export function planClosedWorkerChat(
  root: string,
  worktreeId: string,
  structured: StructuredWorkerIdentity | null
): ClosedWorkerChat {
  const { sessionId, record } = requireClosedChatRecord(root, worktreeId)
  return { root, sessionId, worktreeId, fence: record.lease.runtimeFence, structured }
}

/** Reopen the persisted journal and tab, leaving provider start to the ordinary fenced send. */
export async function publishClosedWorkerChat(
  runtime: QuirkyRuntimeService,
  plan: ClosedWorkerChat
): Promise<void> {
  const { host, sessionId, record } = requireClosedChatRecord(plan.root, plan.worktreeId)
  if (sessionId !== plan.sessionId || record.lease.runtimeFence !== plan.fence) {
    throw new OrchestrationError(
      'dispatch_inactive',
      'The worker chat changed before it could be reopened.'
    )
  }
  const revealed = await host.revealSession(sessionId)
  const current = requireClosedChatRecord(plan.root, plan.worktreeId)
  if (
    !revealed.readable ||
    current.sessionId !== sessionId ||
    current.record.lease.runtimeFence !== plan.fence ||
    !worktreeIdsEqual(revealed.workspaceId, plan.worktreeId)
  ) {
    throw new OrchestrationError(
      'dispatch_inactive',
      'The worker chat’s original journal could not be reopened.'
    )
  }
  await runtime.publishStructuredAgentSessionTab({
    sessionId,
    workspaceId: revealed.workspaceId,
    agent: revealed.agent,
    activate: false
  })
  const index = host.getPersistedVisibleSessionTabIndex()
  if (
    !index.present ||
    !index.sessionIds.includes(sessionId) ||
    host.deps.store.getRecord(sessionId)?.lease.runtimeFence !== plan.fence
  ) {
    throw new OrchestrationError(
      'dispatch_inactive',
      'The worker chat changed or its tab could not be restored before the follow-up.'
    )
  }
}
