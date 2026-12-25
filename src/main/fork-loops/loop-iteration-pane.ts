import type { IterationPhase } from '../../shared/fork-loops/loop-types'
import {
  awaitLaunchedAgent,
  errorMessage,
  relaunchLoopAgent,
  type LaunchedAgentArgs
} from './loop-agent-session'
import { workingLoop } from './loop-agent-sessions'
import type { LoopPatch, StoredLoop } from './loop-database'
import type { IterationContext, LoopDriverDeps, PaneRef } from './loop-driver-types'
import type { HandoffHeld } from './loop-iteration-handoff'
import type { IterationOutcome } from './loop-iteration-prompt'

type IterationPane =
  | { kind: 'ready'; pane: PaneRef }
  | { kind: 'held'; held: HandoffHeld }
  | { kind: 'ended'; outcome: IterationOutcome; failure?: string }

/**
 * Opens the pane its caller chose for an attempt's prompt: `pane`, or a new one when that is gone or
 * `mustReplace` says so. A just-launched agent is ready once it shows its composer.
 */
export async function openIterationPane(args: {
  ctx: IterationContext
  /** Who works on a loop with an agent plan. */
  agents: LoopDriverDeps['agents']
  pane: PaneRef | null
  mustReplace: boolean
  isStarting: boolean
  watch: Omit<LaunchedAgentArgs, 'pane' | 'agent'>
  commit(patch: LoopPatch, phase: IterationPhase): StoredLoop
  /** Runs once the new pane is saved on the loop. What it returns keeps the pane from being used. */
  onReplaced(launched: {
    paneKey: string
    replaced: string | null
    closeError: string | null
  }): HandoffHeld | null
}): Promise<IterationPane> {
  const { ctx, agents, mustReplace, isStarting, watch, commit, onReplaced } = args
  let { pane } = args
  let isNew = isStarting
  if (!pane || mustReplace) {
    const replaced = ctx.loop.paneKey
    commit({}, 'relaunching')
    try {
      const launched = await relaunchLoopAgent(watch.runtime, workingLoop(ctx.loop, agents), pane)
      const { tabId, paneKey, ptyId, closeError } = launched
      ctx.loop = commit({ tabId, paneKey, ptyId }, 'sending')
      pane = { handle: launched.handle, ptyId }
      ctx.error = closeError
      isNew = true
      const held = onReplaced({ paneKey, replaced, closeError })
      if (held) {
        return { kind: 'held', held }
      }
    } catch (error) {
      return {
        kind: 'ended',
        outcome: { kind: 'crashed', exitCode: null },
        failure: errorMessage(error)
      }
    }
  }
  if (isNew) {
    const { agent } = workingLoop(ctx.loop, agents)
    const readiness = await awaitLaunchedAgent({ ...watch, pane, agent })
    if (readiness !== 'ready') {
      const kind = readiness === 'aborted' ? 'aborted' : 'crashed'
      return { kind: 'ended', outcome: { kind, exitCode: null } }
    }
  }
  return { kind: 'ready', pane }
}
