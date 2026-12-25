import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CheckOutcome, NeedsYouReason } from '../../shared/fork-loops/loop-types'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  PASS,
  type Harness
} from './loop-driver.test-support'
import type { IterationSettlement } from './iteration-observer'
import { buildLoopNotification } from './loop-notify'

afterEach(closeHarnessDatabases)

function settled(h: Harness): IterationSettlement {
  return { kind: 'settled', settledAt: h.state.clock }
}

describe('LoopDriver until-done run', () => {
  it('fails two checks, passes the third, and completes with one change per transition', async () => {
    const h = createHarness({ checks: [FAIL, FAIL, PASS] })

    await h.run()

    const row = h.row()
    expect(row.state).toBe('completed')
    expect(row.iterationsCompleted).toBe(3)
    expect(h.store.listIterations('loop-1').map((it) => it.endReason)).toEqual([
      'settled',
      'settled',
      'settled'
    ])
    expect(h.changes.filter((change) => change.startsWith('completed'))).toHaveLength(1)
    h.changes.forEach((change, index) => {
      expect(change).not.toBe(h.changes[index - 1])
    })
  })

  it('carries the failed check output into the next prompt and the preamble into a fresh session', async () => {
    const h = createHarness({ checks: [FAIL, PASS] })

    await h.run()

    expect(h.prompts).toHaveLength(2)
    expect(h.prompts[0]?.prompt).toContain('LOOP_DONE')
    expect(h.prompts[1]?.prompt).toContain('The previous check failed')
    expect(h.prompts[1]?.prompt).toContain('expected 2 got 3')
    expect(h.prompts[1]?.prompt).toContain('LOOP_DONE')
  })

  it('reuses the launched pane for the first iteration and relaunches for the next fresh one', async () => {
    const h = createHarness({ checks: [FAIL, PASS] })

    await h.run()

    expect(h.runtime.launchAgentTerminal).toHaveBeenCalledTimes(1)
    expect(h.prompts.map((p) => p.handle)).toEqual(['term-0', 'term-1'])
    expect(h.runtime.closeTerminalTab).toHaveBeenCalledWith('term-0')
    expect(h.row().paneKey).toBe('tab-1:leaf-1')
  })

  it.each(['continue', 'fresh'] as const)(
    'briefs the agent again after a prompt that may not have arrived, under %s',
    async (sessionPolicy) => {
      const h = createHarness({ config: { sessionPolicy }, checks: [PASS] })
      const briefed: { handle: string; preamble: boolean }[] = []
      const send = h.runtime.sendTerminalAgentPrompt.getMockImplementation()
      h.runtime.sendTerminalAgentPrompt.mockImplementation(async (handle, prompt, options) => {
        briefed.push({ handle, preamble: prompt.includes('automated loop') })
        if (briefed.length === 1) {
          await options.beforeWrite?.('pty')
          throw new Error('terminal_handle_stale')
        }
        return send?.(handle, prompt, options) ?? {}
      })
      await h.run()
      expect(h.row().pauseReason).toBe('unverifiable')

      h.store.updateLoop('loop-1', { state: 'running', pauseReason: null, pauseDetail: null })
      h.driver.resume()
      await h.driver.whenIdle()
      expect(briefed).toEqual([
        { handle: 'term-0', preamble: true },
        { handle: sessionPolicy === 'fresh' ? 'term-1' : 'term-0', preamble: true }
      ])
    }
  )

  it('keeps one session and sends the preamble once when the policy is continue', async () => {
    const h = createHarness({ config: { sessionPolicy: 'continue' }, checks: [FAIL, PASS] })

    await h.run()

    expect(h.runtime.launchAgentTerminal).not.toHaveBeenCalled()
    expect(h.prompts[0]?.prompt).toContain('LOOP_DONE')
    expect(h.prompts[1]?.prompt).not.toContain('automated loop')
  })

  it('persists the evidence of each iteration', async () => {
    const h = createHarness({ checks: [PASS] })

    await h.run()

    const [iteration] = h.store.listIterations('loop-1')
    expect(iteration?.check?.pass).toBe(true)
    expect(iteration?.diff).toEqual({ added: 3, removed: 1, files: ['src/app.ts'] })
    expect(iteration?.treeBefore).not.toBeNull()
    expect(iteration?.treeAfter).not.toBeNull()
    expect(iteration?.outputTail).toBe('agent output')
    expect(iteration?.promptSent).toContain('fix the failing tests')
  })
})

describe('LoopDriver holds and stops', () => {
  it('finishes the running iteration and then pauses for a user pause', async () => {
    const h = createHarness({ checks: [FAIL, PASS] })
    h.steps.push(async () => {
      h.driver.requestPause()
      return settled(h)
    })

    await h.run()

    const row = h.row()
    expect(row.state).toBe('paused')
    expect(row.pauseReason).toBe('user')
    expect(row.iterationsCompleted).toBe(1)
    expect(h.prompts).toHaveLength(1)
    expect(h.store.listIterations('loop-1')[0]?.endReason).toBe('settled')
  })

  it('aborts the observer on stop now and ends stopped, never paused', async () => {
    const h = createHarness({})
    let sawAbort = false
    h.steps.push(
      (args) =>
        new Promise((resolve) => {
          args.signal.addEventListener('abort', () => {
            sawAbort = true
            resolve({ kind: 'aborted' })
          })
          h.driver.requestStop('now')
        })
    )

    await h.run()

    const row = h.row()
    expect(sawAbort).toBe(true)
    expect(row.state).toBe('stopped')
    expect(row.pauseReason).toBeNull()
    expect(h.store.listIterations('loop-1')[0]?.endReason).toBe('stopped')
    expect(h.changes.some((change) => change.startsWith('paused'))).toBe(false)
  })

  it('aborts a running check on stop now and ends stopped without counting a pass', async () => {
    const h = createHarness({})
    let checkSignal: AbortSignal | undefined
    h.tools.runCheck.mockImplementationOnce(
      (_config, _target, signal) =>
        new Promise<CheckOutcome>((resolve) => {
          checkSignal = signal
          signal?.addEventListener('abort', () =>
            resolve({ ...FAIL, ran: false, error: 'aborted' })
          )
          h.driver.requestStop('now')
        })
    )

    await h.run()

    const [iteration] = h.store.listIterations('loop-1')
    expect(checkSignal?.aborted).toBe(true)
    expect(iteration?.endReason).toBe('stopped')
    expect(iteration?.check?.pass).toBe(false)
    expect(h.row().state).toBe('stopped')
    expect(h.row().iterationsCompleted).toBe(0)
  })

  it('aborts a running evaluator on stop now', async () => {
    const h = createHarness({ config: { done: { evaluator: { condition: 'good' } } } })
    let evaluatorSignal: AbortSignal | undefined
    h.tools.evaluate.mockImplementationOnce(
      (args) =>
        new Promise((resolve) => {
          evaluatorSignal = args.signal
          args.signal?.addEventListener('abort', () =>
            resolve({ verdict: 'not-met', reason: 'evaluator-aborted' })
          )
          h.driver.requestStop('now')
        })
    )

    await h.run()

    expect(evaluatorSignal?.aborted).toBe(true)
    expect(h.store.listIterations('loop-1')[0]?.endReason).toBe('stopped')
    expect(h.row().state).toBe('stopped')
  })

  it('interrupts the agent turn before persisting stopped on stop now', async () => {
    const h = createHarness({})
    let stateAtInterrupt: string | undefined
    h.runtime.sendTerminal.mockImplementationOnce(async () => {
      stateAtInterrupt = h.row().state
      return {}
    })
    h.steps.push(
      (args) =>
        new Promise((resolve) => {
          args.signal.addEventListener('abort', () => resolve({ kind: 'aborted' }))
          h.driver.requestStop('now')
        })
    )

    await h.run()

    expect(h.runtime.sendTerminal).toHaveBeenCalledTimes(1)
    expect(h.runtime.sendTerminal).toHaveBeenCalledWith(
      'term-0',
      { interrupt: true },
      expect.objectContaining({ inputKind: 'driving' })
    )
    expect(stateAtInterrupt).toBe('running')
    expect(h.row().state).toBe('stopped')
  })

  it('records the interrupt write so it is not read as user input', async () => {
    const h = createHarness({})
    h.steps.push(
      (args) =>
        new Promise((resolve) => {
          args.signal.addEventListener('abort', () => resolve({ kind: 'aborted' }))
          h.driver.requestStop('now')
        })
    )

    await h.run()

    expect(h.noteLoopWrite).toHaveBeenCalledWith('pty', expect.any(Number))
  })

  it('stops anyway and records the error when the interrupt fails', async () => {
    const h = createHarness({})
    h.runtime.sendTerminal.mockRejectedValueOnce(new Error('terminal_not_writable'))
    h.steps.push(
      (args) =>
        new Promise((resolve) => {
          args.signal.addEventListener('abort', () => resolve({ kind: 'aborted' }))
          h.driver.requestStop('now')
        })
    )

    await h.run()

    const [iteration] = h.store.listIterations('loop-1')
    expect(h.row().state).toBe('stopped')
    expect(iteration?.endReason).toBe('stopped')
    expect(iteration?.error).toContain('terminal_not_writable')
  })

  it('does not interrupt the agent for a stop after iteration', async () => {
    const h = createHarness({})
    h.steps.push(async () => {
      h.driver.requestStop('after-iteration')
      return settled(h)
    })

    await h.run()

    expect(h.runtime.sendTerminal).not.toHaveBeenCalled()
  })

  it('ends stopped after the iteration for a stop after iteration', async () => {
    const h = createHarness({})
    h.steps.push(async () => {
      h.driver.requestStop('after-iteration')
      return settled(h)
    })

    await h.run()

    expect(h.row().state).toBe('stopped')
    expect(h.row().iterationsCompleted).toBe(1)
    expect(h.prompts).toHaveLength(1)
  })

  it('does not send over the user while they are typing', async () => {
    const h = createHarness({})
    h.typing.busy = 3

    await h.run()

    expect(h.prompts).toHaveLength(1)
    expect(h.state.clock).toBeGreaterThanOrEqual(1_000_000 + 30)
  })

  it('waits for typing that starts after the decision and re-snapshots before sending', async () => {
    const h = createHarness({})
    h.tools.snapshotTree.mockImplementationOnce(async () => {
      h.typing.busy = 2
      return { treeId: 'tree-stale', headSha: 'head' }
    })

    await h.run()

    expect(h.prompts).toHaveLength(1)
    expect(h.tools.snapshotTree).toHaveBeenCalledTimes(3)
    expect(h.store.listIterations('loop-1')[0]?.treeBefore).not.toBe('tree-stale')
  })

  it('does not send over an agent that became busy after the decision', async () => {
    const h = createHarness({})
    let reads = 0
    Object.assign(h.runtime, {
      getAgentStatusRowsForPane: () => {
        reads += 1
        return reads === 2 ? [{ state: 'working' }] : []
      }
    })

    await h.run()

    expect(h.prompts).toHaveLength(1)
    expect(h.tools.snapshotTree).toHaveBeenCalledTimes(3)
  })

  it('ends stopped without sending when stop now arrives while waiting for the user', async () => {
    const h = createHarness({})
    h.tools.snapshotTree.mockImplementationOnce(async () => {
      h.typing.busy = 1_000_000
      h.driver.requestStop('now')
      return { treeId: 'tree-1', headSha: 'head' }
    })

    await h.run()

    expect(h.prompts).toHaveLength(0)
    expect(h.row().state).toBe('stopped')
    expect(h.store.listIterations('loop-1')[0]?.endReason).toBe('stopped')
  })

  it('vetoes the write when the user types after the idle check and sends once they are idle', async () => {
    const h = createHarness({})
    h.store.addSteerNote('loop-1', 'prefer small diffs')
    h.userInputSince.mockImplementationOnce(() => {
      h.typing.busy = 2
      return true
    })

    await h.run()

    expect(h.userInputSince).toHaveBeenCalledWith('pty', 1_000_000)
    expect(h.runtime.sendTerminalAgentPrompt).toHaveBeenCalledTimes(2)
    expect(h.prompts).toHaveLength(1)
    expect(h.prompts[0]?.prompt).toContain('prefer small diffs')
    // the sent attempt opens and closes one window; the vetoed one notes nothing
    expect(h.noteLoopWrite).toHaveBeenCalledTimes(2)
    expect(h.store.listIterations('loop-1').map((it) => [it.attempt, it.endReason])).toEqual([
      [0, 'settled']
    ])
    expect(h.changes).toContain('running|waiting|0')
  })

  it('does not retry a vetoed write when stop now arrives meanwhile', async () => {
    const h = createHarness({})
    h.userInputSince.mockImplementationOnce(() => {
      h.driver.requestStop('now')
      return true
    })

    await h.run()

    expect(h.prompts).toHaveLength(0)
    expect(h.runtime.sendTerminalAgentPrompt).toHaveBeenCalledTimes(1)
    expect(h.row().state).toBe('stopped')
    expect(h.store.listIterations('loop-1')[0]?.promptSent).toBe('')
  })

  it('clears the pause when resumed and judges the next iteration afresh', async () => {
    const h = createHarness({ config: { askBeforeNext: true, done: {} } })

    await h.run()
    expect(h.row().pauseReason).toBe('ask-before-next')
    h.store.updateLoop('loop-1', { state: 'running', pauseReason: null })
    h.driver.resume()
    await h.driver.whenIdle()

    expect(h.prompts).toHaveLength(2)
    expect(h.row().pauseReason).toBe('ask-before-next')
  })
})

describe('LoopDriver steer notes and queue', () => {
  it('sends a steer note once', async () => {
    const h = createHarness({ checks: [FAIL, PASS] })
    h.store.addSteerNote('loop-1', 'prefer small diffs')

    await h.run()

    expect(h.prompts[0]?.prompt).toContain('prefer small diffs')
    expect(h.prompts[1]?.prompt).not.toContain('prefer small diffs')
  })

  it('keeps a steer note pending when the prompt write fails so the retry carries it', async () => {
    const h = createHarness({})
    h.store.addSteerNote('loop-1', 'prefer small diffs')
    h.runtime.sendTerminalAgentPrompt.mockRejectedValueOnce(new Error('write failed'))

    await h.run()

    expect(h.prompts).toHaveLength(1)
    expect(h.prompts[0]?.prompt).toContain('prefer small diffs')
    expect(h.store.takePendingSteerNotes('loop-1', 99)).toEqual([])
  })

  it('consumes queue items in order and completes when none is left', async () => {
    const h = createHarness({
      config: { promptSource: { kind: 'queue', repeatQueue: false }, done: {} },
      loop: { preset: 'queue' },
      queue: ['first task', 'second task', 'third task']
    })

    await h.run()

    expect(h.prompts.map((p) => /(first|second|third) task/.exec(p.prompt)?.[0])).toEqual([
      'first task',
      'second task',
      'third task'
    ])
    expect(h.row().state).toBe('completed')
    expect(h.store.listQueue('loop-1').every((item) => item.state === 'done')).toBe(true)
  })

  it.each([
    {
      marker: 'LOOP_DECIDE: A or B?',
      reason: 'agent-decide',
      queue: ['first task', 'second task']
    },
    { marker: 'LOOP_BLOCKED: no API key', reason: 'agent-blocked', queue: ['first task'] }
  ])(
    'sends an item again with the answer after "$marker" with $queue.length queued',
    async ({ marker, reason, queue }) => {
      const h = createHarness({
        config: { promptSource: { kind: 'queue', repeatQueue: false }, done: {} },
        loop: { preset: 'queue' },
        queue
      })
      h.steps.push(() => ({
        kind: 'settled',
        settledAt: h.state.clock,
        lastAssistantMessage: marker
      }))

      await h.run()

      expect(h.row()).toMatchObject({ state: 'paused', pauseReason: reason })
      expect(h.store.listQueue('loop-1')[0]?.state).toBe('pending')

      h.store.addSteerNote('loop-1', 'here is the answer')
      h.store.updateLoop('loop-1', { state: 'running', pauseReason: null, pauseDetail: null })
      h.driver.resume()
      await h.driver.whenIdle()

      const resent = h.prompts.slice(1).map(({ prompt }) => prompt)
      expect(resent.map((prompt) => /(first|second) task/.exec(prompt)?.[0])).toEqual(queue)
      expect(resent[0]).toContain('here is the answer')
      expect(h.row().state).toBe('completed')
      expect(h.store.listQueue('loop-1').every((item) => item.state === 'done')).toBe(true)
    }
  )
})

describe('LoopDriver queue claim', () => {
  it('locks the selected item before setup awaits so it cannot be removed mid-setup', async () => {
    const h = createHarness({
      config: { promptSource: { kind: 'queue', repeatQueue: false }, done: {} },
      loop: { preset: 'queue' },
      queue: ['first task']
    })
    const [item] = h.store.listQueue('loop-1')
    let removal: unknown = null
    h.tools.snapshotTree.mockImplementationOnce(async () => {
      try {
        h.store.applyQueueOp('loop-1', { op: 'remove', id: item?.id ?? '' })
      } catch (error) {
        removal = error
      }
      return { treeId: 'tree-1', headSha: 'head' }
    })

    await h.run()

    expect(removal).toMatchObject({ code: 'loop_invalid_transition' })
    expect(h.prompts[0]?.prompt).toContain('first task')
  })

  it('skips an attempt whose selected item is gone at claim time and lets the next decision pick again', async () => {
    const h = createHarness({
      config: { promptSource: { kind: 'queue', repeatQueue: false }, done: {} },
      loop: { preset: 'queue' },
      queue: ['first task']
    })
    const real = h.store.listQueue.bind(h.store)
    let calls = 0
    vi.spyOn(h.store, 'listQueue').mockImplementation((loopId) => {
      calls += 1
      return calls === 2 ? [] : real(loopId)
    })

    await h.run()

    expect(h.prompts).toHaveLength(1)
    expect(h.prompts[0]?.prompt).toContain('first task')
    expect(h.store.listIterations('loop-1').map((it) => [it.n, it.attempt])).toEqual([[1, 0]])
    expect(h.row().iterationsCompleted).toBe(1)
  })
})

describe('LoopDriver detached and relaunch', () => {
  it('relaunches a detached loop in the background with a fresh session', async () => {
    const h = createHarness({
      config: { sessionPolicy: 'continue' },
      loop: { detached: true }
    })
    h.runtime.getTerminalHandleForPaneKey = () => null

    await h.run()

    expect(h.runtime.launchAgentTerminal).not.toHaveBeenCalled()
    expect(h.runtime.createTerminal).toHaveBeenCalledTimes(1)
    const [selector, options] = h.runtime.createTerminal.mock.calls[0] ?? []
    expect(selector).toBe('id:wt-1')
    expect(options).toMatchObject({ startupAgent: 'claude', title: 'Fix tests' })
    expect(options).not.toHaveProperty('rendererBacked')
    expect(h.runtime.closeTerminalTab).not.toHaveBeenCalled()
    expect(h.prompts).toHaveLength(1)
    expect(h.prompts[0]?.handle).toBe('term-1')
    expect(h.prompts[0]?.prompt).toContain('LOOP_DONE')
    expect(h.row().detached).toBe(true)
    expect(h.row().paneKey).toBe('tab-1:leaf-1')
  })

  it('waits for a reopen in flight and then uses its pane instead of relaunching', async () => {
    const h = createHarness({
      config: { sessionPolicy: 'fresh' },
      loop: { detached: true }
    })
    h.runtime.getTerminalHandleForPaneKey = (paneKey) =>
      paneKey === 'tab-a:leaf-a' ? 'term-adopted' : null
    h.runtime.getTerminalPtyIdForHandle = (handle) => (handle === 'term-adopted' ? 'pty-a' : null)
    let release: () => void = () => undefined
    const adopted = h.driver.reopenPane(
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            h.store.updateLoop('loop-1', {
              tabId: 'tab-a',
              paneKey: 'tab-a:leaf-a',
              ptyId: 'pty-a'
            })
            resolve()
          }
        })
    )
    expect(await h.driver.reopenPane(async () => undefined)).toBe(false)

    h.driver.start()
    release()
    await adopted
    await h.driver.whenIdle()

    expect(h.runtime.createTerminal).not.toHaveBeenCalled()
    expect(h.prompts.map((p) => p.handle)).toEqual(['term-adopted'])
    expect(h.prompts[0]?.prompt).toContain('LOOP_DONE')
  })

  it('starts nothing when the app quits while a tab is reopening', async () => {
    const h = createHarness({})
    let release: () => void = () => undefined
    const reopened = h.driver.reopenPane(() => new Promise<void>((resolve) => (release = resolve)))
    h.driver.start()
    await new Promise((resolve) => setImmediate(resolve))
    const quit = h.driver.shutdown()
    release()
    await Promise.all([reopened, quit])

    expect(h.prompts).toEqual([])
    expect(h.store.listIterations('loop-1')).toEqual([])
  })

  it('refuses reopenPane while an iteration is running', async () => {
    const h = createHarness({})
    let refused: boolean | undefined
    h.steps.push(async () => {
      refused = await h.driver.reopenPane(async () => undefined)
      return settled(h)
    })

    await h.run()

    expect(refused).toBe(false)
  })

  it('binds the new tab and records the close error when the old tab will not close', async () => {
    const h = createHarness({ checks: [FAIL, PASS] })
    h.runtime.closeTerminalTab.mockRejectedValueOnce(new Error('boom'))

    await h.run()

    const [first, second] = h.store.listIterations('loop-1')
    expect(second?.endReason).toBe('settled')
    expect(second?.error).toContain('previous tab did not close: boom')
    expect(first?.error).toBeNull()
    expect(h.row().paneKey).toBe('tab-1:leaf-1')
    expect(h.row().state).toBe('completed')
  })

  it('retries a crashed iteration once in a fresh session and then pauses', async () => {
    const h = createHarness({})
    h.steps.push({ kind: 'crashed', exitCode: 1 }, { kind: 'crashed', exitCode: 1 })

    await h.run()

    const rows = h.store.listIterations('loop-1')
    expect(rows.map((it) => [it.n, it.attempt, it.endReason])).toEqual([
      [1, 0, 'crashed'],
      [1, 1, 'crashed']
    ])
    expect(h.runtime.launchAgentTerminal).toHaveBeenCalledTimes(1)
    expect(h.row().state).toBe('paused')
    expect(h.row().pauseReason).toBe('crashed')
    expect(h.notifications.map((n) => n.event)).toEqual(['paused'])
  })

  it('treats a failed relaunch as a crash of the iteration', async () => {
    const h = createHarness({ config: { sessionPolicy: 'continue' } })
    h.runtime.getTerminalHandleForPaneKey = () => null
    h.runtime.launchAgentTerminal.mockRejectedValue(new Error('no window'))

    await h.run()

    const rows = h.store.listIterations('loop-1')
    expect(rows.map((it) => it.endReason)).toEqual(['crashed', 'crashed'])
    expect(rows[0]?.error).toBe('no window')
    expect(h.row().pauseReason).toBe('crashed')
    expect(h.prompts).toHaveLength(0)
  })
})

describe('LoopDriver resume after repeated crashes', () => {
  it('keeps both crash records and numbers the resumed attempt after them', async () => {
    const h = createHarness({})
    h.steps.push({ kind: 'crashed', exitCode: 1 }, { kind: 'crashed', exitCode: 1 })

    await h.run()
    expect(h.row().pauseReason).toBe('crashed')
    h.store.updateLoop('loop-1', { state: 'running', pauseReason: null })
    h.driver.resume()
    await h.driver.whenIdle()

    const rows = h.store.listIterations('loop-1')
    expect(rows.map((it) => [it.n, it.attempt, it.endReason])).toEqual([
      [1, 0, 'crashed'],
      [1, 1, 'crashed'],
      [1, 2, 'settled']
    ])
  })
})

describe('LoopDriver unverifiable hosts', () => {
  it('holds a launch that cannot be confirmed instead of spending the crash retry', async () => {
    const h = createHarness({ config: { sessionPolicy: 'continue' } })
    h.runtime.getTerminalHandleForPaneKey = () => null
    let waits = 0
    h.runtime.waitForTerminal = async (handle: string) => {
      waits += 1
      if (waits === 1) {
        throw new Error('ssh connection lost')
      }
      return {
        handle,
        condition: 'tui-idle' as const,
        satisfied: true,
        status: 'running' as const,
        exitCode: null
      }
    }
    h.liveness.push({ status: 'unverifiable', reason: 'ssh down' })

    await h.run()

    const rows = h.store.listIterations('loop-1')
    expect(rows.map((it) => [it.attempt, it.endReason])).toEqual([[0, 'settled']])
    expect(h.runtime.launchAgentTerminal).toHaveBeenCalledTimes(1)
    expect(h.row().state).toBe('completed')
  })

  it('holds without counting a crash and continues the same iteration when the pty is live', async () => {
    const h = createHarness({})
    h.steps.push({ kind: 'unverifiable' }, { kind: 'unverifiable' })

    await h.run()

    const rows = h.store.listIterations('loop-1')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.endReason).toBe('settled')
    expect(h.runtime.launchAgentTerminal).not.toHaveBeenCalled()
    expect(h.observeIteration).toHaveBeenCalledTimes(3)
    expect(h.row().state).toBe('completed')
  })

  it('publishes unverifiableSince and stops accruing active time while the host is unreachable', async () => {
    const h = createHarness({})
    h.steps.push({ kind: 'unverifiable' })
    const sinceDuringHold: (number | null)[] = []
    h.runtime.getPtyLivenessVerdict.mockImplementation((ptyId: string) => {
      sinceDuringHold.push(h.driver.unverifiableSince())
      return sinceDuringHold.length < 2
        ? { status: 'unverifiable', reason: 'ssh down' }
        : { status: 'live', ptyIds: [ptyId] }
    })

    await h.run()

    // the third probe is the between-iterations check, made after the hold ended
    expect(sinceDuringHold.slice(0, 2).every((since) => since !== null)).toBe(true)
    expect(h.heldSinces.some((since) => since !== null)).toBe(true)
    expect(h.driver.unverifiableSince()).toBeNull()
    expect(h.row().activeMs).toBe(h.state.clock - 1_000_000 - 20)
  })

  it('ends the iteration crashed, taking the single retry, when the pty exited meanwhile', async () => {
    const h = createHarness({})
    h.steps.push({ kind: 'unverifiable' })
    h.liveness.push({ status: 'unverifiable', reason: 'ssh down' }, { status: 'exited' })

    await h.run()

    const rows = h.store.listIterations('loop-1')
    expect(rows.map((it) => [it.attempt, it.endReason])).toEqual([
      [0, 'crashed'],
      [1, 'settled']
    ])
    expect(h.runtime.launchAgentTerminal).toHaveBeenCalledTimes(1)
  })
})

describe('LoopDriver connection between iterations', () => {
  it('holds while the host is unreachable after an iteration and resumes once it is live', async () => {
    const h = createHarness({ checks: [FAIL, PASS] })
    h.liveness.push(
      { status: 'unverifiable', reason: 'ssh down' },
      { status: 'unverifiable', reason: 'ssh down' }
    )

    await h.run()

    expect(h.heldSinces.some((since) => since !== null)).toBe(true)
    expect(h.driver.unverifiableSince()).toBeNull()
    expect(h.row().state).toBe('completed')
    expect(h.row().iterationsCompleted).toBe(2)
    expect(h.row().activeMs).toBe(h.state.clock - 1_000_000 - 20)
  })

  it('does not hold when the pty exited between iterations', async () => {
    const h = createHarness({ checks: [FAIL, PASS] })
    h.liveness.push({ status: 'exited' })

    await h.run()

    expect(h.heldSinces.every((since) => since === null)).toBe(true)
    expect(h.row().iterationsCompleted).toBe(2)
  })
})

describe('LoopDriver done configuration edits', () => {
  it('does not complete on a passing check that ran under the previous done configuration', async () => {
    const h = createHarness({ checks: [PASS, PASS] })
    h.steps.push(() => {
      const row = h.row()
      h.store.updateLoop('loop-1', {
        config: {
          ...row.config,
          done: { check: { command: 'pnpm lint', timeoutSeconds: 60, runWhen: 'every-iteration' } }
        }
      })
      return settled(h)
    })

    await h.run()

    expect(h.row().iterationsCompleted).toBe(2)
    expect(h.row().state).toBe('completed')
    expect(h.tools.runCheck).toHaveBeenCalledTimes(2)
    expect(h.tools.runCheck.mock.calls.map(([config]) => config.done.check?.command)).toEqual([
      'pnpm test',
      'pnpm lint'
    ])
  })
})

describe('LoopDriver checkpoint commits', () => {
  const checkpointing = { checkpointCommits: true }

  it('stages and commits a changed tree and records the commit', async () => {
    const h = createHarness({ config: checkpointing })

    await h.run()

    expect(h.gitCalls).toEqual([
      [
        'status',
        '--porcelain',
        '-z',
        '--no-renames',
        '--untracked-files=all',
        '--',
        ':(top,literal)src/app.ts'
      ],
      ['add', '-A', '--', ':(top,literal)src/app.ts'],
      ['commit', '--only', '-m', 'loop(Fix tests): iteration 1', '--', ':(top,literal)src/app.ts'],
      ['rev-parse', 'HEAD']
    ])
    expect(h.store.listIterations('loop-1')[0]?.checkpointCommit).toBe('abc123')
  })

  it('skips the commit when the iteration touched a protected path', async () => {
    const h = createHarness({
      config: { ...checkpointing, protectedPaths: ['src/**'] },
      checks: [FAIL],
      diffFiles: ['src/app.ts']
    })

    await h.run()

    expect(h.gitCalls.some((call) => call[0] === 'commit')).toBe(false)
    expect(h.store.listIterations('loop-1')[0]?.checkpointCommit).toBeNull()
    expect(h.row().pauseReason).toBe('protected-path')
  })

  it('records the error and keeps going when the commit fails', async () => {
    const h = createHarness({ config: checkpointing, commit: 'fail' })

    await h.run()

    const [iteration] = h.store.listIterations('loop-1')
    expect(iteration?.checkpointCommit).toBeNull()
    expect(iteration?.error).toContain('checkpoint commit failed')
    expect(h.row().state).toBe('completed')
  })

  it('never commits when checkpoint commits are off', async () => {
    const h = createHarness({})

    await h.run()

    expect(h.gitCalls).toEqual([])
  })
})

describe('LoopDriver skipped wall-clock ticks', () => {
  it('writes the ticks skipped during an iteration to the loop log', async () => {
    const h = createHarness({
      config: {
        pacing: { kind: 'interval', minutes: 1, anchor: 'wall-clock' },
        caps: { maxIterations: 1 },
        done: {}
      }
    })
    h.steps.push(async () => {
      h.state.clock += 150_000
      return settled(h)
    })

    await h.run()

    expect(h.row().skippedTicks).toBe(2)
    expect([...h.logFiles.values()].join('')).toContain('| skipped 2 ticks')
  })
})

describe('LoopDriver notifications and active time', () => {
  it('notifies on completion', async () => {
    const h = createHarness({})

    await h.run()

    expect(h.notifications.map((n) => n.event)).toEqual(['completed'])
  })

  it('notifies when the agent needs the user and excludes that time from active time', async () => {
    const h = createHarness({})
    h.steps.push(async (args) => {
      h.state.clock += 10_000
      args.onNeedsYou('permission' satisfies NeedsYouReason)
      expect(h.row().state).toBe('needs-you')
      h.state.clock += 60_000
      args.onResumed()
      h.state.clock += 10_000
      return settled(h)
    })

    await h.run()

    expect(h.notifications.map((n) => n.event)).toEqual(['needs-you', 'completed'])
    expect(h.notifications[0]?.detail).toBe('permission')
    expect(h.row().activeMs).toBe(21_000)
  })

  it('reports a reached iteration cap as cap-reached', async () => {
    const h = createHarness({ config: { caps: { maxIterations: 1 }, done: {} } })

    await h.run()

    expect(h.row().pauseReason).toBe('cap-iterations')
    expect(h.notifications.map((n) => n.event)).toEqual(['cap-reached'])
  })

  it('reports a no-progress pause as paused with its reason', async () => {
    const h = createHarness({ config: { noProgress: true }, checks: [FAIL, FAIL, FAIL] })
    h.tools.snapshotTree.mockImplementation(async () => ({ treeId: 'same', headSha: 'head' }))

    await h.run()

    expect(h.row().pauseReason).toBe('no-progress')
    expect(h.notifications).toEqual([{ event: 'paused', detail: 'no-progress' }])
  })

  it('formats a notification id from the loop and event', () => {
    expect(
      buildLoopNotification({ id: 'loop-1', name: 'Fix tests', worktreeId: 'wt' }, 'completed')
    ).toEqual({
      title: 'Loop completed',
      body: 'Fix tests',
      notificationId: 'loop:loop-1:completed'
    })
  })
})

describe('LoopDriver shutdown', () => {
  it('stops without ending the iteration or the loop', async () => {
    const h = createHarness({})
    h.steps.push(
      (args) =>
        new Promise((resolve) => {
          args.signal.addEventListener('abort', () => resolve({ kind: 'aborted' }))
          void h.driver.shutdown()
        })
    )

    await h.run()

    const row = h.row()
    expect(row.state).toBe('running')
    expect(h.store.listIterations('loop-1')[0]?.endedAt).toBeNull()
  })
})
