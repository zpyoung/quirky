import type { RunBoundary } from './harness-bridge/host-module'
import { piRpcStateSchema } from './rpc-protocol'
import type { PiRpcSession } from './rpc-session'

const STATE_TIMEOUT_MS = 5_000

/** What Pi says as a run is about to end, read once the chat has every call the run made: Pi
 *  answers in the order it writes its events, and the journal takes those in the same order. */
export async function readPiRpcRunBoundary({
  connection,
  lane,
  turns,
  input
}: Pick<PiRpcSession, 'connection' | 'lane' | 'turns' | 'input'>): Promise<RunBoundary> {
  const state = piRpcStateSchema.parse(
    await connection.request('get_state', {}, { timeoutMs: STATE_TIMEOUT_MS })
  )
  await lane.drained()
  await input.events?.written?.()
  return {
    turnId: lane.openTurnId,
    stop: turns.stopSignal,
    messageTakenAt: turns.messageTakenAt,
    messageWaiting: () => (state.pendingMessageCount ?? 0) > 0 || turns.holdsDispatch
  }
}
