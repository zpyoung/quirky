import { createElement, type ReactElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach } from 'vitest'

const mounted = new Set<ReactTestRenderer>()

afterEach(() => {
  for (const renderer of mounted) {
    act(() => renderer.unmount())
  }
  mounted.clear()
})

/** Mounts a tree inside `act`; the suite's afterEach unmounts whatever is still mounted. */
export function mountTree(element: ReactElement): ReactTestRenderer {
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(element)
  })
  mounted.add(renderer)
  return renderer
}

/** Like `mountTree`, and also settles the promises the first render started. */
export async function mountTreeAsync(element: ReactElement): Promise<ReactTestRenderer> {
  let renderer!: ReactTestRenderer
  await act(async () => {
    renderer = create(element)
  })
  mounted.add(renderer)
  return renderer
}

export type MountedHook<Props, Result> = {
  /** The latest render's return value. */
  readonly current: Result
  /** Every render's return value, oldest first. */
  readonly renders: readonly Result[]
  rerender: (props: Props) => void
  rerenderAsync: (props: Props) => Promise<void>
  unmount: () => void
}

function hookProbe<Props, Result>(useHook: (props: Props) => Result) {
  const renders: Result[] = []
  function Probe({ value }: { value: Props }): null {
    renders.push(useHook(value))
    return null
  }
  const element = (value: Props) => createElement(Probe, { value })
  const handle = (renderer: ReactTestRenderer): MountedHook<Props, Result> => ({
    get current() {
      return renders[renders.length - 1]
    },
    renders,
    rerender: (props) => act(() => renderer.update(element(props))),
    rerenderAsync: (props) => act(async () => renderer.update(element(props))),
    unmount: () => {
      mounted.delete(renderer)
      act(() => renderer.unmount())
    }
  })
  return { element, handle }
}

/** Runs a hook in a mounted component and reads back what it returned. */
export function mountHook<Props, Result>(
  useHook: (props: Props) => Result,
  props: Props
): MountedHook<Props, Result> {
  const { element, handle } = hookProbe(useHook)
  return handle(mountTree(element(props)))
}

/** Like `mountHook`, and also settles the promises the first render started. */
export async function mountHookAsync<Props, Result>(
  useHook: (props: Props) => Result,
  props: Props
): Promise<MountedHook<Props, Result>> {
  const { element, handle } = hookProbe(useHook)
  return handle(await mountTreeAsync(element(props)))
}
