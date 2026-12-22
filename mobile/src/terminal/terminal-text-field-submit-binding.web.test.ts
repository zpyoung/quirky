// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import type { TextInput } from 'react-native'
import { hostOs } from '../platform/host-os'
import { bindTerminalTextFieldSubmit } from './terminal-text-field-submit-binding'
import { bindTerminalTextFieldSubmit as bindOnWeb } from './terminal-text-field-submit-binding.web'

vi.mock('../platform/host-os', () => ({ hostOs: vi.fn(() => 'android') }))

/** A ref holding whatever the platform hands back, which on RN Web is the DOM node. */
const asField = (node: unknown): TextInput | null =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the point of these cases is that a DOM node is what the native signature receives on RN Web, which is the mismatch this sibling exists for.
  node as TextInput | null

function mountField(): HTMLInputElement {
  const field = document.createElement('input')
  document.body.append(field)
  return field
}

function sendBeforeInput(field: HTMLElement, inputType: string): InputEvent {
  const event = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType })
  field.dispatchEvent(event)
  return event
}

describe('the native submit binding', () => {
  it('binds nothing, because the editor action already fires onSubmitEditing', () => {
    const onSubmit = vi.fn()
    const field = mountField()

    const unbind = bindTerminalTextFieldSubmit(asField(field), onSubmit)
    sendBeforeInput(field, 'insertLineBreak')

    expect(onSubmit).not.toHaveBeenCalled()
    expect(() => unbind()).not.toThrow()
  })
})

describe('the web sibling', () => {
  it('commits the field value even if WebKit sends no later input event', () => {
    const submit = vi.fn()
    const commit = vi.fn()
    const field = mountField()
    const unbind = bindOnWeb(asField(field), submit, undefined, commit)
    field.dispatchEvent(new Event('compositionstart'))
    field.value = '日本語'
    field.dispatchEvent(new Event('compositionend'))
    expect(commit).toHaveBeenCalledExactlyOnceWith('日本語')
    expect(submit).not.toHaveBeenCalled()
    unbind()
    field.remove()
  })

  // RN Web renders a multiline field as a textarea, where the same keystroke is a paragraph; an
  // `insertCompositionText` Enter belongs to the IME still choosing a candidate.
  it.each([
    [
      'submits on the line break the browser reports, and cancels it',
      'input',
      'insertLineBreak',
      1
    ],
    ['submits a multiline field on its paragraph break', 'textarea', 'insertParagraph', 1],
    ['leaves a composition commit alone', 'input', 'insertCompositionText', 0],
    ['ignores ordinary typing', 'input', 'insertText', 0],
    ['leaves a node that is not a field alone', 'div', 'insertLineBreak', 0]
  ] as const)('%s', (_name, tag, inputType, submits) => {
    const onSubmit = vi.fn()
    const field = document.createElement(tag)
    document.body.append(field)
    bindOnWeb(asField(field), onSubmit)

    const event = sendBeforeInput(field, inputType)

    expect(onSubmit).toHaveBeenCalledTimes(submits)
    expect(event.defaultPrevented).toBe(submits === 1)
  })

  it('stops listening once the field is unbound', () => {
    const onSubmit = vi.fn()
    const field = mountField()

    bindOnWeb(asField(field), onSubmit)()
    sendBeforeInput(field, 'insertLineBreak')

    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('tolerates a field that never mounted', () => {
    expect(() => bindOnWeb(asField(null), vi.fn())()).not.toThrow()
  })
})

describe('live terminal keyboard chords', () => {
  function setup(accept = true) {
    const field = mountField()
    const onChord = vi.fn(() => accept)
    const unbind = bindOnWeb(asField(field), vi.fn(), onChord)
    const key = (name: string, options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key: name,
        ...options
      })
      // happy-dom treats every Alt as AltGraph; browsers report them separately.
      vi.spyOn(event, 'getModifierState').mockReturnValue(false)
      field.dispatchEvent(event)
      return event
    }
    return { field, onChord, unbind, key }
  }

  it.each([
    ['c', { ctrlKey: true }, '\x03'],
    ['Escape', {}, '\x1b'],
    ['Tab', {}, '\t'],
    ['Tab', { shiftKey: true }, '\x1b[Z'],
    ['ArrowUp', {}, '\x1b[A'],
    ['ArrowLeft', { ctrlKey: true }, '\x1b[1;5D'],
    ['b', { altKey: true }, '\x1bb']
  ])('claims %s once before RNWeb can resend it', (name, options, bytes) => {
    const { field, onChord, key } = setup()
    const parentKey = vi.fn()
    field.parentElement?.addEventListener('keydown', parentKey, { once: true })
    expect(key(name, options).defaultPrevented).toBe(true)
    expect(onChord).toHaveBeenCalledExactlyOnceWith({ bytes })
    expect(parentKey).not.toHaveBeenCalled()
  })

  it.each([
    ['a', {}],
    ['Enter', {}],
    ['Backspace', {}],
    ['Delete', {}],
    ['c', { ctrlKey: true, isComposing: true }],
    ['c', { ctrlKey: true, keyCode: 229 }],
    ['c', { ctrlKey: true, altKey: true }],
    ['c', { metaKey: true }],
    [' ', { ctrlKey: true }],
    ['1', { ctrlKey: true }]
  ])('leaves %s input and IME/platform shortcuts alone', (name, options) => {
    const { onChord, key } = setup()
    expect(key(name, options).defaultPrevented).toBe(false)
    expect(onChord).not.toHaveBeenCalled()
  })

  it('preserves an active composition even if the key event omits its flag', () => {
    const { field, onChord, key } = setup()
    field.dispatchEvent(new Event('compositionstart'))
    expect(key('Escape').defaultPrevented).toBe(false)
    field.dispatchEvent(new Event('compositionend'))
    expect(key('Escape').defaultPrevented).toBe(true)
    expect(onChord).toHaveBeenCalledTimes(1)
  })

  it('leaves AltGraph text entry to the IME', () => {
    const { field, onChord } = setup()
    const event = new KeyboardEvent('keydown', { key: 'q', altKey: true, cancelable: true })
    vi.spyOn(event, 'getModifierState').mockReturnValue(true)
    field.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(onChord).not.toHaveBeenCalled()
  })

  it.each(['ios', 'web'] as const)('leaves %s keyboard handling unchanged', (os) => {
    vi.mocked(hostOs).mockReturnValueOnce(os)
    const { key, onChord } = setup()
    expect(key('Tab').defaultPrevented).toBe(false)
    expect(key('c', { ctrlKey: true }).defaultPrevented).toBe(false)
    expect(onChord).not.toHaveBeenCalled()
  })

  it('does not swallow keys when the current terminal cannot send', () => {
    const { key } = setup(false)
    expect(key('Tab').defaultPrevented).toBe(false)
  })

  it('removes control listeners when the field unmounts', () => {
    const { onChord, unbind, key } = setup()
    unbind()
    expect(key('Escape').defaultPrevented).toBe(false)
    expect(onChord).not.toHaveBeenCalled()
  })
})
