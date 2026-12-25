// `agentSession.turnBehavior` and `agentSession.turnSource`: what a turn's changes do to the code's
// behavior, and the source on either side of them. Read-only, on the host that holds the snapshots.

import { agentJournalItemKey } from '../../../../shared/agent-session-journal-item-key'
import {
  AGENT_SESSION_TURN_BEHAVIOR_METHOD,
  AGENT_SESSION_TURN_SOURCE_METHOD,
  AgentSessionTurnBehaviorParams,
  AgentSessionTurnSourceParams
} from '../../../../shared/rpc-contract/structured-agent-session-turn-behavior'
import { BehaviorReviews } from '../../../behavior-review/behavior-reviews'
import { readTurnBehavior, type TurnChangesSource } from '../../../behavior-review/turn-behavior'
import { readTurnSource } from '../../../behavior-review/turn-source'
import { turnChangesIdentity } from '../../../native-chat/agent-session-timeline/turn-changes-item'
import { resolveAgentSessionLaunchDirectory } from '../../agent-session-launch-directory'
import { defineMethod, type RpcContext } from '../core'
import { rpcCallerOperationKey } from '../rpc-caller-identity'
import { currentPluginService } from './plugins'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'

const reviews = new BehaviorReviews(currentPluginService)

async function turnChangesSource(
  ctx: RpcContext,
  sessionId: string,
  turnId: string
): Promise<TurnChangesSource> {
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  const itemId = agentJournalItemKey(turnChangesIdentity(turnId))
  return {
    sessionId,
    changes: async () => {
      const body = await host.readItemBody(sessionId, itemId)
      return body?.kind === 'turn-changes' ? body : null
    },
    writtenAt: async () => {
      const { items } = await host.journalSnapshot(sessionId)
      return items.find((item) => item.itemId === itemId)?.observedAt ?? null
    },
    location: () => host.deps.store.getRecord(sessionId)?.location ?? null,
    directory: async () => {
      const { store, resolveWorkspacePath } = host.deps
      const record = store.getRecord(sessionId)
      return record && resolveWorkspacePath
        ? resolveAgentSessionLaunchDirectory({ store, resolveWorkspacePath }, record).catch(
            () => null
          )
        : null
    },
    expired: async () => {
      const trees = await host.turnReview.readRetainedTurnTrees(sessionId, turnId)
      return !trees.ok && trees.reason === 'expired'
    }
  }
}

export const STRUCTURED_AGENT_SESSION_TURN_BEHAVIOR_METHODS = [
  defineMethod({
    name: AGENT_SESSION_TURN_BEHAVIOR_METHOD,
    permission: 'workspace',
    params: AgentSessionTurnBehaviorParams,
    handler: async ({ sessionId, turnId, pair, start, retry }, ctx) => {
      const source = await turnChangesSource(ctx, sessionId, turnId)
      const { caller } = ctx
      return readTurnBehavior(
        source,
        { turnId, pair, start, retry },
        {
          plugins: currentPluginService(),
          reviews,
          reader:
            caller && caller.kind !== 'avatar'
              ? { kind: caller.kind, subject: rpcCallerOperationKey(caller) }
              : null
        }
      )
    }
  }),
  defineMethod({
    name: AGENT_SESSION_TURN_SOURCE_METHOD,
    permission: 'workspace',
    params: AgentSessionTurnSourceParams,
    handler: async ({ sessionId, turnId, ...asked }, ctx) =>
      readTurnSource(await turnChangesSource(ctx, sessionId, turnId), asked)
  })
]
