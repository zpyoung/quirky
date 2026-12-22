import { createElement } from 'react'
import type { ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { SessionOptionDescriptor } from '../../../src/shared/native-chat-session-options'
import { mountTree } from '../test-support/mounted-react'
import { DescriptorRows } from './MobileNativeChatSessionOptionRows'

const FAST: SessionOptionDescriptor = {
  id: 'fastMode',
  label: 'Fast mode',
  category: 'mode',
  kind: { type: 'boolean', currentValue: false },
  valueSource: 'reported',
  transport: 'catalog',
  settable: true
}

const renderRows = (descriptor: SessionOptionDescriptor): ReactTestRenderer =>
  mountTree(
    createElement(DescriptorRows, {
      descriptor,
      disabled: false,
      onSetOption: vi.fn(),
      onInvokeAction: vi.fn()
    })
  )

const textOf = (renderer: ReactTestRenderer): string[] =>
  renderer.root.findAllByType('Text').flatMap((node) => {
    const children = node.props.children
    return typeof children === 'string' ? [children] : []
  })

describe('DescriptorRows boolean', () => {
  it('renders one switch and no unknown-value caption', () => {
    const renderer = renderRows({ ...FAST, valueSource: 'unknown' })
    expect(renderer.root.findAllByType('Switch')).toHaveLength(1)
    expect(textOf(renderer)).not.toContain('Current value unknown')
  })

  // `unreported` is the drawer's caption to give (settingCaption), so the row itself only ever
  // carries the `default` claim.
  it.each([
    {
      name: 'a live unreported boolean carries no row marker',
      valueSource: 'unknown',
      transport: 'agent-session',
      shown: null
    },
    {
      name: 'a draft catalog default says so',
      valueSource: 'default',
      transport: 'catalog',
      shown: 'Default'
    }
  ] as const)('$name', ({ valueSource, transport, shown }) => {
    const renderer = renderRows({ ...FAST, valueSource, transport })
    expect(textOf(renderer)).not.toContain('Not reported')
    expect(textOf(renderer).includes('Default')).toBe(shown === 'Default')
    // The marker qualifies the value; it must not become part of the control's name.
    expect(renderer.root.findByType('Switch').props.accessibilityLabel).toBe('Fast mode')
  })

  it('drops the marker once something has picked the value', () => {
    expect(textOf(renderRows(FAST))).not.toContain('Default')
  })

  it('shows the resolved value on the switch itself', () => {
    const renderer = renderRows({
      ...FAST,
      kind: { type: 'boolean', currentValue: true },
      valueSource: 'unknown'
    })
    expect(renderer.root.findByType('Switch').props.value).toBe(true)
  })
})
