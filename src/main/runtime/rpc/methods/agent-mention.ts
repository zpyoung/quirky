// `agentMention.*`: handles one agent pings another by, and the ping itself. The caller of `send` is
// resolved at the dispatch entry (`SESSION_CALLER_ONLY_METHODS`): a CLI in a chat sends as that
// chat's agent, one naming `fromTerminal` as that terminal's agent, and a client naming only
// `fromSessionId` as the person at that chat.

import {
  AgentMentionListParams,
  AgentMentionRenameParams,
  AgentMentionSendParams
} from '../../../../shared/rpc-contract/agent-mention-params'
import { AGENT_MENTION_ERROR_CODES } from '../../../../shared/agent-mention-types'
import type {
  AgentMentionListResult,
  AgentMentionRenameResult,
  AgentMentionSendResult
} from '../../../../shared/agent-mention-types'
import { AgentMentionError } from '../../agent-mentions/agent-mention-error'
import { currentAvatarSessionId, isAvatarSession } from '../../../avatar/avatar-session-identity'
import { parseQuirkySessionAddress } from '../../../../shared/quirky-session-address'
import { readAvatarTerminalReport } from '../../../avatar/avatar-terminal-report'
import { pendingAvatarChatReportByHeader } from '../../../avatar/avatar-chat-follow-up'
import { receiveAvatarChatReport } from '../../../avatar/avatar-started-work'
import {
  newAgentMentionPingId,
  type AgentMentionSender
} from '../../agent-mentions/agent-mention-service'
import { agentMentionServiceFor } from '../../agent-mentions/agent-mention-runtime'
import { defineMethod, type RpcContext } from '../core'
import { ensureStructuredHostInstalled } from './structured-agent-session-gate'

function senderOf(
  ctx: RpcContext,
  params: { fromSessionId?: string; fromTerminal?: string }
): AgentMentionSender {
  if (ctx.orchestrationCaller) {
    return { kind: 'agent-session', sessionId: ctx.orchestrationCaller.sessionId }
  }
  if (params.fromTerminal) {
    return { kind: 'agent-terminal', terminalHandle: params.fromTerminal }
  }
  if (params.fromSessionId) {
    return { kind: 'user', sessionId: params.fromSessionId }
  }
  throw new AgentMentionError(
    AGENT_MENTION_ERROR_CODES.senderUnknown,
    'A ping needs a sender: run it from an agent chat or terminal, or name the chat it is sent from.'
  )
}

export const AGENT_MENTION_METHODS = [
  defineMethod({
    name: 'agentMention.list',
    permission: 'workspace',
    params: AgentMentionListParams,
    handler: async (params, ctx): Promise<AgentMentionListResult> => {
      await ensureStructuredHostInstalled(ctx)
      return agentMentionServiceFor(ctx.runtime).list(params)
    }
  }),
  defineMethod({
    name: 'agentMention.rename',
    permission: 'workspace',
    params: AgentMentionRenameParams,
    handler: async (params, ctx): Promise<AgentMentionRenameResult> => {
      await ensureStructuredHostInstalled(ctx)
      return agentMentionServiceFor(ctx.runtime).rename(params)
    }
  }),
  defineMethod({
    name: 'agentMention.send',
    permission: 'workspace',
    params: AgentMentionSendParams,
    handler: async (params, ctx): Promise<AgentMentionSendResult> => {
      await ensureStructuredHostInstalled(ctx)
      const service = agentMentionServiceFor(ctx.runtime)
      const sender = senderOf(ctx, params)
      const report = readAvatarTerminalReport(params.text)
      const recipient = parseQuirkySessionAddress(params.to)
      const avatar = currentAvatarSessionId()
      if (
        sender.kind === 'agent-terminal' &&
        report !== null &&
        recipient !== null &&
        isAvatarSession(recipient) &&
        avatar !== null
      ) {
        // the avatar lives in its side panel, so ordinary chat-tab reachability does not apply
        const target = await service.directory.describeSession(avatar)
        if (
          target === null ||
          !ctx.runtime.receiveAvatarTerminalReport(sender.terminalHandle, report)
        ) {
          throw new AgentMentionError(
            AGENT_MENTION_ERROR_CODES.replyUnknown,
            'The avatar is no longer waiting for this terminal report. Nothing was sent.'
          )
        }
        return {
          pingId: params.pingId ?? newAgentMentionPingId(),
          hop: 1,
          origin: 'agent',
          to: target,
          delivery: 'accepted'
        }
      }
      if (
        sender.kind === 'agent-session' &&
        ctx.orchestrationCaller?.holdsSessionProof === true &&
        report !== null &&
        recipient !== null &&
        isAvatarSession(recipient) &&
        avatar !== null &&
        pendingAvatarChatReportByHeader(sender.sessionId, report.messageId) !== null
      ) {
        const [target, chat] = await Promise.all([
          service.directory.describeSession(avatar),
          service.directory.describeSession(sender.sessionId)
        ])
        if (
          target !== null &&
          chat !== null &&
          chat.workspaceId !== null &&
          receiveAvatarChatReport({
            sessionId: sender.sessionId,
            workspaceId: chat.workspaceId,
            ...report
          })
        ) {
          return {
            pingId: params.pingId ?? newAgentMentionPingId(),
            hop: 1,
            origin: 'agent',
            to: target,
            delivery: 'accepted'
          }
        }
      }
      return service.send({
        sender,
        to: params.to,
        text: params.text,
        ...(params.replyTo ? { replyTo: params.replyTo } : {}),
        ...(params.pingId ? { pingId: params.pingId } : {})
      })
    }
  })
]
