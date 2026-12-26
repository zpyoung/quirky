// Which chats a change to a plugin would cut off mid-turn, and the refusal that keeps them running
// until the person has agreed.

import type {
  PluginAgentChatTarget,
  RunningPluginAgentChat
} from '../../shared/plugins/plugin-agent-running-chat'
import { pluginAgentId } from '../../shared/plugins/plugin-agent-id'
import type {
  PluginApprovalDecision,
  PluginApprovalRow,
  PluginApprovals
} from '../../shared/plugins/plugin-approval'
import { visiblePluginText } from '../../shared/plugins/plugin-command-text'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { structuredAgentRoster } from '../runtime/structured-agent-roster'

const TITLE_LENGTH = 80

function runningAgentNames({ pluginKey, agentId }: PluginAgentChatTarget): Map<string, string> {
  const only = pluginKey && agentId ? pluginAgentId(pluginKey, agentId) : null
  const names = new Map<string, string>()
  for (const { definition, presentation } of structuredAgentRoster.registrations()) {
    if (
      presentation &&
      (!pluginKey || presentation.plugin.key === pluginKey) &&
      (!only || definition.agent === only)
    ) {
      names.set(definition.agent, presentation.displayName)
    }
  }
  return names
}

/** The chats of the targeted plugin agents with a turn running or waiting on an answer. */
export function runningPluginAgentChats(target: PluginAgentChatTarget): RunningPluginAgentChat[] {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return []
  }
  const names = runningAgentNames(target)
  return host.loadedSessionIds().flatMap((sessionId) => {
    const agentName = names.get(host.sessionAgent(sessionId) ?? '')
    const summary = agentName ? host.readStatusSummary(sessionId) : undefined
    if (!agentName || !summary?.status || summary.status === 'idle') {
      return []
    }
    const prompt = summary.latestPrompt.trim().split('\n')[0] ?? ''
    const peerName = host.deps.store.getRecord(sessionId)?.peerOf?.peer.name
    const title = (summary.conversationName ?? peerName ?? prompt).slice(0, TITLE_LENGTH)
    return [{ sessionId, agentName, title }]
  })
}

export class PluginAgentBusyError extends Error {
  readonly code = 'plugin_agent_busy'
  readonly data: { chats: RunningPluginAgentChat[] }

  constructor(chats: RunningPluginAgentChat[]) {
    const listed = chats
      .map(
        ({ agentName, title, sessionId }) =>
          `"${visiblePluginText(title || sessionId)}" (${visiblePluginText(agentName)})`
      )
      .join(', ')
    super(
      `plugin_agent_busy: a turn is running in ${listed}. Pass stopRunning: true (--stop-running) to stop it.`
    )
    this.data = { chats }
  }
}

/** Throws `plugin_agent_busy` where the change would stop a turn the caller didn't agree to stop. */
export function refuseWhilePluginAgentRuns(
  target: PluginAgentChatTarget,
  stopRunning?: boolean
): void {
  const chats = stopRunning ? [] : runningPluginAgentChats(target)
  if (chats.length > 0) {
    throw new PluginAgentBusyError(chats)
  }
}

/** `approvals.decide`, refused first where it would withdraw an approval a running turn uses. */
export async function decidePluginApproval(
  approvals: Pick<PluginApprovals, 'rows' | 'decide'>,
  { stopRunning, ...decision }: PluginApprovalDecision & { stopRunning?: boolean }
): Promise<PluginApprovalRow> {
  const { pluginKey, subject, reviewedFingerprint } = decision
  const target = { pluginKey, agentId: subject.id }
  if (
    decision.decision === 'decline' &&
    subject.kind === 'agent' &&
    !stopRunning &&
    runningPluginAgentChats(target).length > 0
  ) {
    const row = (await approvals.rows()).find(
      (entry) =>
        entry.pluginKey === pluginKey &&
        entry.subject.kind === 'agent' &&
        entry.subject.id === subject.id
    )
    // A stale review stores nothing, so it stops nothing.
    if (row?.fingerprint === reviewedFingerprint) {
      refuseWhilePluginAgentRuns(target)
    }
  }
  return approvals.decide(decision)
}
