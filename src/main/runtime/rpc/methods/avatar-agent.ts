import type { AvatarAgentPresence } from '../../../../shared/avatar/avatar-agent-contract'
import {
  AvatarAgentLiaisonMessageParams,
  AvatarAgentMessageParams,
  AvatarAgentPresenceParams
} from '../../../../shared/rpc-contract/avatar-agent-params'
import { sendAvatarAgentMessage, type AvatarAgentSendDeps } from '../../../avatar/avatar-agent-send'
import {
  avatarTerminalWriteLog,
  bindAvatarTerminalInputReader,
  readAvatarAgentPresence,
  type AvatarAgentPresenceDeps
} from '../../../avatar/avatar-agent-presence'
import { avatarFocusStore } from '../../../avatar/avatar-focus-store'
import { AvatarGateError } from '../../../avatar/avatar-gate-contract'
import { createAvatarLiaisonMessenger } from '../../../avatar/avatar-liaison-message'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { defineMethod, type RpcContext } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { hasRuntimePairedProvenance } from '../user-transport-provenance'
import { assertAvatarInboxLeaseHolder } from './avatar-inbox'
import { requireWorkstreamService } from './fork-workstreams/workstreams'

const PRESENCE_TAIL_ITEMS = 50

async function installedHost(
  runtime: Pick<QuirkyRuntimeService, 'ensureStructuredAgentSessionHost'>
): Promise<NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>> {
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('The agent session host is not installed.')
  }
  return host
}

/**
 * What the avatar's send into a chat on this host needs. `avatarSessionId` is the sender's chat
 * when this host runs the avatar; a paired host names no sender chat.
 */
export function avatarAgentSendDeps(
  runtime: Pick<QuirkyRuntimeService, 'ensureStructuredAgentSessionHost'>,
  avatarSessionId: () => string | null = () => null
): AvatarAgentSendDeps {
  return { host: () => installedHost(runtime), avatarSessionId }
}

/** What reading a chat's or terminal's person input on this host needs. */
export function avatarAgentPresenceDeps(
  runtime: Pick<
    QuirkyRuntimeService,
    'ensureStructuredAgentSessionHost' | 'resolveLeafForHandle' | 'terminalRunFacts'
  >
): AvatarAgentPresenceDeps {
  bindAvatarTerminalInputReader((ptyId) => runtime.terminalRunFacts.readLastInputAt(ptyId))
  return {
    async readChatPage(sessionId) {
      const host = await installedHost(runtime)
      const result = await host.history(
        { sessionId, direction: 'tail', limit: PRESENCE_TAIL_ITEMS },
        'own-agent'
      )
      return result.page
    },
    resolvePtyId: (handle) => runtime.resolveLeafForHandle(handle)?.ptyId ?? null,
    readLastInputAt: (ptyId) => runtime.terminalRunFacts.readLastInputAt(ptyId),
    writeLog: avatarTerminalWriteLog(),
    focus: avatarFocusStore()
  }
}

/** The avatar's host reaches these as a paired runtime host; local callers use the in-process functions. */
function assertPairedRuntimeHost(context: Pick<RpcContext, 'caller' | 'clientKind'>): void {
  if (!hasRuntimePairedProvenance(context.caller, context.clientKind)) {
    throw new PublicRpcError(
      'unauthorized',
      'caller_not_allowed',
      [],
      undefined,
      "Only a paired Quirky host can use another host's avatar agent methods."
    )
  }
}

/** A host's avatar agent verbs for a paired avatar host: message an agent as the avatar, and read who is at it. */
export const AVATAR_AGENT_METHODS = [
  defineMethod({
    name: 'avatarAgent.message',
    permission: 'workspace',
    params: AvatarAgentMessageParams,
    handler: async (params, context): Promise<{ queued: true }> => {
      assertPairedRuntimeHost(context)
      try {
        await sendAvatarAgentMessage(
          avatarAgentSendDeps(context.runtime),
          params.sessionId,
          params.text,
          params.operationId
        )
      } catch (error) {
        if (error instanceof AvatarGateError) {
          throw new PublicRpcError('conflict', error.code, [], error.detail, error.message)
        }
        throw error
      }
      return { queued: true }
    }
  }),
  defineMethod({
    name: 'avatarAgent.liaisonMessage',
    permission: 'workspace',
    params: AvatarAgentLiaisonMessageParams,
    handler: async (params, context): Promise<{ queued: true }> => {
      assertAvatarInboxLeaseHolder(context)
      const send = createAvatarLiaisonMessenger({
        workstream: (id) => {
          assertAvatarInboxLeaseHolder(context)
          return requireWorkstreamService(context.runtime).get(id).workstream
        },
        host: () => installedHost(context.runtime),
        avatarSessionId: () => null
      })
      try {
        await send(params.workstreamId, params.text, params.operationId)
      } catch (error) {
        if (error instanceof AvatarGateError) {
          throw new PublicRpcError('conflict', error.code, [], error.detail, error.message)
        }
        throw error
      }
      return { queued: true }
    }
  }),
  defineMethod({
    name: 'avatarAgent.presence',
    permission: 'workspace',
    params: AvatarAgentPresenceParams,
    handler: (params, context): Promise<AvatarAgentPresence> => {
      assertPairedRuntimeHost(context)
      return readAvatarAgentPresence(
        avatarAgentPresenceDeps(context.runtime),
        params.target,
        Date.now()
      )
    }
  })
]
