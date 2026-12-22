import { createElement, type SetStateAction } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'

export function hookMount(render: () => void) {
  let renderer: ReactTestRenderer | undefined
  function Harness() {
    render()
    return null
  }
  return {
    mount() {
      act(() => {
        renderer = create(createElement(Harness))
      })
    },
    update() {
      act(() => {
        renderer?.update(createElement(Harness))
      })
    },
    unmount() {
      act(() => {
        renderer?.unmount()
        renderer = undefined
      })
    }
  }
}

export function performHookAction<T>(action: () => T): T {
  let result!: T
  act(() => {
    result = action()
  })
  return result
}

/** The value a React state setter would store for `update`, for fixtures that keep state in a local. */
export function nextState<T>(update: SetStateAction<T>, previous: T): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SetStateAction's function arm is exactly this updater; the typeof check is what narrows it.
  return typeof update === 'function' ? (update as (value: T) => T)(previous) : update
}
