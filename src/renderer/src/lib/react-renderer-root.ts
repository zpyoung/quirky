import { createRoot, type Root } from 'react-dom/client'

type RendererRootHotData = {
  quirkyRendererRoot?: Root
}

export function getOrCreateRendererRoot(
  container: HTMLElement,
  hotData?: RendererRootHotData
): Root {
  const existingRoot = hotData?.quirkyRendererRoot
  if (existingRoot) {
    return existingRoot
  }
  const localModules: unknown = Reflect.get(globalThis, '__quirkyLocalModules')
  let root: Root
  if (
    localModules &&
    typeof localModules === 'object' &&
    'uncaught' in localModules &&
    typeof localModules.uncaught === 'function' &&
    'caught' in localModules &&
    typeof localModules.caught === 'function' &&
    'beforeFirstRender' in localModules &&
    typeof localModules.beforeFirstRender === 'function'
  ) {
    const { caught, uncaught, beforeFirstRender } = localModules
    const companionRoot = createRoot(container, {
      onUncaughtError: (error, info) => {
        uncaught(error, info)
      },
      onCaughtError: (error, info) => {
        caught(error, info)
      }
    })
    let ready = false
    let requested = 0
    root = {
      render(children) {
        if (ready) {
          companionRoot.render(children)
          return
        }
        const request = ++requested
        void Promise.resolve(beforeFirstRender()).then((open: unknown) => {
          if (open === true && request === requested) {
            ready = true
            companionRoot.render(children)
          }
        })
      },
      unmount() {
        requested++
        ready = true
        companionRoot.unmount()
      }
    }
  } else {
    root = createRoot(container)
  }
  if (hotData) {
    hotData.quirkyRendererRoot = root
  }
  return root
}
