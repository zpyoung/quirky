import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import type { AgentJournalSnapshot } from '../../shared/agent-session-journal-types'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../shared/agent-session-turn-record'
import {
  agentLaunchOverridesToSessionOptionValues,
  inheritAgentLaunchOptions
} from '../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type { GlobalSettings } from '../../shared/global-settings-types'
import { createStructuredAgentSessionId } from '../../shared/structured-agent-session-create'
import { folderWorkspaceKey, worktreeWorkspaceKey } from '../../shared/workspace-scope'
import {
  hasValidAutomationAgentSurface,
  isPiBoltAutomationAgentId
} from '../../shared/automation-agent-id'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { launchHostChat } from '../agent-launch/host-chat-launch'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import {
  createHeadlessAutomationOutputSnapshotBuffer,
  type HeadlessAutomationDispatcher
} from './headless-dispatch'
import { buildHeadlessAutomationWorktreeCreateArgs } from './headless-workspace-create'
import type { AutomationRunCompletionObservation } from './run-completion-watcher'

export function automationChatDispatcher(
  runtime: QuirkyRuntimeService,
  getSettings: () => Pick<GlobalSettings, 'agentLaunchDefaults'>
): HeadlessAutomationDispatcher {
  return async ({ automation, run, target, recordChatLaunch }) => {
    const agent = automation.agentId
    // Fail closed: only a TUI engine or Quirky's canonical Pi-Bolt may start as automation
    // chat, and Pi-Bolt only on the chat surface. launchHostChat then refuses any
    // terminal fallback, so the run is structured-only end to end.
    if (
      !hasValidAutomationAgentSurface(automation) ||
      (!isTuiAgent(agent) && !isPiBoltAutomationAgentId(agent))
    ) {
      throw new Error('This automation chat agent is not available on this host.')
    }
    if (target.repo.connectionId) {
      throw new Error('This workspace needs a paired Quirky host to run a native chat.')
    }
    const created =
      automation.workspaceMode === 'new_per_run'
        ? await runtime.createManagedWorktree(
            buildHeadlessAutomationWorktreeCreateArgs({
              automation,
              run,
              repo: target.repo
            })
          )
        : null
    const workspaceId = created?.worktree.id ?? automation.workspaceId
    if (!workspaceId) {
      throw new Error('The automation workspace is no longer available.')
    }
    const scope = await runtime.showTerminalWorkspaceLaunchScope(`id:${workspaceId}`)
    const workspaceKey = scope.folderWorkspace
      ? folderWorkspaceKey(scope.folderWorkspace.id)
      : worktreeWorkspaceKey(scope.id)
    const sessionId = createStructuredAgentSessionId(agent, randomUUID)
    const options = agentLaunchOverridesToSessionOptionValues(
      inheritAgentLaunchOptions(
        automation.launchOverrides,
        getSettings().agentLaunchDefaults?.[agent]
      )
    )
    const explicit = agentLaunchOverridesToSessionOptionValues(automation.launchOverrides)
    const chat = {
      workspaceId,
      workspaceDisplayName: created?.worktree.displayName ?? null,
      chatSessionId: sessionId,
      ...(options
        ? {
            launchSettings: {
              agentId: agent,
              options: Object.fromEntries(
                Object.entries(options).map(([id, value]) => [
                  id,
                  {
                    value,
                    source: explicit?.[id] !== undefined ? 'explicit' : 'inherited'
                  } as const
                ])
              )
            }
          }
        : {})
    }
    const { messageId } = await launchHostChat(runtime, {
      agent,
      workspaceKey,
      prompt: automation.prompt,
      sessionId,
      sessionOptions: options,
      role: 'automation',
      // Journal against the durable run pointer; a restart only observes this message.
      beforePrompt: (chatMessageId) => recordChatLaunch({ ...chat, chatMessageId })
    })
    if (!messageId) {
      throw new Error('Quirky could not confirm that the chat received this run’s prompt.')
    }
    return { ...chat, terminalSessionId: null, chatMessageId: messageId }
  }
}

export async function observeAutomationChatTurn(
  sessionId: string,
  messageId: string | undefined,
  signal: AbortSignal
): Promise<AutomationRunCompletionObservation> {
  if (!messageId) {
    return {
      status: 'dispatch_failed',
      error: 'Quirky could not confirm that the chat received this run’s prompt.'
    }
  }
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('Native chat host is unavailable.')
  }
  const journal = await host.conversationJournal(sessionId)
  if (!journal.submission(messageId)) {
    return {
      status: 'dispatch_failed',
      error: 'Quirky could not confirm that the chat received this run’s prompt.'
    }
  }
  let sequence: number | undefined
  let epoch: string | undefined
  while (true) {
    signal.throwIfAborted()
    const cursor = journal.cursor()
    if (cursor.sequence !== sequence || cursor.epoch !== epoch) {
      const result = chatTurnResult(journal.snapshot(), messageId)
      if (result) {
        return result
      }
      sequence = cursor.sequence
      epoch = cursor.epoch
    }
    await delay(500, undefined, { signal, ref: false })
  }
}

function chatTurnResult(
  snapshot: AgentJournalSnapshot,
  messageId: string
): AutomationRunCompletionObservation | null {
  const submission = snapshot.submissions.find((entry) => entry.clientMessageId === messageId)
  if (!submission) {
    return null
  }
  const key = agentJournalSubmissionKey(messageId)
  for (const item of snapshot.items) {
    const turn = readAgentJournalTurn(item.body)
    if (
      !turn ||
      item.agentId ||
      !(
        turn.userItemId === key ||
        (submission.providerItemId && turn.userItemId === submission.providerItemId) ||
        (submission.answeredInTurn?.via === 'start' &&
          submission.answeredInTurn.turnItemId === item.itemId)
      )
    ) {
      continue
    }
    if (turn.state === 'running') {
      return null
    }
    const output = createHeadlessAutomationOutputSnapshotBuffer()
    for (const row of snapshot.items) {
      if (
        !row.agentId &&
        row.turnScope?.kind === 'turn' &&
        row.turnScope.turnItemId === item.itemId &&
        row.body.kind === 'message' &&
        row.body.role === 'assistant'
      ) {
        for (const block of row.body.blocks) {
          if (block.type === 'text') {
            output.append(`${block.text}\n`)
          }
        }
      }
    }
    const completed = readAgentJournalTurnOutcome(turn) === 'success'
    return {
      status: completed ? 'completed' : 'dispatch_failed',
      outputSnapshot: output.snapshot(),
      error: completed ? null : 'The chat did not complete this run.'
    }
  }
  return submission.dispatchState === 'rejected' || submission.dispatchState === 'unknown'
    ? {
        status: 'dispatch_failed',
        error: 'Quirky could not confirm that the chat received this run’s prompt.'
      }
    : null
}
