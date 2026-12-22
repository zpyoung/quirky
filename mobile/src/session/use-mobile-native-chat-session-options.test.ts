import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHook, type MountedHook } from '../test-support/mounted-react'
import type { MobileNativeChatSendOutcome } from './mobile-native-chat-send'
import {
  clearMobileSessionOptionRecordsForTests,
  useMobileNativeChatSessionOptions,
  type MobileNativeChatSessionOptionsController
} from './use-mobile-native-chat-session-options'

type HookArgs = Parameters<typeof useMobileNativeChatSessionOptions>[0]

describe('useMobileNativeChatSessionOptions', () => {
  let hook: MountedHook<HookArgs, MobileNativeChatSessionOptionsController>
  let hookArgs: HookArgs
  const dispatchCommand = vi.fn<HookArgs['dispatchCommand']>()
  const onAgentPicker = vi.fn()

  const mount = (overrides: Partial<HookArgs> = {}): void => {
    hookArgs = {
      agent: 'claude',
      scopeKey: 'host\0worktree\0tab',
      reportedModel: null,
      dispatchCommand,
      onAgentPicker,
      ...overrides
    }
    hook = mountHook(useMobileNativeChatSessionOptions, hookArgs)
  }
  const update = (overrides: Partial<HookArgs>): void => {
    hookArgs = { ...hookArgs, ...overrides }
    hook.rerender(hookArgs)
  }
  const api = () => hook.current
  const setOption = async (id: string, value: string) => {
    let applied: boolean | undefined
    await act(async () => {
      applied = await api().setOption(id, value)
    })
    return applied
  }
  const invokeAction = (id: string) =>
    act(async () => {
      await api().invokeAction(id)
    })
  const option = (id: string) => api().snapshot.find((descriptor) => descriptor.id === id)
  const expectModel = (valueSource: string, currentValue: string) => {
    expect(api().snapshot[0]).toMatchObject({ valueSource })
    expect(api().snapshot[0]!.kind).toMatchObject({ currentValue })
  }

  /** Each dispatch stays in flight until the test settles it. */
  function holdDispatches() {
    const sends: ReturnType<typeof deferredPromise<MobileNativeChatSendOutcome>>[] = []
    dispatchCommand.mockImplementation(() => {
      const send = deferredPromise<MobileNativeChatSendOutcome>()
      sends.push(send)
      return send.promise
    })
    return sends
  }

  /** Two picks fired back to back: one in flight, one queued behind it. */
  async function queueEffortThenModel() {
    const sends = holdDispatches()
    mount({ reportedModel: 'claude-sonnet-5' })
    let first!: Promise<boolean>
    let second!: Promise<boolean>
    await act(async () => {
      first = api().setOption('effort', 'low')
      second = api().setOption('model', 'opus')
      await Promise.resolve()
    })
    return { sends, first, second }
  }

  beforeEach(() => {
    clearMobileSessionOptionRecordsForTests()
    dispatchCommand.mockReset()
    dispatchCommand.mockResolvedValue('accepted')
    onAgentPicker.mockReset()
  })

  it('serves the shared catalog snapshot for the agent', () => {
    mount()
    expect(api().snapshot[0]).toMatchObject({ id: 'model', category: 'model' })
    expect(api().snapshot[0]!.kind).toMatchObject({ type: 'select' })
  })

  it('returns an empty snapshot for agents without a catalog', () => {
    mount({ agent: 'amp' })
    expect(api().snapshot).toEqual([])
  })

  it('does not expose catalog-backed agents outside the Claude and Codex scope', () => {
    mount({ agent: 'gemini' })
    expect(api().snapshot).toEqual([])
  })

  it('shows an OMP session under the model its hook reported', () => {
    // OMP seeds no models, so the pill exists only once the hook names one.
    mount({ agent: 'omp' })
    expect(api().snapshot).toEqual([])
    update({ reportedModel: 'deepseek/deepseek-v4-pro' })
    const model = api().snapshot[0]!
    expect(model).toMatchObject({ id: 'model', category: 'model', valueSource: 'reported' })
    expect(model.kind).toMatchObject({
      type: 'select',
      currentValue: 'deepseek/deepseek-v4-pro',
      choices: [{ value: 'deepseek/deepseek-v4-pro', label: 'deepseek/deepseek-v4-pro' }]
    })
  })

  it.each(['custom/current', 'deepseek/deepseek-v4-pro-new'])(
    'keeps the exact OMP report %s with discovered choices',
    (reportedModel) => {
      mount({
        agent: 'omp',
        reportedModel,
        discoveredModels: [{ id: 'deepseek/deepseek-v4-pro', label: 'DeepSeek', options: [] }]
      })
      expect(api().snapshot[0]).toMatchObject({ valueSource: 'reported' })
      expect(api().snapshot[0]!.kind).toMatchObject({
        currentValue: reportedModel,
        choices: expect.arrayContaining([expect.objectContaining({ value: reportedModel })])
      })
    }
  )

  it('switches an OMP session with /quirky-model <selector>', async () => {
    mount({
      agent: 'omp',
      reportedModel: 'deepseek/deepseek-v4-pro',
      modelSwitchCommand: 'quirky-model'
    })
    await expect(setOption('model', 'minimax-cn/MiniMax-M3')).resolves.toBe(true)
    expect(dispatchCommand).toHaveBeenCalledWith('/quirky-model minimax-cn/MiniMax-M3')
    expectModel('dispatched', 'minimax-cn/MiniMax-M3')
    // The hook confirming the switch is the next report; a changed value is evidence.
    update({ reportedModel: 'minimax-cn/MiniMax-M3' })
    expect(api().snapshot[0]).toMatchObject({ valueSource: 'reported' })
  })

  it('applies a model pick through the catalog modelApply command', async () => {
    mount()
    await expect(setOption('model', 'opus')).resolves.toBe(true)
    expect(dispatchCommand).toHaveBeenCalledWith('/model opus')
    expectModel('dispatched', 'opus')
  })

  it('keeps tracked truth when the dispatch is rejected', async () => {
    dispatchCommand.mockResolvedValue('rejected')
    mount()
    await expect(setOption('model', 'opus')).resolves.toBe(false)
    expect(api().snapshot[0]).toMatchObject({ valueSource: 'unknown' })
  })

  it('types the Codex picker command and switches to the terminal', async () => {
    mount({ agent: 'codex' })
    expect(api().snapshot[0]?.action).toEqual({ type: 'agent-picker' })
    await invokeAction('model')
    expect(dispatchCommand).toHaveBeenCalledWith('/model', { delivery: 'type' })
    expect(onAgentPicker).toHaveBeenCalledOnce()
  })

  it('types the Codex effort picker command', async () => {
    mount({ agent: 'codex', reportedModel: 'gpt-5.5' })
    await invokeAction('effort')
    expect(dispatchCommand).toHaveBeenCalledWith('/model', { delivery: 'type' })
    expect(onAgentPicker).toHaveBeenCalledOnce()
  })

  it('seeds the current model from a hook-reported provider model', () => {
    mount({ reportedModel: 'claude-sonnet-5' })
    expectModel('reported', 'sonnet')
  })

  it('tracks typed commands via recordCommand', () => {
    mount()
    act(() => {
      api().recordCommand('/model haiku')
    })
    expectModel('dispatched', 'haiku')
  })

  it('applies an option under the tracked model and scopes it to that model', async () => {
    mount({ reportedModel: 'claude-sonnet-5' })
    await setOption('effort', 'low')
    expect(dispatchCommand).toHaveBeenCalledWith('/effort low')
    expect(option('effort')).toMatchObject({
      valueSource: 'dispatched',
      kind: { currentValue: 'low' }
    })
  })

  it('files an effort written right after a model switch under the new model', async () => {
    mount({ reportedModel: 'claude-sonnet-5' })
    await setOption('effort', 'high')
    await setOption('model', 'opus')
    // The switch drops what the destination model remembered, so the carried effort goes out again.
    await setOption('effort', 'high')
    expect(dispatchCommand.mock.calls.map(([command]) => command)).toEqual([
      '/effort high',
      '/model opus',
      '/effort high'
    ])
    expect(option('effort')).toMatchObject({
      valueSource: 'dispatched',
      kind: { currentValue: 'high' }
    })
  })

  it('does not file an option under a model that changed mid-dispatch', async () => {
    const sends = holdDispatches()
    mount({ reportedModel: 'claude-sonnet-5' })
    let applied!: Promise<boolean>
    await act(async () => {
      applied = api().setOption('effort', 'low')
      await Promise.resolve()
    })
    // A report lands while `/effort low` is still in flight and moves the model.
    update({ reportedModel: 'claude-opus-5' })
    await act(async () => {
      sends[0]!.resolve('accepted')
      await applied
    })
    // The effort must not be recorded against Opus — it was sent for Sonnet.
    expect(option('effort')?.kind).not.toMatchObject({ currentValue: 'low' })
  })

  it('does not revive a stale session-start report over a newer local pick', async () => {
    mount({ reportedModel: 'claude-sonnet-5' })
    await setOption('model', 'opus')
    expect(api().snapshot[0]!.kind).toMatchObject({ currentValue: 'opus' })
    // Returning to the tab re-delivers the SAME report, which cannot have seen the later pick.
    update({ scopeKey: 'host\0worktree\0other' })
    update({ scopeKey: 'host\0worktree\0tab' })
    expectModel('dispatched', 'opus')
  })

  it('still lets a genuinely new report supersede a local pick', async () => {
    mount({ reportedModel: 'claude-sonnet-5' })
    await setOption('model', 'opus')
    update({ reportedModel: 'claude-haiku-4-5' })
    expectModel('reported', 'haiku')
  })

  it('keeps the live tab’s tracked model when other tabs overflow the record cap', async () => {
    mount()
    await setOption('model', 'opus')
    // Revisiting the live tab as a chat↔terminal flip does: insertion-order eviction would shed it.
    for (let index = 0; index < 40; index += 1) {
      update({ scopeKey: `host\0worktree\0overflow-${index}` })
      update({ scopeKey: 'host\0worktree\0tab' })
    }
    expectModel('dispatched', 'opus')
  })

  it('keeps the latest queued operation pending until it settles', async () => {
    const { sends, first, second } = await queueEffortThenModel()
    expect(api().pendingId).toBe('model')
    await act(async () => {
      sends[0]!.resolve('accepted')
      await Promise.resolve()
    })
    expect(dispatchCommand).toHaveBeenCalledTimes(2)
    expect(api().pendingId).toBe('model')
    await act(async () => {
      sends[1]!.resolve('accepted')
      await Promise.all([first, second])
    })
    expect(api().pendingId).toBeNull()
  })

  it('does not dispatch a queued option into a newly active tab', async () => {
    const { sends, first, second } = await queueEffortThenModel()
    update({ scopeKey: 'host\0worktree\0other-tab' })
    await act(async () => {
      sends[0]!.resolve('accepted')
      await first
    })
    await expect(second).resolves.toBe(false)
    expect(dispatchCommand).toHaveBeenCalledTimes(1)
  })

  it('does not dispatch queued work after unmount', async () => {
    const { sends, first, second } = await queueEffortThenModel()
    hook.unmount()
    sends[0]!.resolve('accepted')
    await expect(first).resolves.toBe(true)
    await expect(second).resolves.toBe(false)
    expect(dispatchCommand).toHaveBeenCalledTimes(1)
  })
})
