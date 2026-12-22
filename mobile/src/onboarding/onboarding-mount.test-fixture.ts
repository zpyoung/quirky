import type { ReactElement } from 'react'
import { vi } from 'vitest'
import { mountTreeAsync } from '../test-support/mounted-react'

/** Mounts and fails on any console error but the renderer's own deprecation notice. */
export async function mountWithoutConsoleErrors(element: ReactElement) {
  const consoleError = vi.spyOn(console, 'error').mockImplementation((...args) => {
    if (typeof args[0] !== 'string' || !args[0].includes('react-test-renderer is deprecated')) {
      throw new Error(String(args[0]))
    }
  })
  const renderer = await mountTreeAsync(element)
  consoleError.mockRestore()
  return renderer
}

/** The `Animated` and `Easing` members the onboarding art calls, with every animation inert. */
export function onboardingAnimationStub() {
  const animation = () => vi.fn(() => ({ start: vi.fn(), stop: vi.fn() }))
  return {
    Animated: {
      Value: class {
        interpolate() {
          return 0
        }
        setValue() {}
      },
      View: 'AnimatedView',
      delay: animation(),
      loop: animation(),
      parallel: animation(),
      sequence: animation(),
      timing: animation()
    },
    Easing: {
      cubic: (t: number) => t,
      in: (easing: unknown) => easing,
      out: (easing: unknown) => easing
    }
  }
}
