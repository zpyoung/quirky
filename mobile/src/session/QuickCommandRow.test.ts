import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalQuickCommand } from '../../../src/shared/terminal-quick-command-types'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import { QuickCommandRow } from './QuickCommandRow'

const clipboard = vi.hoisted(() => ({ setStringAsync: vi.fn(() => Promise.resolve(true)) }))
const haptics = vi.hoisted(() => ({ notificationAsync: vi.fn(() => Promise.resolve()) }))

vi.mock('expo-clipboard', () => clipboard)

vi.mock('expo-haptics', () => ({
  ...haptics,
  performAndroidHapticsAsync: vi.fn(() => Promise.resolve()),
  AndroidHaptics: { Reject: 'reject' },
  NotificationFeedbackType: { Error: 'error', Success: 'success' }
}))

vi.mock('../components/MobileAgentIcon', () => ({ MobileAgentIcon: 'MobileAgentIcon' }))

const COMMAND: TerminalQuickCommand = {
  id: 'qc-1',
  label: 'Run tests',
  command: 'run the tests',
  appendEnter: true
}

// A row says a copy was refused on its own control, and by haptic, instead of with a toast.
describe('the quick-command row when the pasteboard refuses the text', () => {
  beforeEach(() => {
    clipboard.setStringAsync.mockReset()
    haptics.notificationAsync.mockReset()
    haptics.notificationAsync.mockImplementation(() => Promise.resolve())
  })

  // Every label the button can carry, since the copy state is what changes it.
  const COPY_LABELS = new Set([
    `Copy ${COMMAND.label}`,
    'Copied',
    "Couldn't copy",
    'Nothing to copy'
  ])

  function copyButton(renderer: ReactTestRenderer) {
    const button = renderer.root
      .findAll((node) => node.props.accessibilityRole === 'button')
      .find((node) => COPY_LABELS.has(String(node.props.accessibilityLabel)))
    if (button === undefined) {
      throw new Error('the row has no copy button')
    }
    return button
  }

  async function mountAndCopy(): Promise<ReactTestRenderer> {
    const renderer = await mountTreeAsync(
      createElement(QuickCommandRow, {
        command: COMMAND,
        first: true,
        onLaunch: vi.fn(),
        onEdit: vi.fn(),
        onDelete: vi.fn(),
        disabled: false
      })
    )
    await act(async () => {
      copyButton(renderer).props.onPress()
    })
    return renderer
  }

  it('says it could not copy and buzzes the error', async () => {
    clipboard.setStringAsync.mockResolvedValue(false)
    const renderer = await mountAndCopy()
    expect(copyButton(renderer).props.accessibilityLabel).toBe("Couldn't copy")
    expect(haptics.notificationAsync).toHaveBeenCalledWith('error')
  })

  it('emits nothing at all when the row is gone before the refusal arrives', async () => {
    const copy = deferredPromise<boolean>()
    clipboard.setStringAsync.mockReturnValue(copy.promise)
    const renderer = await mountAndCopy()
    act(() => renderer.unmount())
    await act(async () => copy.reject(new Error('pasteboard refused')))
    expect(haptics.notificationAsync).not.toHaveBeenCalled()
  })

  it('shows the copied label and no error buzz when the write lands', async () => {
    clipboard.setStringAsync.mockResolvedValue(true)
    const renderer = await mountAndCopy()
    expect(copyButton(renderer).props.accessibilityLabel).toBe('Copied')
    expect(haptics.notificationAsync).not.toHaveBeenCalled()
  })
})
