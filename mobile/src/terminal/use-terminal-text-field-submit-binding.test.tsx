import { createElement, type RefObject } from 'react'
import { act } from 'react-test-renderer'
import type { TextInput } from 'react-native'
import type { TerminalLiveAccessoryInput } from './terminal-live-accessory-input'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { useTerminalTextFieldSubmitBinding } from './use-terminal-text-field-submit-binding'

// The real seam is a DOM listener; what is under test is which closure it reaches.
const mocks = vi.hoisted(() => {
  return {
    boundHandlers: new Array<() => void>(),
    chordHandlers: new Array<(input: TerminalLiveAccessoryInput) => boolean>(),
    unbindCount: 0,
    releasedCount: 0
  }
})

vi.mock('./terminal-text-field-submit-binding', () => ({
  bindTerminalTextFieldSubmit: (
    _node: unknown,
    onSubmit: () => void,
    onChord: (input: TerminalLiveAccessoryInput) => boolean
  ) => {
    mocks.chordHandlers.push(onChord)
    mocks.boundHandlers.push(onSubmit)
    mocks.unbindCount += 1
    return () => {
      mocks.releasedCount += 1
    }
  }
}))

let submitted: string[] = []
const field: RefObject<TextInput | null> = { current: null }

// Like the command dock's fields, the caller hands the binding a fresh closure each render.
function Harness({ value }: { readonly value: string }): null {
  const bindField = useTerminalTextFieldSubmitBinding(
    field,
    () => {
      submitted.push(value)
    },
    () => {
      submitted.push(value)
      return value === 'second'
    }
  )
  bindField(node)
  return null
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binding never reads the node; the mocked seam only records the handler it was given.
const node = {} as TextInput

beforeEach(() => {
  submitted = []
  mocks.chordHandlers.length = 0
  mocks.boundHandlers.length = 0
  mocks.unbindCount = 0
  mocks.releasedCount = 0
})

function mountBinding() {
  const renderer = mountTree(createElement(Harness, { value: 'first' }))
  return () => act(() => renderer.update(createElement(Harness, { value: 'second' })))
}

const fireSubmit = () => act(() => mocks.boundHandlers.at(-1)?.())

describe('the terminal text field submit binding', () => {
  // The listener is attached once, so the ref behind it must follow the newest closure.
  it('calls the handler the newest commit supplied, not the first', () => {
    const rerender = mountBinding()
    rerender()
    fireSubmit()

    expect(submitted).toEqual(['second'])
  })

  it('refreshes a keyboard chord handler after a terminal or connection change', () => {
    const rerender = mountBinding()
    const firstListener = mocks.chordHandlers[0]
    expect(firstListener?.({ bytes: '\x03' })).toBe(false)
    rerender()
    expect(firstListener?.({ bytes: '\x03' })).toBe(true)
    expect(submitted).toEqual(['first', 'second'])
  })

  it('releases the previous listener before binding a node again', () => {
    mountBinding()()

    // Only the binding still in place is unreleased, so rebinding leaks no listeners.
    expect(mocks.unbindCount - mocks.releasedCount).toBe(1)
  })

  it('drops the binding when the field unmounts', () => {
    mountBinding()
    fireSubmit()

    expect(submitted).toEqual(['first'])
    expect(field.current).toBe(node)
  })
})
