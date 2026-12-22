import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { AppUpdateCard } from './AppUpdateCard'

describe('AppUpdateCard', () => {
  function render() {
    const onPress = vi.fn()
    const onDismiss = vi.fn()
    const { root } = mountTree(
      createElement(AppUpdateCard, { version: '0.0.51', onPress, onDismiss })
    )
    const texts = root
      .findAll((node) => String(node.type) === 'Text')
      .flatMap((node) => node.children.filter((child) => typeof child === 'string'))
    return { root, texts, onPress, onDismiss }
  }

  it('says which version is available and how to get it, with a monochrome glyph', () => {
    const { root, texts } = render()
    expect(texts).toEqual(['Quirky 0.0.51 is available', 'Tap to update'])
    expect(root.find((node) => String(node.type) === 'ArrowUpFromLine').props.color).toBe('#eceef2')
  })

  it('opens the update from the card body and dismisses from the X', () => {
    const { root, onPress, onDismiss } = render()
    const [body, dismiss] = root.findAll((node) => String(node.type) === 'Pressable')
    expect(dismiss.props.accessibilityLabel).toBe('Dismiss Quirky 0.0.51 update')
    act(() => body.props.onPress())
    expect(onPress).toHaveBeenCalledTimes(1)
    expect(onDismiss).not.toHaveBeenCalled()
    act(() => dismiss.props.onPress())
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
