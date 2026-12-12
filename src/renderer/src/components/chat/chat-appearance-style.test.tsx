// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  CHAT_APPEARANCE_CLASS,
  ChatAppearanceContext,
  useChatAppearanceScopeProps,
  type ChatAppearanceStyle
} from './chat-appearance-style'

afterEach(cleanup)

const appearance: ChatAppearanceStyle = {
  colorScheme: 'dark',
  '--chat-font-size': '18px',
  '--chat-ui-font-size': '16px',
  '--chat-code-font-size': '14px',
  '--chat-content-max-width': '48rem'
}

function Menu(): React.JSX.Element {
  const scope = useChatAppearanceScopeProps('w-52')
  return (
    <DropdownMenu open>
      <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
      <DropdownMenuContent {...scope}>
        <DropdownMenuItem>Copy</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

describe('the chat appearance scope on portaled surfaces', () => {
  // the menu portals out of the chat's subtree, so only its own props can carry the scope
  it("re-opens the chat's text size and scheme on a menu portaled out of the chat", () => {
    render(
      <ChatAppearanceContext.Provider value={appearance}>
        <Menu />
      </ChatAppearanceContext.Provider>
    )
    const menu = screen.getByRole('menu')
    expect(menu.classList.contains(CHAT_APPEARANCE_CLASS)).toBe(true)
    expect(menu.classList.contains('w-52')).toBe(true)
    expect(menu.getAttribute('data-native-chat-scheme')).toBe('dark')
    expect(menu.style.getPropertyValue('--chat-font-size')).toBe('18px')
  })

  it('leaves a menu outside any chat with only its own class', () => {
    render(<Menu />)
    const menu = screen.getByRole('menu')
    expect(menu.classList.contains(CHAT_APPEARANCE_CLASS)).toBe(false)
    expect(menu.classList.contains('w-52')).toBe(true)
    expect(menu.hasAttribute('data-native-chat-scheme')).toBe(false)
  })
})
