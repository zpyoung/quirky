import { act, createElement } from 'react'
import type { ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { MobileSourceControlHeader } from './MobileSourceControlHeader'

vi.mock('./mobile-source-control-styles', () => ({ styles: new Proxy({}, { get: () => ({}) }) }))

describe('the source-control header control', () => {
  function render(
    embedded: boolean,
    handlers: { onBack: () => void; onClose: () => void },
    ioBusy = false
  ) {
    return mountTree(
      createElement(MobileSourceControlHeader, {
        embedded,
        worktreeLabel: 'wt',
        ioBusy,
        onRefresh: () => {},
        ...handlers
      })
    )
  }

  const labelled = (rendered: ReactTestRenderer, label: string) =>
    rendered.root.findAll((node) => node.props.accessibilityLabel === label)

  // The dock closes and the route goes back, and each is named for what it does.
  it.each([
    [
      'goes back from the route, named as a Back and pressing onBack',
      false,
      'Back to session',
      'Close source control',
      'back'
    ],
    [
      'closes the dock when embedded, named as a Close and pressing onClose',
      true,
      'Close source control',
      'Back to session',
      'close'
    ]
  ])('%s', (_name, embedded, label, absent, call) => {
    const calls: string[] = []
    const rendered = render(embedded, {
      onBack: () => calls.push('back'),
      onClose: () => calls.push('close')
    })
    const control = labelled(rendered, label).at(0)
    expect(control?.props.accessibilityRole).toBe('button')
    act(() => {
      control?.props.onPress()
    })
    expect(calls).toEqual([call])
    expect(labelled(rendered, absent)).toHaveLength(0)
  })

  it.each([false, true])('keeps navigation enabled during file I/O (embedded: %s)', (embedded) => {
    const onBack = vi.fn()
    const onClose = vi.fn()
    const rendered = render(embedded, { onBack, onClose }, true)
    const navigation = labelled(rendered, embedded ? 'Close source control' : 'Back to session').at(
      0
    )
    expect(navigation?.props.disabled).not.toBe(true)
    expect(labelled(rendered, 'Refresh source control').at(0)?.props.disabled).toBe(true)
    act(() => {
      navigation?.props.onPress()
    })
    expect(embedded ? onClose : onBack).toHaveBeenCalledTimes(1)
    expect(embedded ? onBack : onClose).not.toHaveBeenCalled()
  })
})
