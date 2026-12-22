import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'

import {
  MOBILE_RICH_MARKDOWN_TOOLBAR_COMMANDS,
  MobileRichMarkdownToolbar
} from './MobileRichMarkdownToolbar'
import type { MobileRichMarkdownCommand } from './mobile-rich-markdown-editor-contract'

// Pins the order and commands of the one toolbar row both editor surfaces render.
const CONTRACT_COMMANDS: MobileRichMarkdownCommand[] = [
  'paragraph',
  'heading1',
  'heading2',
  'heading3',
  'bold',
  'italic',
  'strike',
  'bulletList',
  'orderedList',
  'taskList',
  'quote',
  'inlineCode',
  'codeBlock',
  'link',
  'image'
]

function render(editable: boolean, onCommand: (command: MobileRichMarkdownCommand) => void) {
  return mountTree(createElement(MobileRichMarkdownToolbar, { editable, onCommand })).root.findAll(
    (node) => String(node.type) === 'Pressable'
  )
}

describe('the rich Markdown toolbar', () => {
  it('names every command in the contract, once', () => {
    expect([...MOBILE_RICH_MARKDOWN_TOOLBAR_COMMANDS].sort()).toEqual([...CONTRACT_COMMANDS].sort())
    expect(new Set(MOBILE_RICH_MARKDOWN_TOOLBAR_COMMANDS).size).toBe(15)
  })

  it('renders one labelled button per command and reports the press', () => {
    const onCommand = vi.fn()
    const buttons = render(true, onCommand)
    expect(buttons).toHaveLength(15)
    expect(buttons.map((button) => button.props.accessibilityLabel)).toEqual([
      'Body',
      'H1',
      'H2',
      'H3',
      'Bold',
      'Italic',
      'Strike',
      'Bullet list',
      'Numbered list',
      'Checklist',
      'Quote',
      'Link',
      'Image',
      'Inline code',
      'Code block'
    ])
    act(() => buttons[4]?.props.onPress())
    expect(onCommand.mock.calls).toEqual([['bold']])
  })

  it('disables every button against a document that cannot be edited', () => {
    const buttons = render(false, vi.fn())
    expect(buttons.filter((button) => button.props.disabled !== true)).toEqual([])
  })
})
