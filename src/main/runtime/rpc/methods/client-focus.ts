import { ClientReportFocusParams } from '../../../../shared/rpc-contract/avatar-agent-params'
import { avatarFocusStore } from '../../../avatar/avatar-focus-store'
import { defineMethod } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { hasUserTransportProvenance } from '../user-transport-provenance'

const connectionsWithFocusCleanup = new Set<string>()

/**
 * Records which agent a desktop window or the phone is showing, so the avatar holds a message for
 * an agent you are watching. A report lapses after `AVATAR_FOCUS_TTL_MS`, and closing the
 * connection drops it at once.
 */
export const CLIENT_FOCUS_METHODS = [
  defineMethod({
    name: 'client.reportFocus',
    permission: 'workspace',
    params: ClientReportFocusParams,
    handler: (params, { runtime, caller, clientKind, connectionId }): { ok: true } => {
      if (!hasUserTransportProvenance(caller, clientKind)) {
        throw new PublicRpcError(
          'unauthorized',
          'caller_not_allowed',
          [],
          undefined,
          'Only the user can report what they are looking at.'
        )
      }
      const key = connectionId ?? 'inproc'
      const store = avatarFocusStore()
      if (connectionId !== undefined && !connectionsWithFocusCleanup.has(connectionId)) {
        connectionsWithFocusCleanup.add(connectionId)
        runtime.registerSubscriptionCleanup(
          `avatar-focus-${connectionId}`,
          () => {
            connectionsWithFocusCleanup.delete(connectionId)
            store.drop(connectionId)
          },
          connectionId
        )
      }
      store.report(key, params.target, Date.now())
      return { ok: true }
    }
  })
]
