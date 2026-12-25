import type { RpcContext } from '../runtime/rpc/core'
import type { RpcCallerIdentity } from '../runtime/rpc/rpc-caller-identity'
import { isEquivalentPaneKey } from '../runtime/orchestration/db/pane-key-match'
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

/** Where an agent of the loop runs: its own turn, or one worker of a race. */
export type LoopAgentPane = Pick<StoredLoop, 'paneKey' | 'ptyId'>

/**
 * Whether the call came from the loop's own terminal, where only its agent runs. False proves
 * nothing: a process can drop the environment that names its pane.
 */
export function isLoopsOwnAgent(
  caller: LoopCaller,
  loop: LoopAgentPane,
  runtime: Pick<LoopDriverRuntime, 'getTerminalPtyIdForHandle' | 'getTerminalHandleForPaneKey'>
): boolean {
  const { paneKey, terminalHandle } = caller
  if (paneKey && loop.paneKey && isEquivalentPaneKey(paneKey, loop.paneKey)) {
    return true
  }
  if (!terminalHandle) {
    return false
  }
  try {
    return (
      (loop.paneKey !== null &&
        runtime.getTerminalHandleForPaneKey?.(loop.paneKey) === terminalHandle) ||
      (loop.ptyId !== null && runtime.getTerminalPtyIdForHandle?.(terminalHandle) === loop.ptyId)
    )
  } catch {
    return false
  }
}
