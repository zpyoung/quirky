// Runs in the main world before page scripts so registering a guard protects the document.
export function watchBrowserBeforeUnload(report: () => void): void {
  let reported = false
  let observer: MutationObserver | undefined
  const protect = (): void => {
    if (!reported) {
      reported = true
      observer?.disconnect()
      report()
    }
  }
  const nativeAdd = window.addEventListener
  window.addEventListener = function (this: Window, ...args: Parameters<typeof nativeAdd>): void {
    Reflect.apply(nativeAdd, this, args)
    if (this === window && args[0] === 'beforeunload' && args[1]) {
      protect()
    }
  }
  let owner: object | null = window
  while (owner) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, 'onbeforeunload')
    if (!descriptor) {
      owner = Object.getPrototypeOf(owner)
      continue
    }
    if (descriptor.set && (owner !== window || descriptor.configurable)) {
      const nativeSet = descriptor.set
      Object.defineProperty(window, 'onbeforeunload', {
        ...descriptor,
        set(value: unknown) {
          Reflect.apply(nativeSet, this, [value])
          if (this === window && typeof value === 'function') {
            protect()
          }
        }
      })
    }
    break
  }
  const checkInlineHandler = (): void => {
    if (typeof window.onbeforeunload === 'function') {
      protect()
    }
  }
  nativeAdd.call(window, 'DOMContentLoaded', checkInlineHandler, { once: true })
  observer = new MutationObserver(checkInlineHandler)
  observer.observe(document, {
    attributes: true,
    attributeFilter: ['onbeforeunload'],
    subtree: true
  })
  checkInlineHandler()
}
