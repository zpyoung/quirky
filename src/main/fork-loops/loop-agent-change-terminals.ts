import type { LoopAgentChangePorts } from './loop-agent-change'
import { launchLoopAgent } from './loop-agent-launch'
import {
  awaitLaunchedAgent,
  errorMessage,
  resolvePane,
  type LaunchedAgentArgs
} from './loop-agent-session'
import type { LoopSessionPane } from './loop-agent-sessions'
import type { LoopDriverDeps, PaneRef } from './loop-driver-types'
import { isUserTyping, readAgentActivity } from './loop-pane-activity'
import { stopAgentProcess } from './loop-turn-limit'

type TerminalDeps = Pick<LoopDriverDeps, 'runtime' | 'inputAttribution' | 'sleep' | 'pollMs'> & {
  now(): number
  /** What the loop shows while the new agent starts, and the active time it may take. */
  watch(): Pick<
    LaunchedAgentArgs,
    'onBlocked' | 'onUnblocked' | 'onPhase' | 'onHoldStart' | 'onHoldEnd' | 'timeoutMs'
  >
}

/** The terminals of a real loop, as a change of its agent needs them. */
export function createAgentChangeTerminals(deps: TerminalDeps): LoopAgentChangePorts {
  const { runtime, inputAttribution, sleep, pollMs, now, watch } = deps

  const verdictOn = (ptyId: string): 'live' | 'exited' | 'unverifiable' | null => {
    try {
      return runtime.getPtyLivenessVerdict?.(ptyId)?.status ?? null
    } catch {
      return null
    }
  }
  /** Also names a terminal whose process has ended, so its tab can still be closed. */
  const refOf = ({ paneKey, ptyId }: LoopSessionPane): PaneRef | null => {
    if (!paneKey || !ptyId) {
      return null
    }
    const live = resolvePane(runtime, paneKey)
    if (live) {
      // the pane may have a new terminal by now, which isn't the loop's to close
      return live.ptyId === ptyId ? live : null
    }
    try {
      const handle = runtime.getTerminalHandleForPaneKey?.(paneKey)
      return handle ? { handle, ptyId } : null
    } catch (error) {
      console.warn('[loops] could not find the terminal of an agent:', errorMessage(error))
      return null
    }
  }
  const isLive = (pane: LoopSessionPane): boolean => {
    const ref = resolvePane(runtime, pane.paneKey)
    return ref !== null && ref.ptyId === pane.ptyId && verdictOn(ref.ptyId) !== 'exited'
  }
  const isInUse = ({ paneKey }: LoopSessionPane): boolean =>
    isUserTyping({ runtime, inputAttribution }, paneKey) ||
    readAgentActivity({ runtime, inputAttribution }, paneKey) !== 'idle'

  const stop: LoopAgentChangePorts['stop'] = async (pane) => {
    // an agent that never got a terminal can't be running
    if (!pane.ptyId || verdictOn(pane.ptyId) === 'exited') {
      return 'gone'
    }
    const ref = refOf(pane)
    if (ref && (await stopAgentProcess(runtime, ref, sleep))) {
      return 'gone'
    }
    const verdict = verdictOn(pane.ptyId)
    return verdict === 'exited' ? 'gone' : verdict === 'live' ? 'running' : 'unknown'
  }

  return {
    launch: (loop) => launchLoopAgent(runtime, loop),
    awaitReady: async (loop, pane, signal) => {
      const ref = refOf(pane)
      return ref === null
        ? 'crashed'
        : awaitLaunchedAgent({
            ...watch(),
            runtime,
            agent: loop.agent,
            pane: ref,
            signal,
            now,
            ...(sleep ? { sleep } : {}),
            ...(pollMs === undefined ? {} : { pollMs })
          })
    },
    isInUse,
    isLive,
    stop,
    closeUnused: async (pane) => {
      if (!pane.ptyId) {
        return true
      }
      if (!isLive(pane)) {
        // a terminal nobody has heard of since a restart counts as gone, a tracked one doesn't
        const verdict = verdictOn(pane.ptyId)
        return verdict === null || verdict === 'exited'
      }
      const wasTypedIn = inputAttribution.userInputSince?.(pane.ptyId, 0) ?? false
      // typing is forgotten in a restart, but the loop never gave this agent a prompt itself
      const hadPrompt = pane.paneKey
        ? (runtime.getAgentStatusRowsForPane?.(pane.paneKey).some(({ prompt }) => prompt) ?? false)
        : false
      return !wasTypedIn && !hadPrompt && !isInUse(pane) && (await stop(pane)) === 'gone'
    }
  }
}
