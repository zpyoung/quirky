import { createElement, type ReactNode } from 'react'
import { act } from 'react-test-renderer'
import { mountTreeAsync } from '../test-support/mounted-react'
import { RpcClientProvider } from './client-context'

export const HOST = {
  id: 'host-1',
  name: 'Host 1',
  endpoint: 'ws://127.0.0.1:1',
  deviceToken: 'token',
  publicKeyB64: 'key',
  lastConnected: 0
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((onValue, onError) => {
    resolve = onValue
    reject = onError
  })
  return { promise, resolve, reject }
}

function Probe({ useProbe }: { useProbe: () => void }): null {
  useProbe()
  return null
}

/** A component that runs these hooks on each render. */
export function probe(useProbe: () => void) {
  return createElement(Probe, { useProbe })
}

/** Mounts under the real provider; `rerender` evaluates `children` again. */
export async function mountProvider(children: () => ReactNode) {
  const element = () => createElement(RpcClientProvider, null, children())
  const renderer = await mountTreeAsync(element())
  return {
    rerender: () => act(async () => renderer.update(element())),
    unmount: () => act(async () => renderer.unmount())
  }
}

/** Mounts one hook consumer and reads back what each render returned. */
export async function mountProvidedHook<T>(useHook: () => T) {
  const renders: T[] = []
  const mounted = await mountProvider(() =>
    probe(() => {
      renders.push(useHook())
    })
  )
  return {
    ...mounted,
    renders,
    latest: (): T => renders[renders.length - 1]!
  }
}
