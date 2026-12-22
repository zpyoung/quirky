import { createRequire } from 'node:module'
import { act, createElement, createRef, type ComponentType, type RefObject } from 'react'
import { createRoot } from 'react-dom/client'

/**
 * Mounts a real react-native-web component and hands back what it put in the ref. Loaded through
 * `createRequire` because react-native-web ships no type declarations.
 */
export async function mountReactNativeWeb(
  name: 'ScrollView' | 'TextInput',
  props: Record<string, unknown> = {}
) {
  const components: Record<string, ComponentType<Record<string, unknown>>> = createRequire(
    import.meta.url
  )('react-native-web')
  // React 19 refuses `act` outside a test environment it has been told about.
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const ref: RefObject<unknown> = createRef()
  await act(async () => {
    root.render(createElement(components[name]!, { ...props, ref }))
  })
  return {
    ref,
    container,
    unmount: async () => {
      await act(async () => root.unmount())
      container.remove()
    }
  }
}
