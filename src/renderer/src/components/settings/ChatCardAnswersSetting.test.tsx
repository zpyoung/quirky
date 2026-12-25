// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/constants'
import { buildSettingsNavigationMetadata } from '@/hooks/useSettingsNavigationMetadata'
import { buildCmdJSettingsResults } from '../cmd-j/palette-results'
import { TooltipProvider } from '../ui/tooltip'
import { ChatCardAnswersSetting } from './ChatCardAnswersSetting'

const refreshed = vi.hoisted(() => vi.fn(async () => []))
vi.mock('@/runtime/local-runtime-capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  refreshLocalRuntimeCapabilities: refreshed
}))
vi.mock('../../store', () => ({
  useAppStore: (selector: (state: { settingsSearchQuery: string }) => unknown) =>
    selector({ settingsSearchQuery: '' })
}))

afterEach(() => {
  cleanup()
  refreshed.mockClear()
})

describe('Answers from cards', () => {
  it.each([
    [undefined, 'true', false],
    [true, 'true', false],
    [false, 'false', true]
  ])(
    'reads saved %s as %s, and new chats learn of a change once it is saved',
    async (saved, checked, next) => {
      let finish = (): void => {}
      const updateSettings = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
      render(
        <ChatCardAnswersSetting
          settings={{ ...getDefaultSettings('/tmp'), nativeChatViewReplies: saved }}
          updateSettings={updateSettings}
          forceVisible
        />,
        { wrapper: TooltipProvider }
      )
      const toggle = screen.getByRole('switch', { name: 'Toggle answers from cards' })
      expect(toggle.getAttribute('aria-checked')).toBe(checked)

      fireEvent.click(toggle)

      expect(updateSettings).toHaveBeenCalledWith({ nativeChatViewReplies: next })
      expect(refreshed).not.toHaveBeenCalled()
      finish()
      await waitFor(() => expect(refreshed).toHaveBeenCalledOnce())
    }
  )

  it('is found from settings search, on the Chat page', () => {
    const results = buildCmdJSettingsResults(
      buildSettingsNavigationMetadata({ isMac: false, isWebClient: false, repos: [] })
    )
    expect(results.find(({ title }) => title === 'Answers from cards')).toMatchObject({
      sectionId: 'chat',
      targetSectionId: 'chat-card-answers'
    })
  })
})
