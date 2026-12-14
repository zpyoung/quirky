import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { issuesStartWork } from '@/runtime/runtime-issues-client'
import { activeAgentNotesSendFailureMessage } from '@/lib/active-agent-note-send-result'
import { sendMessageToAgent } from '@/lib/agent-message-send'
import type { AgentMessageTarget } from '@/lib/agent-message-target'
import { issuesClientTarget } from '@/store/slices/issues'
import type { AgentLaunchResult } from '../../../../shared/agent-launch-intent'
import { makePaneKey } from '../../../../shared/stable-pane-id'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { TuiAgent } from '../../../../shared/tui-agent'
import type { IssueSessionRef } from '../../../../shared/issues/issue-types'
import { withIssueStartReservation, type IssueStartContext } from './issue-start-reservation'

const LAUNCH_TIMEOUT_MS = 120_000

type StartWorkContext = IssueStartContext

type LinkedWorktree = { worktreeId: string; name: string; branch?: string }

function sessionFromLaunch(result: AgentLaunchResult): IssueSessionRef {
  const { outcome, worktreeId } = result
  return outcome.kind === 'structured'
    ? { agentSessionId: outcome.sessionId, terminalHandle: outcome.handle, worktreeId }
    : { terminalHandle: outcome.handle, paneKey: outcome.paneKey, worktreeId }
}

function sessionFromTarget(target: AgentMessageTarget, worktreeId: string): IssueSessionRef {
  return target.kind === 'terminal'
    ? { paneKey: makePaneKey(target.tabId, target.leafId), worktreeId }
    : { agentSessionId: target.sessionId, worktreeId }
}

async function recordStartedWork(
  context: StartWorkContext,
  agent: string,
  session: IssueSessionRef,
  sessionLabel: string,
  reservationId: string | undefined,
  worktree?: LinkedWorktree
): Promise<void> {
  await issuesStartWork(issuesClientTarget(context.issueEnvironmentId), {
    id: context.issueId,
    target: context.issueTarget,
    agent,
    session,
    sessionLabel,
    ...(reservationId ? { reservationId } : {}),
    ...(worktree ? { worktree } : {})
  })
}

/** Creates a worktree named for the issue, starts the agent there with the prompt, then marks the issue started. */
export async function startIssueInNewWorktree(
  context: StartWorkContext,
  args: {
    hostTarget: RuntimeClientTarget
    repoId: string
    repoHostId: string | undefined
    name: string
    agent: TuiAgent
    prompt: string
    sessionLabel: string
  }
): Promise<void> {
  await withIssueStartReservation(context, async (reservationId) => {
    const result = await callRuntimeRpc<AgentLaunchResult>(
      args.hostTarget,
      'agent.launch',
      {
        agent: args.agent,
        target: {
          kind: 'create-worktree',
          create: {
            repo: `id:${args.repoId}`,
            ...(args.repoHostId ? { repoHostId: args.repoHostId } : {}),
            name: args.name
          }
        },
        prompt: { text: args.prompt, delivery: 'submit' }
      },
      { timeoutMs: LAUNCH_TIMEOUT_MS }
    )
    await recordStartedWork(
      context,
      args.agent,
      sessionFromLaunch(result),
      args.sessionLabel,
      reservationId,
      { worktreeId: result.worktreeId, name: args.name }
    )
  })
}

/** Starts an agent in a folder workspace, which has no worktree to create, then marks the issue started. */
export async function startIssueInFolderWorkspace(
  context: StartWorkContext,
  args: {
    hostTarget: RuntimeClientTarget
    folderWorkspaceKey: string
    agent: TuiAgent
    prompt: string
    sessionLabel: string
  }
): Promise<void> {
  await withIssueStartReservation(context, async (reservationId) => {
    const result = await callRuntimeRpc<AgentLaunchResult>(
      args.hostTarget,
      'agent.launch',
      {
        agent: args.agent,
        target: { kind: 'existing', worktree: `id:${args.folderWorkspaceKey}` },
        prompt: { text: args.prompt, delivery: 'submit' }
      },
      { timeoutMs: LAUNCH_TIMEOUT_MS }
    )
    await recordStartedWork(
      context,
      args.agent,
      sessionFromLaunch(result),
      args.sessionLabel,
      reservationId
    )
  })
}

/** Sends the prompt to an agent that is already running, then marks the issue started. */
export async function startIssueInExistingSession(
  context: StartWorkContext,
  args: {
    worktreeId: string
    target: AgentMessageTarget
    agent: string
    prompt: string
    sessionLabel: string
    worktree?: LinkedWorktree
  }
): Promise<void> {
  await withIssueStartReservation(context, async (reservationId) => {
    const sent = await sendMessageToAgent({
      worktreeId: args.worktreeId,
      target: args.target,
      prompt: args.prompt
    })
    if (sent.status !== 'sent') {
      throw new Error(
        activeAgentNotesSendFailureMessage(sent.status, {
          explicitTarget: true,
          ...(sent.code ? { code: sent.code } : {})
        })
      )
    }
    await recordStartedWork(
      context,
      args.agent,
      sessionFromTarget(args.target, args.worktreeId),
      args.sessionLabel,
      reservationId,
      args.worktree
    )
  })
}
