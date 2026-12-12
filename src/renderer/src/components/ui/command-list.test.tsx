// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from './command'

if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {}
}

class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function suggestionsTree(listId: string | undefined, withInput: boolean) {
  return createElement(
    Command,
    { shouldFilter: false },
    withInput ? createElement(CommandInput, { placeholder: 'Search' }) : null,
    createElement(
      CommandList,
      listId === undefined ? null : { id: listId },
      createElement(
        CommandGroup,
        null,
        createElement(CommandItem, { value: 'alpha' }, 'Alpha'),
        createElement(CommandItem, { value: 'beta' }, 'Beta')
      )
    )
  )
}

describe('CommandList id', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('puts a caller-supplied id on the rendered listbox and keeps keyboard selection', () => {
    render(suggestionsTree('address-listbox', true))

    const list = screen.getByRole('listbox')
    expect(list.id).toBe('address-listbox')
    expect(document.getElementById('address-listbox')).toBe(list)

    const input = screen.getByRole('combobox')
    expect(input.getAttribute('aria-controls')).toBe('address-listbox')

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(2)
    const selected = options[1]
    expect(selected).toBeDefined()
    expect(selected).toHaveAttribute('aria-selected', 'true')
    expect(selected?.id).not.toBe('')
    expect(list.getAttribute('aria-activedescendant')).toBe(selected?.id)
  })

  it('keeps cmdk generated id linkage when no id is supplied', () => {
    render(suggestionsTree(undefined, true))

    const list = screen.getByRole('listbox')
    expect(list.id).not.toBe('')
    expect(document.getElementById(list.id)).toBe(list)
    expect(screen.getByRole('combobox').getAttribute('aria-controls')).toBe(list.id)
  })
})
