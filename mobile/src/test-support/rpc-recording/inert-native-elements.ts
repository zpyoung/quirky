import { createElement, type ReactNode } from 'react'

/** Renders children and keeps props; invokes nothing, including render-callback children. */
export function inertNativeElement(name: string) {
  function InertNativeElement(props: { children?: ReactNode }): ReactNode {
    const { children, ...rest } = props
    return createElement(name, rest, typeof children === 'function' ? undefined : children)
  }
  InertNativeElement.displayName = name
  return InertNativeElement
}

/** One inert element per name, built once so React sees a stable component identity per render. */
export function inertNativeElements(names: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(names.map((name) => [name, inertNativeElement(name)]))
}

/** An icon package: every member is an inert element, memoised so rerenders do not remount. */
export function inertIconModule(): unknown {
  const icons = new Map<string, unknown>()
  return new Proxy(
    {},
    {
      get: (_target, key) => {
        if (typeof key !== 'string' || key === '__esModule') {
          return undefined
        }
        const found = icons.get(key)
        if (found) {
          return found
        }
        const icon = inertNativeElement(key)
        icons.set(key, icon)
        return icon
      }
    }
  )
}
