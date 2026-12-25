import type { RpcContext } from '../runtime/rpc/core'
import type { RpcCallerIdentity } from '../runtime/rpc/rpc-caller-identity'
import { isEquivalentPaneKey } from '../runtime/orchestration/db/pane-key-match'
import type { LoopAgentPane } from './loop-adaptive-columns'
import type { StoredLoop } from './loop-database'
import type { LoopDriverRuntime } from './loop-driver-types'

/** Who asked for a change. The pane is the caller's own claim, so it's only ever held against it. */
export type LoopCaller = {
  kind: RpcCallerIdentity['kind'] | 'unknown'
  paneKey: string | null
  terminalHandle: string | null
}

export function loopCallerOf(
  context: Pick<RpcContext, 'caller' | 'orchestrationCompatibilityEvidence'>
): LoopCaller {
  const evidence = context.orchestrationCompatibilityEvidence
  return {
    kind: context.caller?.kind ?? 'unknown',
    paneKey: evidence?.paneKey ?? null,
    terminalHandle: evidence?.terminalHandle ?? null
  }
}

/**
 * Whether the call came from a terminal the loop runs or ever ran its agent in, where only its
 * agents work. A replaced agent and the workers of its races are its agents too. False proves
 * nothing: a process can drop the environment that names its pane.
 */
export function isLoopsOwnAgent(
  caller: LoopCaller,
  loop: LoopAgentPane & Pick<StoredLoop, 'agentPanes'>,
  runtime: Pick<LoopDriverRuntime, 'getTerminalPtyIdForHandle' | 'getTerminalHandleForPaneKey'>,
  raceWorkers: readonly LoopAgentPane[] = []
): boolean {
  const { paneKey, terminalHandle } = caller
  const own = [loop, ...loop.agentPanes, ...raceWorkers]
  if (paneKey && own.some((pane) => pane.paneKey && isEquivalentPaneKey(paneKey, pane.paneKey))) {
    return true
  }
  if (!terminalHandle) {
    return false
  }
  const answer = <T>(ask: () => T): T | null => {
    try {
      return ask()
    } catch {
      return null
    }
  }
  const callerPty = answer(() => runtime.getTerminalPtyIdForHandle?.(terminalHandle))
  return own.some(
    ({ ptyId, paneKey: ownPane }) =>
      (ptyId !== null && ptyId === callerPty) ||
      (ownPane !== null &&
        answer(() => runtime.getTerminalHandleForPaneKey?.(ownPane)) === terminalHandle)
  )
}
