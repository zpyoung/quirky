import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import { mountTree } from '../test-support/mounted-react'

import { HostRouteNoticeBanner } from './HostRouteNoticeBanner'

// The banner appears on a screen already being read, so only a live region announces it.
describe('the host route notice banner announces itself', () => {
  const banner = (tone?: 'notice' | 'failure') =>
    mountTree(
      createElement(HostRouteNoticeBanner, {
        message: 'Nothing happened',
        tone,
        onDismiss: () => {}
      })
    ).root.findAll((node) => String(node.type) === 'View')[0]!

  it('interrupts for a failure, which is an action that did not happen', () => {
    const root = banner('failure')
    expect(root.props.accessibilityRole).toBe('alert')
    expect(root.props.accessibilityLiveRegion).toBe('assertive')
  })

  it.each([
    ['waits its turn for a notice, which is context rather than a refusal', 'notice'],
    ['treats the default tone as the notice one, which is what the route caller passes', undefined]
  ] as const)('%s', (_name, tone) => {
    const root = banner(tone)
    expect(root.props.accessibilityLiveRegion).toBe('polite')
    expect(root.props.accessibilityRole).toBeUndefined()
  })
})
