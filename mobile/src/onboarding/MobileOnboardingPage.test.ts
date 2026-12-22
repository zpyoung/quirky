import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { MobileOnboardingPage } from './MobileOnboardingPage'
import { mountWithoutConsoleErrors } from './onboarding-mount.test-fixture'

vi.mock('react-native', async () => {
  const { onboardingAnimationStub } = await import('./onboarding-mount.test-fixture')
  return (await import('../test-support/native-module-stubs')).reactNativeStub({
    AccessibilityInfo: {
      addEventListener: vi.fn(() => ({ remove: vi.fn() })),
      isReduceMotionEnabled: vi.fn(() => Promise.resolve(true))
    },
    ...onboardingAnimationStub()
  })
})

vi.mock('../components/QuirkyLogo', () => ({ QuirkyLogo: 'QuirkyLogo' }))

describe('MobileOnboardingPage', () => {
  let renderer: ReactTestRenderer

  async function renderPage(
    step: 'session-view' | 'notifications',
    options: { active?: boolean; busyChoice?: 'chat' | 'enable' | null } = {}
  ) {
    const onSessionChoice = vi.fn()
    const onNotificationChoice = vi.fn()
    renderer = await mountWithoutConsoleErrors(
      createElement(MobileOnboardingPage, {
        step,
        width: 390,
        active: options.active ?? true,
        busyChoice: options.busyChoice ?? null,
        error: null,
        onSessionChoice,
        onNotificationChoice
      })
    )
    return { onSessionChoice, onNotificationChoice }
  }

  function button(label: string) {
    return renderer.root.find(
      (node) => node.type === 'Pressable' && node.props.accessibilityLabel === label
    )
  }

  function collectText(): string {
    return renderer.root
      .findAllByType('Text')
      .flatMap((node) => node.props.children)
      .join(' ')
  }

  it('renders the session choices and sends exactly one selected view', async () => {
    const callbacks = await renderPage('session-view')

    act(() => button('Open sessions in Chat UI').props.onPress())
    expect(callbacks.onSessionChoice).toHaveBeenCalledWith('chat')
    expect(callbacks.onNotificationChoice).not.toHaveBeenCalled()
  })

  it('renders the notification choices and sends the selected option', async () => {
    const callbacks = await renderPage('notifications')
    act(() => button('Skip notifications for now').props.onPress())

    expect(callbacks.onNotificationChoice).toHaveBeenCalledWith('skip')
    expect(callbacks.onSessionChoice).not.toHaveBeenCalled()
  })

  it('explains that alerts cover finished work and waiting agents, even if the app is closed', async () => {
    await renderPage('notifications')
    const copy = collectText()

    expect(copy).toContain('Don’t miss when an agent needs you')
    expect(copy).toContain('finishes or is waiting')
    expect(copy).toContain('using the app')
    expect(copy).toContain('Enable notifications')
    expect(copy).toContain('Codex finished')
    expect(copy).toContain('Claude needs input')
    expect(renderer.root.findByProps({ testID: 'notification-onboarding-preview' })).toBeTruthy()
  })

  it('disables both notification choices while permission is pending', async () => {
    await renderPage('notifications', { busyChoice: 'enable' })
    const enable = button('Enable agent notifications')
    const secondary = button('Skip notifications for now')

    expect(enable.props.disabled).toBe(true)
    expect(secondary.props.disabled).toBe(true)
  })

  it('hides an off-screen page from assistive technology', async () => {
    await renderPage('notifications', { active: false })
    const scrollView = renderer.root.findByType('ScrollView')

    expect(scrollView.props.accessibilityElementsHidden).toBe(true)
    expect(scrollView.props.importantForAccessibility).toBe('no-hide-descendants')
  })
})
