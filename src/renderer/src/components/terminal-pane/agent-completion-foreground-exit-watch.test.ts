import { describe, expect, it, vi } from 'vitest'
import type {
  PtyForegroundExitWatchRequest,
  PtyForegroundExitWatchResult
} from '../../../../shared/pty-foreground-exit-watch'
import { createAgentCompletionCoordinator } from './agent-completion-coordinator'
import {
  createDeferred,
  flushAsyncTicks,
  processResult,
  useAgentCompletionCoordinatorLifecycle
} from './agent-completion-coordinator-test-harness'

function monitorForegroundExit(supportsWatch = true) {
  let foreground = processResult('codex')
  let incarnationId = 'first'
  const wait = createDeferred<PtyForegroundExitWatchResult>()
  const inspectProcess = vi.fn(async () => foreground)
  const foregroundExitWatch = vi.fn(
    async (request: PtyForegroundExitWatchRequest): Promise<PtyForegroundExitWatchResult> => {
      if (request.action === 'arm') {
        return 'armed'
      }
      return request.action === 'wait' ? wait.promise : null
    }
  )
  const completion = vi.fn()
  const coordinator = createAgentCompletionCoordinator({
    paneKey: 'tab-1:leaf-1',
    getPtyId: () => 'terminal',
    getExpectedIncarnationId: () => incarnationId,
    inspectProcess,
    ...(supportsWatch ? { foregroundExitWatch } : {}),
    dispatchCompletion: completion,
    isLive: () => true
  })
  return {
    coordinator,
    inspectProcess,
    foregroundExitWatch,
    completion,
    wait,
    showShell: (children: boolean) => {
      foreground = processResult('zsh', children)
    },
    replaceBinding: () => {
      incarnationId = 'replacement'
    }
  }
}

describe('agent completion native exit watch', () => {
  useAgentCompletionCoordinatorLifecycle()

  it('polls until registration, then reinspects on leader exit without reporting shell idle', async () => {
    const terminal = monitorForegroundExit()
    const registration = createDeferred<PtyForegroundExitWatchResult>()
    terminal.foregroundExitWatch.mockReturnValueOnce(registration.promise)
    terminal.coordinator.startProcessTracking()
    await vi.advanceTimersByTimeAsync(3_500)
    const beforeRegistration = terminal.inspectProcess.mock.calls.length
    expect(beforeRegistration).toBeGreaterThan(1)

    registration.resolve('armed')
    await vi.advanceTimersByTimeAsync(6_000)
    expect(terminal.inspectProcess).toHaveBeenCalledTimes(beforeRegistration)

    terminal.showShell(true)
    terminal.wait.resolve('exited')
    await flushAsyncTicks(12)
    expect(terminal.inspectProcess).toHaveBeenCalledTimes(beforeRegistration + 1)
    expect(terminal.inspectProcess).toHaveBeenLastCalledWith('terminal', {
      expectedIncarnationId: 'first'
    })
    expect(terminal.completion).not.toHaveBeenCalled()

    terminal.showShell(false)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(terminal.completion).toHaveBeenCalledOnce()
    expect(terminal.completion.mock.calls[0]?.[1]).toMatchObject({
      source: 'process-exit',
      terminalIdleConfirmed: true
    })
    terminal.coordinator.dispose()
  })

  it('keeps scanning a recognized agent when the peer exposes no watch API', async () => {
    const terminal = monitorForegroundExit(false)
    terminal.coordinator.startProcessTracking()
    await vi.advanceTimersByTimeAsync(6_000)
    expect(terminal.inspectProcess.mock.calls.length).toBeGreaterThan(1)
    expect(terminal.inspectProcess).toHaveBeenLastCalledWith('terminal', {
      expectedIncarnationId: 'first',
      steadyState: true
    })
    terminal.coordinator.dispose()
  })

  it('keeps the original cadence after registration is refused', async () => {
    const terminal = monitorForegroundExit()
    const registration = createDeferred<PtyForegroundExitWatchResult>()
    terminal.foregroundExitWatch.mockReturnValueOnce(registration.promise)
    terminal.coordinator.startProcessTracking()
    await vi.advanceTimersByTimeAsync(3_500)
    expect(terminal.inspectProcess.mock.calls.length).toBeGreaterThan(1)
    registration.resolve(null)
    await flushAsyncTicks()
    terminal.foregroundExitWatch.mockResolvedValue(null)
    const polled = terminal.inspectProcess.mock.calls.length
    await vi.advanceTimersByTimeAsync(1_600)
    expect(terminal.inspectProcess.mock.calls.length).toBeGreaterThan(polled)
    expect(
      terminal.foregroundExitWatch.mock.calls.some(([request]) => request.action === 'wait')
    ).toBe(false)
    terminal.coordinator.dispose()
  })

  it('routes a prompt-time title to the full foreground read without waiting for the watch', async () => {
    const terminal = monitorForegroundExit()
    terminal.coordinator.startProcessTracking()
    await vi.advanceTimersByTimeAsync(3_000)
    terminal.showShell(false)
    terminal.coordinator.observeTitle('Codex working')
    terminal.coordinator.observeTitle('/tmp/workspace')
    await flushAsyncTicks(12)
    expect(terminal.inspectProcess).toHaveBeenCalledTimes(2)
    expect(terminal.inspectProcess).toHaveBeenLastCalledWith('terminal', {
      expectedIncarnationId: 'first'
    })
    expect(terminal.completion).not.toHaveBeenCalled()
    terminal.wait.resolve('exited')
    await flushAsyncTicks(12)
    expect(terminal.inspectProcess).toHaveBeenCalledTimes(2)
    terminal.coordinator.dispose()
  })

  it('retires the watch on same-id reuse; a late exit cannot trigger an inspection of the replacement', async () => {
    const terminal = monitorForegroundExit()
    terminal.coordinator.startProcessTracking()
    await vi.advanceTimersByTimeAsync(3_000)
    terminal.replaceBinding()
    terminal.showShell(false)
    terminal.foregroundExitWatch.mockResolvedValue(null)
    terminal.coordinator.startProcessTracking()
    const arm = terminal.foregroundExitWatch.mock.calls[0]?.[0]
    expect(terminal.foregroundExitWatch).toHaveBeenLastCalledWith({
      action: 'cancel',
      id: 'terminal',
      incarnationId: 'first',
      watchId: arm?.watchId
    })
    terminal.wait.resolve('exited')
    await flushAsyncTicks(12)
    expect(terminal.inspectProcess).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(terminal.inspectProcess).toHaveBeenLastCalledWith('terminal', {
      expectedIncarnationId: 'replacement',
      steadyState: true
    })
    expect(terminal.completion).not.toHaveBeenCalled()
    terminal.coordinator.dispose()
  })

  it('falls back after a transport loss and retires a pending wait on disposal', async () => {
    const terminal = monitorForegroundExit()
    terminal.coordinator.startProcessTracking()
    await vi.advanceTimersByTimeAsync(3_000)
    const successor = createDeferred<PtyForegroundExitWatchResult>()
    terminal.foregroundExitWatch.mockImplementation(async (request) =>
      request.action === 'arm' ? 'armed' : request.action === 'wait' ? successor.promise : null
    )
    terminal.wait.resolve('retry')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(terminal.inspectProcess).toHaveBeenCalledTimes(2)
    terminal.coordinator.dispose()
    expect(terminal.foregroundExitWatch.mock.lastCall?.[0].action).toBe('cancel')
    successor.resolve('exited')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(terminal.inspectProcess).toHaveBeenCalledTimes(2)
  })
})
