import { act, createElement, Suspense } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { mountHook, mountTree } from '../test-support/mounted-react'
import { useMobileSendCompletionGeneration } from './use-mobile-send-completion-generation'

let focusCleanup: (() => void) | undefined

vi.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    focusCleanup = effect() ?? undefined
  }
}))

describe('mobile send completion generation', () => {
  it('invalidates completions on a surface change and retained-route blur', () => {
    const onBlur = vi.fn()
    const hook = mountHook<string, () => number>(
      (surfaceKey) => useMobileSendCompletionGeneration({ onBlur, surfaceKey }),
      'tab-a'
    )
    const initialGeneration = hook.current()
    hook.rerender('tab-b')
    expect(hook.current()).toBeGreaterThan(initialGeneration)

    const surfaceGeneration = hook.current()
    act(() => focusCleanup?.())
    expect(hook.current()).toBeGreaterThan(surfaceGeneration)
    expect(onBlur).toHaveBeenCalledTimes(1)
  })

  it('does not invalidate the committed surface during a suspended render', () => {
    const never = new Promise<never>(() => undefined)
    let getGeneration: (() => number) | null = null

    function Harness({ surfaceKey, suspend }: { surfaceKey: string; suspend: boolean }): null {
      getGeneration = useMobileSendCompletionGeneration({ onBlur: vi.fn(), surfaceKey })
      if (suspend) {
        throw never
      }
      return null
    }
    const screen = (surfaceKey: string, suspend: boolean) =>
      createElement(Suspense, { fallback: null }, createElement(Harness, { surfaceKey, suspend }))

    const renderer = mountTree(screen('tab-a', false))
    const committedGeneration = getGeneration!()
    act(() => renderer.update(screen('tab-b', true)))

    expect(getGeneration!()).toBe(committedGeneration)
  })
})
