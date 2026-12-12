// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement, useRef } from 'react'
import { createPortal } from 'react-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { CodeBlock } from '../markdown/blocks/CodeBlock'
import { CHAT_APPEARANCE_CLASS, ChatAppearanceContext } from '../chat-appearance-style'
import { DirectiveVisualFrame } from '../visuals/DirectiveVisualFrame'
import { ChatFullSizeButton, useChatFullSizeLiveSlot } from './ChatFullSize'

afterEach(cleanup)

const LONG_LINE = 'x'.repeat(140)
const appearance = {
  colorScheme: 'dark',
  '--chat-font-size': '18px',
  '--chat-ui-font-size': '16px',
  '--chat-code-font-size': '14px',
  '--chat-content-max-width': '48rem'
} as const

const CODE = Array.from({ length: 30 }, (_, at) => `line ${at + 1} ${LONG_LINE}`).join('\n')

function codeBlock(isIncomplete: boolean) {
  return createElement(CodeBlock, { code: CODE, language: '', isIncomplete })
}

it('opens a code block whole at full size with Copy, and Escape returns focus to its button', async () => {
  render(codeBlock(false))
  const trigger = screen.getByRole('button', { name: 'Open full size' })

  fireEvent.click(trigger)
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByRole('button', { name: 'Copy' })).toBeTruthy()
  // the full-size copy draws every line and offers neither a fold nor a second expand
  expect(dialog.textContent).toContain('line 30')
  expect(within(dialog).queryByRole('button', { name: /Show all/ })).toBeNull()
  expect(within(dialog).queryByRole('button', { name: 'Open full size' })).toBeNull()

  fireEvent.keyDown(dialog, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.activeElement).toBe(trigger)
  // the inline block stayed mounted, still folded
  expect(screen.getByRole('button', { name: 'Show all 30 lines' })).toBeTruthy()
})

it('closes a code block from its Close button and returns focus to the trigger', async () => {
  render(codeBlock(false))
  const trigger = screen.getByRole('button', { name: 'Open full size' })

  fireEvent.click(trigger)
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.activeElement).toBe(trigger)
})

function LiveVisual() {
  const live = useChatFullSizeLiveSlot()
  const scope: { current: HTMLDivElement | null } = useRef(null)
  return createElement(
    'div',
    { ref: scope },
    createElement(ChatFullSizeButton, {
      title: 'Chart',
      onDialogHostChange: live.onDialogHostChange
    }),
    createElement('div', { ref: live.inlineHostRef }),
    live.inlineHost &&
      createPortal(
        createElement(DirectiveVisualFrame, {
          document: { revision: 'r1', html: 'chart', path: '/v' },
          title: 'Chart',
          themeScope: scope,
          onRetired: () => undefined
        }),
        live.inlineHost
      )
  )
}

it('moves the one sandboxed frame into full size and back instead of starting a second session', async () => {
  render(createElement(LiveVisual))
  const trigger = screen.getByRole('button', { name: 'Open full size' })
  const frame = await screen.findByTitle('Chart')
  expect(frame.tagName).toBe('IFRAME')
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
  // SAFETY: feature-detected at runtime; older lib.dom types may not declare moveBefore.
  const platformMoves =
    typeof (document.body as Node & { moveBefore?: unknown }).moveBefore === 'function'
  const expectPresented = function (dialog: HTMLElement): void {
    expect(document.contains(frame)).toBe(true)
    expect(screen.getByTitle('Chart')).toBe(frame)
    if (platformMoves) {
      expect(dialog.contains(frame)).toBe(true)
    } else {
      expect(frame.parentElement?.style.position).toBe('fixed')
    }
  }

  fireEvent.click(trigger)
  const dialog = await screen.findByRole('dialog')
  // The very same frame node, still the only one in the document, presented by the dialog:
  // moved inside it where the platform moves nodes state-preservingly, else pinned over it
  // in place, so its browsing context is never restarted either way.
  await waitFor(function () {
    expectPresented(dialog)
  })
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
  expect(screen.queryAllByTitle('Chart')).toHaveLength(1)

  fireEvent.keyDown(dialog, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.activeElement).toBe(trigger)
  // Back inline, untouched: same node, same single sandboxed frame.
  expect(document.contains(frame)).toBe(true)
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
  expect(frame.parentElement?.style.position).not.toBe('fixed')
  const srcdoc = frame.getAttribute('srcdoc')

  // Reopening moves that same frame again; its document is not resolved or loaded twice.
  fireEvent.click(trigger)
  const reopened = await screen.findByRole('dialog')
  await waitFor(function () {
    expectPresented(reopened)
  })
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
  expect(frame.getAttribute('srcdoc')).toBe(srcdoc)
  // Live mode focuses the dialog itself on open, so Escape reaches it instead of the frame.
  await waitFor(() => expect(document.activeElement).toBe(reopened))

  fireEvent.click(within(reopened).getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.activeElement).toBe(trigger)
  expect(document.contains(frame)).toBe(true)
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
  expect(frame.getAttribute('srcdoc')).toBe(srcdoc)
  expect(frame.parentElement?.style.position).not.toBe('fixed')
})

it('offers no full-size view while the fence is still being written', () => {
  render(codeBlock(true))
  expect(screen.queryByRole('button', { name: 'Open full size' })).toBeNull()
})

it('draws the non-live block once per open and not at all while closed', async () => {
  const draw = vi.fn(() => createElement('p', null, 'whole block'))
  render(<ChatFullSizeButton title="Code">{draw}</ChatFullSizeButton>)
  const trigger = screen.getByRole('button', { name: 'Open full size' })
  expect(draw).toHaveBeenCalledTimes(0)
  expect(screen.queryByText('whole block')).toBeNull()

  fireEvent.click(trigger)
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('whole block')).toBeTruthy()
  expect(draw).toHaveBeenCalledTimes(1)

  fireEvent.keyDown(dialog, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.queryByText('whole block')).toBeNull()
  expect(draw).toHaveBeenCalledTimes(1)

  fireEvent.click(trigger)
  await screen.findByRole('dialog')
  expect(draw).toHaveBeenCalledTimes(2)
})

it("draws the whole full-size dialog, title bar included, in the chat's appearance", async () => {
  render(
    <ChatAppearanceContext.Provider value={appearance}>
      <CodeBlock code={CODE} language="" isIncomplete={false} />
    </ChatAppearanceContext.Provider>
  )
  fireEvent.click(screen.getByRole('button', { name: 'Open full size' }))
  const dialog = await screen.findByRole('dialog')
  expect(dialog.classList.contains(CHAT_APPEARANCE_CLASS)).toBe(true)
  expect(dialog.getAttribute('data-native-chat-scheme')).toBe('dark')
})
