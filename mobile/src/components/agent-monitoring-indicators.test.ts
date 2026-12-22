import { createElement } from 'react'
import type { ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTreeAsync } from '../test-support/mounted-react'
import { AgentSpinner } from './AgentSpinner'
import { AgentStateDot } from './AgentStateDot'
import { colors } from '../theme/mobile-theme'

const { animationLoop, animationTiming, setValue } = vi.hoisted(() => ({
  animationLoop: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
  animationTiming: vi.fn(() => ({})),
  setValue: vi.fn()
}))

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Animated: {
      Value: function Value() {
        return { interpolate: vi.fn(() => 'rotation'), setValue }
      },
      View: 'AnimatedView',
      loop: animationLoop,
      timing: animationTiming
    },
    Easing: { linear: 'linear' },
    StyleSheet: { create: <T>(styles: T) => styles }
  })
)

describe('mobile monitoring indicators', () => {
  beforeEach(() => {
    animationLoop.mockClear()
    animationTiming.mockClear()
    setValue.mockClear()
  })

  const ofType = (renderer: ReactTestRenderer, type: string) =>
    renderer.root.findAll((node) => String(node.type) === type)

  it.each([
    ['a monitoring agent', createElement(AgentStateDot, { state: 'monitoring' }), 10],
    [
      'an all-monitoring workspace',
      createElement(AgentSpinner, { status: 'working', workingMode: 'monitoring' }),
      12
    ]
  ])('renders a static Activity heartbeat for %s', async (_name, element, size) => {
    const activity = ofType(await mountTreeAsync(element), 'Activity')

    expect(activity).toHaveLength(1)
    expect(activity[0]!.props).toMatchObject({ color: colors.statusBlue, size })
    expect(animationTiming).not.toHaveBeenCalled()
    expect(animationLoop).not.toHaveBeenCalled()
  })

  it('keeps the spinner fallback when workingMode is absent', async () => {
    await mountTreeAsync(createElement(AgentSpinner, { status: 'working' }))

    expect(animationTiming).toHaveBeenCalledOnce()
    expect(animationLoop).toHaveBeenCalledOnce()
  })

  it('keeps both native working rings off the interaction queue', async () => {
    await mountTreeAsync(
      createElement('View', null, [
        createElement(AgentSpinner, { key: 'spinner', status: 'working' }),
        createElement(AgentStateDot, { key: 'dot', state: 'working' })
      ])
    )

    expect(animationTiming).toHaveBeenCalledTimes(2)
    for (const call of animationTiming.mock.calls) {
      expect(call).toEqual([
        expect.anything(),
        expect.objectContaining({ useNativeDriver: true, isInteraction: false })
      ])
    }
  })

  it.each([
    // A user's Stop is not news: muted, never the fault red a failure draws.
    ['interrupted', colors.textMuted],
    ['failed', colors.statusRed],
    // Waiting on you reads amber, the one colour that means a person is needed.
    ['waiting', colors.statusAmber],
    ['done', colors.statusGreen]
  ] as const)('draws %s with its own dot colour', async (state, color) => {
    const renderer = await mountTreeAsync(createElement(AgentStateDot, { state }))
    const dot = ofType(renderer, 'View').find((view) => Array.isArray(view.props.style))
    expect(dot?.props.style).toContainEqual({ backgroundColor: color })
  })
})
