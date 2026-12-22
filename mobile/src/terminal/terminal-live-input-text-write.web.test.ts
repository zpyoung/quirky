// @vitest-environment happy-dom
import type { RefObject } from 'react'
import { describe, expect, it } from 'vitest'
import type { TextInput } from 'react-native'
import { writeTerminalLiveInputText } from './terminal-live-input-text-write'
import { writeTerminalLiveInputText as writeTerminalLiveInputTextOnWeb } from './terminal-live-input-text-write.web'
import { mountReactNativeWeb } from './terminal-react-native-web-mount.test-fixture'

/** A ref holding whatever the platform hands back, which on RN Web is the DOM node. */
const refTo = (node: unknown): RefObject<TextInput | null> => ({
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the point of these cases is that a DOM node is what the native signature receives on RN Web, which is the mismatch this sibling exists for.
  current: node as TextInput | null
})

function mountInput(): HTMLInputElement {
  const input = document.createElement('input')
  document.body.append(input)
  return input
}

describe('the native live-input write against an RN Web ref', () => {
  it('throws, because a DOM node has no setNativeProps', () => {
    expect(() => writeTerminalLiveInputText(refTo(mountInput()), 'typed')).toThrow(
      /setNativeProps is not a function/
    )
  })

  // The session route's state before a terminal attaches.
  it('writes nothing at all when the field has not mounted', () => {
    expect(() => writeTerminalLiveInputText(refTo(null), '')).not.toThrow()
  })
})

describe('the web sibling', () => {
  it('puts the text on the node the field is', () => {
    const input = mountInput()
    input.value = 'ime-preedit'

    writeTerminalLiveInputTextOnWeb(refTo(input), '')

    expect(input.value).toBe('')
  })

  it('writes a multiline field too, which RN Web renders as a textarea', () => {
    const area = document.createElement('textarea')
    document.body.append(area)

    writeTerminalLiveInputTextOnWeb(refTo(area), 'edited')

    expect(area.value).toBe('edited')
  })

  it('tolerates a field that has unmounted between the edit and the write', () => {
    expect(() => writeTerminalLiveInputTextOnWeb(refTo(null), '')).not.toThrow()
  })

  // An RN Web release that wraps the field must not get a stray `value` property.
  it('leaves a node that is not a field alone', () => {
    const div = document.createElement('div')

    writeTerminalLiveInputTextOnWeb(refTo(div), 'edited')

    expect(Object.hasOwn(div, 'value')).toBe(false)
  })
})

// The cases above build their own `<input>`; this one writes to whatever RN Web really renders.
describe('against a real react-native-web TextInput', () => {
  it('clears the field react-native-web mounted, with no render behind it', async () => {
    const { ref, container, unmount } = await mountReactNativeWeb('TextInput', {
      defaultValue: 'ime-preedit'
    })
    try {
      writeTerminalLiveInputTextOnWeb(refTo(ref.current), '')

      // Read off the document rather than the ref, so the field on screen is what changed.
      const field = container.querySelector('input')
      expect(field).toBeInstanceOf(HTMLInputElement)
      expect(field?.value).toBe('')
    } finally {
      await unmount()
    }
  })
})
