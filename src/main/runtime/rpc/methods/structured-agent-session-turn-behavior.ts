// `agentSession.turnBehavior` and `agentSession.turnSource`: what a turn's changes do to the code's
// behavior, and the source on either side of them. Read-only, on the host that holds the snapshots.

import { agentJournalItemKey } from '../../../../shared/agent-session-journal-item-key'
import {
  AGENT_SESSION_TURN_BEHAVIOR_METHOD,
  AGENT_SESSION_TURN_SOURCE_METHOD,
  AgentSessionTurnBehaviorParams,
  AgentSessionTurnSourceParams
} from '../../../../shared/rpc-contract/structured-agent-session-turn-behavior'
import { readTurnBehavior, type TurnChangesSource } from '../../../behavior-review/turn-behavior'
import { readTurnSource } from '../../../behavior-review/turn-source'
import { turnChangesIdentity } from '../../../native-chat/agent-session-timeline/turn-changes-item'
import { defineMethod, type RpcContext } from '../core'
import { reviewBehaviorHost } from './review-behavior-host'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'
import { turnDiffSource } from './structured-agent-session-turn-diff'

async function turnChangesSource(
  ctx: RpcContext,
  sessionId: string,
  turnId: string
): Promise<TurnChangesSource> {
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  const itemId = agentJournalItemKey(turnChangesIdentity(turnId))
  const { itemBody, directory, expired } = turnDiffSource(host, sessionId)
  return {
    sessionId,
    changes: async () => {
      const body = await itemBody(itemId)
      return body?.kind === 'turn-changes' ? body : null
    },
    writtenAt: async () => {
      const { items } = await host.journalSnapshot(sessionId)
      return items.find((item) => item.itemId === itemId)?.observedAt ?? null
    },
    location: () => host.deps.store.getRecord(sessionId)?.location ?? null,
    directory: () => directory().catch(() => null),
    expired: () => expired(turnId)
  }
}

export const STRUCTURED_AGENT_SESSION_TURN_BEHAVIOR_METHODS = [
  defineMethod({
    name: AGENT_SESSION_TURN_BEHAVIOR_METHOD,
    permission: 'workspace',
    params: AgentSessionTurnBehaviorParams,
    handler: async ({ sessionId, turnId, pair, start, retry }, ctx) => {
      const source = await turnChangesSource(ctx, sessionId, turnId)
      return readTurnBehavior(source, { turnId, pair, start, retry }, reviewBehaviorHost(ctx))
    }
  }),
  defineMethod({
    name: AGENT_SESSION_TURN_SOURCE_METHOD,
    permission: 'workspace',
    params: AgentSessionTurnSourceParams,
    handler: async ({ sessionId, turnId, ...asked }, ctx) =>
      readTurnSource(
        await turnChangesSource(ctx, sessionId, turnId),
        asked,
        ctx.signal ?? new AbortController().signal
      )
  })
]
