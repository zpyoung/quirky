import { createElement } from 'react'
import type { ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { CodexResetCreditAction } from './CodexResetCreditAction'

const summary = {
  availableCount: 1,
  availabilityLabel: '1 reset available',
  expiryLabel: 'Expires in 5d'
}

function renderAction(busy: boolean, disabled: boolean): ReactTestRenderer {
  return mountTree(
    createElement(CodexResetCreditAction, {
      summary,
      scopeLabel: 'dev@example.com on the host',
      busy,
      disabled,
      onPress: vi.fn()
    })
  )
}

const pressable = (renderer: ReactTestRenderer) =>
  renderer.root.find((node) => String(node.type) === 'Pressable')

describe('CodexResetCreditAction', () => {
  it('exposes a 44pt touch target and enabled accessibility state', () => {
    const renderer = renderAction(false, false)
    const button = pressable(renderer)

    expect(button.props.accessibilityLabel).toBe('Use Codex rate-limit reset')
    expect(button.props.accessibilityState).toEqual({ busy: false, disabled: false })
    expect(button.props.accessibilityHint).toContain('dev@example.com on the host')
    expect(button.props.hitSlop).toBe(8)
    expect(button.props.style({ pressed: false })[0]).toMatchObject({ minHeight: 44 })
  })

  it('announces progress and visually dims a busy disabled action', () => {
    const renderer = renderAction(true, true)
    const button = pressable(renderer)
    const text = renderer.root
      .findAll((node) => String(node.type) === 'Text')
      .map((node) => node.children.filter((child) => typeof child === 'string').join(''))

    expect(button.props.accessibilityLabel).toBe('Resetting Codex rate limits')
    expect(button.props.accessibilityState).toEqual({ busy: true, disabled: true })
    expect(button.props.style({ pressed: false })[1]).toMatchObject({ opacity: 0.5 })
    expect(text).toContain('Resetting…')
  })
})
