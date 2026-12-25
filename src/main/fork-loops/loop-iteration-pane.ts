import type { IterationPhase } from '../../shared/fork-loops/loop-types'
import {
  awaitLaunchedAgent,
  errorMessage,
  relaunchLoopAgent,
  resolvePane,
  type LaunchedAgentArgs
} from './loop-agent-session'
import type { LoopPatch, StoredLoop } from './loop-database'
import type { IterationContext, PaneRef } from './loop-driver-types'
import type { IterationOutcome } from './loop-iteration-prompt'

type IterationPane =
  | { kind: 'ready'; pane: PaneRef }
  | { kind: 'ended'; outcome: IterationOutcome; failure?: string }

/**
 * The pane an attempt's prompt goes to: the loop's own, or a new one when that is gone or may not be
 * used again. A just-launched agent is ready once it shows its composer.
 */
export async function openIterationPane(args: {
  ctx: IterationContext
  mustReplace: boolean
  isStarting: boolean
  watch: Omit<LaunchedAgentArgs, 'pane' | 'agent'>
  commit(patch: LoopPatch, phase: IterationPhase): StoredLoop
  onReplaced(): void
}): Promise<IterationPane> {
  const { ctx, mustReplace, isStarting, watch, commit, onReplaced } = args
  let pane = resolvePane(watch.runtime, ctx.loop.paneKey)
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
      onReplaced()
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
