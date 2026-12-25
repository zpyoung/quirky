import type { BehaviorReviewState } from '../../../src/shared/behavior-review/behavior-review'
import type { BehaviorReviewAsk } from '../../../src/shared/behavior-review/follow-behavior-review'
import {
  AGENT_SESSION_TURN_BEHAVIOR_METHOD,
  AgentSessionTurnBehaviorResultSchema,
  type TurnTrees
} from '../../../src/shared/rpc-contract/structured-agent-session-turn-behavior'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'

const turnBehaviorRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentSession.turn-behavior',
    method: AGENT_SESSION_TURN_BEHAVIOR_METHOD,
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('turn-behavior', AgentSessionTurnBehaviorResultSchema)
  })
)

const READ_TIMEOUT_MS = 30_000

/** How a turn's changes behave, or null when the answer isn't about the snapshots on screen. Rejects
 *  when the host could not be asked or answered with an error. */
export async function readMobileTurnBehavior(
  { client, sessionId }: MobileNativeChatVisualSource,
  { turnId, pair }: { turnId: string; pair: TurnTrees | null },
  ask: BehaviorReviewAsk
): Promise<BehaviorReviewState | null> {
  const response = await turnBehaviorRead.request(
    client,
    { sessionId, turnId, pair, ...ask },
    { timeoutMs: READ_TIMEOUT_MS, budgetSpansConnect: true }
  )
  const reply = turnBehaviorRead.interpret(response)
  if (reply === null) {
    throw new Error('The host could not compare this turn.')
  }
  return reply.turnId === turnId &&
    reply.pair?.fromTree === pair?.fromTree &&
    reply.pair?.toTree === pair?.toTree
    ? reply.behavior
    : null
}
