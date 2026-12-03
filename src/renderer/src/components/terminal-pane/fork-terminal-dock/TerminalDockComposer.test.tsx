// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComposerProps } from '../../chat/composer/composer-types'

type MockState = {
  status: { state: string }
  cancel: ReturnType<typeof vi.fn>
  sendNativeChatMessage: ReturnType<typeof vi.fn>
  sendNativeChatTypedCommand: ReturnType<typeof vi.fn>
  sendWithImages: ReturnType<typeof vi.fn>
  composer: { current: ComposerProps | null }
  draftText: { current: string }
  toastInfo: ReturnType<typeof vi.fn>
}

const mocks = vi.hoisted((): MockState => ({
  status: { state: 'waiting' },
  cancel: vi.fn(),
  sendNativeChatMessage: vi.fn(),
  sendNativeChatTypedCommand: vi.fn(),
  sendWithImages: vi.fn(),
  composer: { current: null },
  draftText: { current: '' },
  toastInfo: vi.fn()
}))

vi.mock('../../../store', () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({ agentStatusByPaneKey: { 'pane-1': mocks.status } })
}))
vi.mock('@/lib/structured-agent-session-launch-label', () => ({
  structuredAgentLabel: () => 'Claude'
}))
vi.mock('../../native-chat/use-native-chat-interactive-send', () => ({
  useNativeChatInteractiveSend: () => ({ cancel: mocks.cancel })
}))
vi.mock('../../native-chat/native-chat-runtime-send', () => ({
  sendNativeChatMessage: mocks.sendNativeChatMessage,
  sendNativeChatTypedCommand: mocks.sendNativeChatTypedCommand
}))
vi.mock('../../native-chat/native-chat-runtime-image-send', () => ({
  sendNativeChatMessageWithImageAttachments: mocks.sendWithImages
}))
// the hold reads the shared draft store; only its text matters here
vi.mock('../../native-chat/native-chat-composer-draft-store', () => ({
  readNativeChatComposerDraft: () => ({ text: mocks.draftText.current, images: [] }),
  subscribeToNativeChatComposerDraft: () => () => {}
}))
vi.mock('sonner', () => ({ toast: { info: mocks.toastInfo } }))
vi.mock('../../chat/composer/Composer', () => ({
  Composer: (props: ComposerProps) => {
    mocks.composer.current = props
    return <div data-testid="composer" data-quarantined={String(props.quarantined)} />
  }
}))

import {
  _resetTerminalInputQuarantineForTests,
  armTerminalInputQuarantine
} from '../terminal-input-quarantine'
import { TerminalDockComposer } from './TerminalDockComposer'

const baseProps = {
  ref: null,
  terminalTabId: 'tab-1',
  paneKey: 'pane-1',
  targetPtyId: 'pty-1',
  agent: 'claude' as const,
  canSend: true
}

async function submit(text: string, attachments: { path: string; previewUri: string }[] = []) {
  return mocks.composer.current?.onSubmit(text, attachments)
}

describe('TerminalDockComposer', () => {
  beforeEach(() => {
    mocks.status.state = 'waiting'
    mocks.composer.current = null
    mocks.draftText.current = ''
    vi.clearAllMocks()
    mocks.sendNativeChatMessage.mockReset().mockImplementation((_target, _text, options) => {
      options.onDeliverySettled(true)
    })
    mocks.sendWithImages
      .mockReset()
      .mockImplementation((_agent, _target, _text, _paths, options) => {
        options.onDeliverySettled(true)
      })
    mocks.sendNativeChatTypedCommand.mockReset()
  })

  afterEach(() => {
    cleanup()
    _resetTerminalInputQuarantineForTests()
  })

  it('types a sent message into the pty through the per-pty send queue', async () => {
    render(<TerminalDockComposer {...baseProps} />)

    expect(mocks.composer.current?.mode).toBe('terminal')
    await submit('hello agent')

    expect(mocks.sendNativeChatMessage).toHaveBeenCalledExactlyOnceWith(
      { terminalTabId: 'tab-1', ptyId: 'pty-1' },
      'hello agent',
      expect.any(Object)
    )
  })

  it('refuses a send while the tab is quarantined and keeps the draft', async () => {
    render(<TerminalDockComposer {...baseProps} />)
    expect(screen.getByTestId('composer')).toHaveAttribute('data-quarantined', 'false')

    act(() => armTerminalInputQuarantine('tab-1'))

    expect(screen.getByTestId('composer')).toHaveAttribute('data-quarantined', 'true')
    await expect(submit('rm -rf x')).resolves.toBe(false)
    expect(mocks.sendNativeChatMessage).not.toHaveBeenCalled()
    expect(mocks.sendWithImages).not.toHaveBeenCalled()
  })

  it('refuses a send that races ahead of the quarantine render', async () => {
    render(<TerminalDockComposer {...baseProps} />)
    const staleSubmit = mocks.composer.current?.onSubmit

    armTerminalInputQuarantine('tab-1')

    await expect(Promise.resolve(staleSubmit?.('echo hi', []))).resolves.toBe(false)
    expect(mocks.sendNativeChatMessage).not.toHaveBeenCalled()
  })

  it('sends again once the quarantine releases', async () => {
    render(<TerminalDockComposer {...baseProps} />)
    act(() => armTerminalInputQuarantine('tab-1'))
    act(() => _resetTerminalInputQuarantineForTests())

    await submit('ls')

    expect(mocks.sendNativeChatMessage).toHaveBeenCalledTimes(1)
  })

  it('holds the first send of a draft written before the pane’s pty was swapped, then sends', async () => {
    const { rerender } = render(<TerminalDockComposer {...baseProps} />)
    mocks.draftText.current = 'run the tests'

    rerender(<TerminalDockComposer {...baseProps} targetPtyId="pty-2" />)

    await expect(submit('run the tests')).resolves.toBe(false)
    expect(mocks.sendNativeChatMessage).not.toHaveBeenCalled()
    expect(mocks.toastInfo).toHaveBeenCalledTimes(1)
    await expect(submit('run the tests')).resolves.toBe(true)
    expect(mocks.sendNativeChatMessage).toHaveBeenCalledExactlyOnceWith(
      { terminalTabId: 'tab-1', ptyId: 'pty-2' },
      'run the tests',
      expect.any(Object)
    )
  })

  it('sends a draft started after the pty swap at once', async () => {
    const { rerender } = render(<TerminalDockComposer {...baseProps} />)

    rerender(<TerminalDockComposer {...baseProps} targetPtyId="pty-2" />)
    mocks.draftText.current = 'ls'

    await expect(submit('ls')).resolves.toBe(true)
    expect(mocks.toastInfo).not.toHaveBeenCalled()
  })

  it('keeps the draft when the terminal has no pty', async () => {
    render(<TerminalDockComposer {...baseProps} targetPtyId={null} />)

    expect(mocks.composer.current?.disabled).toBe(true)
    await expect(submit('hello')).resolves.toBe(false)
    expect(mocks.sendNativeChatMessage).not.toHaveBeenCalled()
  })

  it('sends attached images with the message', async () => {
    render(<TerminalDockComposer {...baseProps} />)

    await submit('look', [{ path: '/tmp/a.png', previewUri: '/tmp/a.png' }])

    expect(mocks.sendWithImages).toHaveBeenCalledExactlyOnceWith(
      'claude',
      { terminalTabId: 'tab-1', ptyId: 'pty-1' },
      'look',
      ['/tmp/a.png'],
      expect.any(Object)
    )
  })

  it('resolves true once the pty accepted the delivery', async () => {
    mocks.sendNativeChatMessage.mockImplementation((_target, _text, options) => {
      options.onDeliverySettled(true)
    })
    render(<TerminalDockComposer {...baseProps} />)

    await expect(submit('hello')).resolves.toBe(true)
  })

  it('keeps the draft when the pty refuses the delivery', async () => {
    mocks.sendNativeChatMessage.mockImplementation((_target, _text, options) => {
      options.onWriteRejected?.()
      options.onDeliverySettled(false)
    })
    render(<TerminalDockComposer {...baseProps} />)

    await expect(submit('hello')).resolves.toBe(false)
  })

  it('keeps the draft when the queue drops the send before it writes', async () => {
    mocks.sendNativeChatMessage.mockImplementation((_target, _text, options) => {
      options.onOutcome('may-not-have-sent')
    })
    render(<TerminalDockComposer {...baseProps} />)

    await expect(submit('hello')).resolves.toBe(false)
  })

  it('does not flip an accepted delivery when the submit observation is negative', async () => {
    mocks.sendNativeChatMessage.mockImplementation((_target, _text, options) => {
      options.onDeliverySettled(true)
      options.onOutcome('may-not-have-sent')
    })
    render(<TerminalDockComposer {...baseProps} />)

    await expect(submit('hello')).resolves.toBe(true)
  })

  it('keeps the draft when an image send is refused', async () => {
    mocks.sendWithImages.mockImplementation((_agent, _target, _text, _paths, options) => {
      options.onDeliverySettled(false)
    })
    render(<TerminalDockComposer {...baseProps} />)

    await expect(submit('look', [{ path: '/tmp/a.png', previewUri: '/tmp/a.png' }])).resolves.toBe(
      false
    )
  })

  it('resolves true when an accepted slash command settles', async () => {
    mocks.sendNativeChatTypedCommand.mockImplementation((_target, _text, options) => {
      options.onDeliverySettled(true)
      options.onOutcome('unobservable')
    })
    render(<TerminalDockComposer {...baseProps} agent="codex" />)

    await expect(submit('/model')).resolves.toBe(true)
  })

  it('keeps the draft when the pty refuses a slash command', async () => {
    mocks.sendNativeChatTypedCommand.mockImplementation((_target, _text, options) => {
      options.onWriteRejected?.()
      options.onDeliverySettled(false)
    })
    render(<TerminalDockComposer {...baseProps} agent="codex" />)

    await expect(submit('/model')).resolves.toBe(false)
  })

  it('keeps the draft when a slash command is cancelled before it types', async () => {
    mocks.sendNativeChatTypedCommand.mockImplementation((_target, _text, options) => {
      options.onDeliverySettled(false)
      options.onOutcome('may-not-have-sent')
    })
    render(<TerminalDockComposer {...baseProps} agent="codex" />)

    await expect(submit('/model')).resolves.toBe(false)
  })

  it('offers Stop only while the agent works, routed through the terminal cancel', () => {
    const { rerender } = render(<TerminalDockComposer {...baseProps} />)
    expect(mocks.composer.current?.working).toBe(false)

    mocks.status.state = 'working'
    rerender(<TerminalDockComposer {...baseProps} />)

    expect(mocks.composer.current?.working).toBe(true)
    mocks.composer.current?.onStop?.()
    expect(mocks.cancel).toHaveBeenCalledTimes(1)
  })
})
