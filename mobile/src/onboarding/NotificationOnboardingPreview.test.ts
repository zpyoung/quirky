import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { NotificationOnboardingPreview } from './NotificationOnboardingPreview'
import { mountWithoutConsoleErrors } from './onboarding-mount.test-fixture'

const mocks = vi.hoisted(() => {
  const anim = () => ({ start: vi.fn(), stop: vi.fn() })
  return {
    reducedMotion: true,
    reducedMotionResult: null as Promise<boolean> | null,
    timing: vi.fn(anim),
    loop: vi.fn(anim)
  }
})

vi.mock('react-native', async () => {
  const React = await import('react')
  const { onboardingAnimationStub } = await import('./onboarding-mount.test-fixture')
  const { Animated, Easing } = onboardingAnimationStub()
  return (await import('../test-support/native-module-stubs')).reactNativeStub({
    AccessibilityInfo: {
      addEventListener: vi.fn(() => ({ remove: vi.fn() })),
      isReduceMotionEnabled: vi.fn(
        () => mocks.reducedMotionResult ?? Promise.resolve(mocks.reducedMotion)
      )
    },
    Animated: {
      ...Animated,
      View: ({ children, ...props }: { children?: unknown }) =>
        React.createElement('AnimatedView', props, children),
      loop: mocks.loop,
      timing: mocks.timing
    },
    Easing
  })
})

vi.mock('../components/QuirkyLogo', () => ({ QuirkyLogo: 'QuirkyLogo' }))

describe('NotificationOnboardingPreview', () => {
  let renderer: ReactTestRenderer

  afterEach(() => {
    mocks.reducedMotion = true
    mocks.reducedMotionResult = null
    mocks.timing.mockClear()
    mocks.loop.mockClear()
    vi.restoreAllMocks()
  })

  async function renderPreview(active = true) {
    renderer = await mountWithoutConsoleErrors(
      createElement(NotificationOnboardingPreview, { active })
    )
  }

  it('shows sample agent-done and needs-input banners as a decorative mock', async () => {
    await renderPreview()
    const preview = renderer.root.findByProps({ testID: 'notification-onboarding-preview' })
    const copy = renderer.root
      .findAllByType('Text')
      .flatMap((node) => node.props.children)
      .join(' ')

    expect(preview.props.accessibilityElementsHidden).toBe(true)
    expect(preview.props.importantForAccessibility).toBe('no-hide-descendants')
    expect(copy).toContain('Codex finished')
    expect(copy).toContain('Claude needs input')
  })

  it('does not animate the banners when the page is off-screen', async () => {
    await renderPreview(false)
    expect(mocks.loop).not.toHaveBeenCalled()
  })

  it('loops the arriving banners while the page is active', async () => {
    mocks.reducedMotion = false
    await renderPreview(true)
    expect(mocks.loop).toHaveBeenCalledOnce()
    expect(mocks.loop.mock.results[0]?.value.start).toHaveBeenCalledOnce()
  })

  it('does not start the loop until reduced-motion is known', async () => {
    const preference = deferredPromise<boolean>()
    mocks.reducedMotionResult = preference.promise

    await renderPreview(true)
    expect(mocks.loop).not.toHaveBeenCalled()

    await act(async () => {
      preference.resolve(false)
    })
    expect(mocks.loop).toHaveBeenCalledOnce()
  })
})
