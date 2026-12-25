import type { IterationPhase } from '../../shared/fork-loops/loop-types'
import {
  awaitLaunchedAgent,
  errorMessage,
  relaunchLoopAgent,
  type LaunchedAgentArgs
} from './loop-agent-session'
import type { LoopPatch, StoredLoop } from './loop-database'
import type { IterationContext, PaneRef } from './loop-driver-types'
import type { HandoffHeld } from './loop-iteration-handoff'
import type { IterationOutcome } from './loop-iteration-prompt'

type IterationPane =
  | { kind: 'ready'; pane: PaneRef }
  | { kind: 'held'; held: HandoffHeld }
  | { kind: 'ended'; outcome: IterationOutcome; failure?: string }

/**
 * The pane an attempt's prompt goes to: the loop's own, or a new one when that is gone or may not be
 * used again. A just-launched agent is ready once it shows its composer.
 */
export async function openIterationPane(args: {
  ctx: IterationContext
  /** The loop's own pane while it is live. */
  pane: PaneRef | null
  mustReplace: boolean
  isStarting: boolean
  watch: Omit<LaunchedAgentArgs, 'pane' | 'agent'>
  commit(patch: LoopPatch, phase: IterationPhase): StoredLoop
  /** Runs with the new pane saved on the loop and nothing sent to it. An answer keeps it unused. */
  onReplaced(closeError: string | null): HandoffHeld | null
}): Promise<IterationPane> {
  const { ctx, mustReplace, isStarting, watch, commit, onReplaced } = args
  let { pane } = args
  let isNew = isStarting
  if (!pane || mustReplace) {
    commit({}, 'relaunching')
    try {
      const launched = await relaunchLoopAgent(watch.runtime, ctx.loop, pane)
      ctx.loop = commit(
        { tabId: launched.tabId, paneKey: launched.paneKey, ptyId: launched.ptyId },
        'sending'
      )
      pane = { handle: launched.handle, ptyId: launched.ptyId }
      ctx.error = launched.closeError
      isNew = true
      const held = onReplaced(launched.closeError)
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
    const readiness = await awaitLaunchedAgent({ ...watch, pane, agent: ctx.loop.agent })
    if (readiness !== 'ready') {
      const kind = readiness === 'aborted' ? 'aborted' : 'crashed'
      return { kind: 'ended', outcome: { kind, exitCode: null } }
    }
  }
  return { kind: 'ready', pane }
}
