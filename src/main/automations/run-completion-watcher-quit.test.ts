import { describe, expect, it, vi } from 'vitest'
import type { AutomationDispatchResult, AutomationRun } from '../../shared/automations-types'
import { AutomationRunCompletionWatcher } from './run-completion-watcher'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watcher reads only these run fields.
const run = {
  id: 'run-1',
  automationId: 'auto-1',
  status: 'dispatched',
  workspaceId: 'ws-1',
  terminalSessionId: 'tab-1',
  terminalPaneKey: 'tab-1:1',
  terminalPtyId: 'pty-1'
} as AutomationRun

/** A watched run whose terminal wait breaks, as when the window graph closes for a quit. */
async function breakWatchedRun(isHostQuitting: () => boolean): Promise<AutomationDispatchResult[]> {
  const results: AutomationDispatchResult[] = []
  const watcher = new AutomationRunCompletionWatcher({
    observer: {
      resolveRunTerminal: () => 'term-1',
      observeCompletion: async () => {
        throw new Error('runtime_unavailable')
      }
    },
    readRun: () => run,
    markDispatchResult: async (result) => {
      results.push(result)
    },
    isHostQuitting
  })
  watcher.watch(run)
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  return results
}

// Why: a quit or update install broke the wait, so the run stays dispatched for startup to re-judge (#47795).
describe('a watched run whose terminal wait breaks', () => {
  it('stays dispatched when the host is quitting', async () => {
    expect(await breakWatchedRun(() => true)).toEqual([])
  })

  it('reads the quit that lands in the same task as the broken wait', async () => {
    let quitting = false
    const results = breakWatchedRun(() => quitting)
    quitting = true
    expect(await results).toEqual([])
  })

  it('fails the run when nothing is quitting', async () => {
    const isHostQuitting = vi.fn(() => false)
    expect(await breakWatchedRun(isHostQuitting)).toEqual([
      expect.objectContaining({ runId: 'run-1', status: 'dispatch_failed' })
    ])
    expect(isHostQuitting).toHaveBeenCalled()
  })
})
