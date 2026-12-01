// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearNativeChatComposerDraftsForTests,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/components/native-chat/native-chat-composer-draft-store'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/components/native-chat/native-chat-composer-draft-storage'
import { Composer } from './Composer'
import type { SessionOptionDescriptor } from '../../../../../shared/native-chat-session-options'
import type { ComposerProps, ComposerQueue, ComposerSettings } from './composer-types'
import type { ComposerImage } from './use-composer-attachments'

const mocks = vi.hoisted(() => {
  const images: ComposerImage[] = []
  return {
    attachments: {
      images,
      removeImage: () => {},
      pickAttachments: () => {},
      takePaste: () => false,
      flushPendingAttachments: () => {}
    }
  }
})

vi.mock('./use-composer-attachments', () => ({ useComposerAttachments: () => mocks.attachments }))
vi.mock('./Mentions', () => ({ useFileSearch: () => ({ items: [], unavailable: false }) }))
vi.mock('./QueuedList', () => ({ QueuedList: () => <div data-testid="queue" /> }))

const SCOPE = 'agent-session:composer-test'

const queue: ComposerQueue = {
  cards: [{ messageId: 'q1', position: 1, text: 'later', state: 'waiting', hold: 'turn' }],
  queueCapable: true,
  clearCapable: true,
  pause: null,
  resume: vi.fn(),
  clear: vi.fn(),
  queuePending: null,
  pending: () => null,
  steer: vi.fn(),
  remove: vi.fn(),
  editCapable: true,
  editor: undefined,
  edit: vi.fn(),
  steerNewest: () => false
}
const select = (
  id: string,
  label: string,
  currentValue: string,
  choices: [value: string, label: string][]
): SessionOptionDescriptor => ({
  id,
  label,
  kind: {
    type: 'select',
    currentValue,
    choices: choices.map(([value, choiceLabel]) => ({ value, label: choiceLabel }))
  },
  valueSource: 'applied',
  transport: 'agent-session',
  settable: true
})

const EFFORTS: [string, string][] = [
  ['low', 'Low'],
  ['medium', 'Medium'],
  ['high', 'High'],
  ['max', 'Max']
]

const pickerSnapshot = (mode: string): SessionOptionDescriptor[] => [
  select('model', 'Model', 'opus', [
    ['opus', 'Opus 5.5'],
    ['haiku', 'Haiku 5.5']
  ]),
  select('effort', 'Effort', 'max', EFFORTS),
  select('permissionMode', 'Permissions', mode, [
    ['plan', 'Plan'],
    ['ask', 'Ask'],
    ['accept-edits', 'Accept edits'],
    ['auto', 'Auto'],
    ['full-access', 'Full access']
  ])
]

/** A session whose writes land in the next snapshot; Haiku tops out at High and reports Medium. */
function pickerSession(initial: SessionOptionDescriptor[]) {
  let snapshot = initial
  const listeners = new Set<(next: SessionOptionDescriptor[]) => void>()
  const setOption = vi.fn(async (id: string, value: string | boolean) => {
    snapshot = snapshot.map((descriptor) => {
      if (descriptor.kind.type !== 'select') {
        return descriptor
      }
      if (descriptor.id === id) {
        return { ...descriptor, kind: { ...descriptor.kind, currentValue: String(value) } }
      }
      if (id === 'model' && value === 'haiku' && descriptor.id === 'effort') {
        return select('effort', 'Effort', 'medium', EFFORTS.slice(0, 3))
      }
      return descriptor
    })
    listeners.forEach((listener) => listener(snapshot))
    return true
  })
  const settings: ComposerSettings = {
    surface: {
      getSnapshot: () => snapshot,
      setOption: vi.fn(),
      invokeAction: vi.fn(),
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    },
    setOption
  }
  return { settings, setOption }
}

function setup(overrides: Partial<ComposerProps> = {}, draft = 'hello') {
  if (draft !== '') {
    updateNativeChatComposerDraft(SCOPE, { text: draft }, 'immediate')
  }
  const onSubmit = vi.fn()
  const view = render(
    <Composer mode="chat" draftScopeKey={SCOPE} onSubmit={onSubmit} {...overrides} />
  )
  const content = view.container.querySelector('.cm-content')
  if (!(content instanceof HTMLElement)) {
    throw new Error('the editor did not mount')
  }
  return { onSubmit, content, ...view }
}

function press(target: HTMLElement, init: KeyboardEventInit & { keyCode?: number }) {
  const { keyCode, ...rest } = init
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...rest })
  if (keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { value: keyCode })
  }
  act(() => {
    target.dispatchEvent(event)
  })
}

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 80)))

beforeEach(() => {
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
})

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
})

describe('Composer modes', () => {
  it('shows the queue and the model and mode chips, in that order, in chat mode', () => {
    setup({ queue, settings: pickerSession(pickerSnapshot('ask')).settings })
    expect(screen.getByTestId('queue')).toBeTruthy()
    const chips = screen.getAllByRole('button', { name: /^(Model and effort|Permission mode):/ })
    expect(chips.map((chip) => chip.getAttribute('aria-label'))).toEqual([
      'Model and effort: Opus 5.5 · Max',
      'Permission mode: Ask'
    ])
  })

  it('hides the queue and the chips in terminal mode', () => {
    setup({
      mode: 'terminal',
      queue,
      settings: pickerSession(pickerSnapshot('ask')).settings,
      planModeAvailable: true
    })
    expect(screen.queryByTestId('queue')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Model and effort:/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Permission mode:/ })).toBeNull()
  })
})

describe('Composer Shift+Tab', () => {
  it('moves to the next mode, wrapping from Auto to Plan', () => {
    const { settings, setOption } = pickerSession(pickerSnapshot('auto'))
    const { content } = setup({ settings, planModeAvailable: true })
    press(content, { key: 'Tab', keyCode: 9, shiftKey: true })
    expect(setOption).toHaveBeenCalledWith('permissionMode', 'plan')
  })

  it('never lands on Full access', () => {
    const { settings, setOption } = pickerSession(pickerSnapshot('accept-edits'))
    const { content } = setup({ settings, planModeAvailable: false })
    press(content, { key: 'Tab', keyCode: 9, shiftKey: true })
    press(content, { key: 'Tab', keyCode: 9, shiftKey: true })
    expect(setOption.mock.calls.map(([, value]) => value)).toEqual(['auto', 'ask'])
  })

  it('says so when the mode cannot be changed', () => {
    const snapshot = pickerSnapshot('ask').map((descriptor) =>
      descriptor.id === 'permissionMode' ? { ...descriptor, settable: false } : descriptor
    )
    const { settings, setOption } = pickerSession(snapshot)
    const { content } = setup({ settings })
    press(content, { key: 'Tab', keyCode: 9, shiftKey: true })
    expect(setOption).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe(
      'Permission modes are not available right now.'
    )
  })
})

describe('Composer picker commands', () => {
  async function submitCommand(command: string, session = pickerSession(pickerSnapshot('ask'))) {
    const view = setup({ settings: session.settings, planModeAvailable: true }, command)
    press(view.content, { key: 'Enter', keyCode: 13 })
    await settle()
    return { ...view, ...session }
  }

  it('applies /mode plan locally and never sends it as a message', async () => {
    const { onSubmit, setOption } = await submitCommand('/mode plan')
    expect(setOption).toHaveBeenCalledWith('permissionMode', 'plan')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens the mode chip on a bare /mode', async () => {
    const { onSubmit } = await submitCommand('/mode')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Permission mode' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Ask' })).toHaveFocus()
  })

  it('opens the model chip on the current effort for a bare /effort', async () => {
    await submitCommand('/effort')
    expect(screen.getByRole('dialog', { name: 'Model and effort' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Max' })).toHaveFocus()
  })

  it('opens the chip with the error when an argument matches nothing', async () => {
    const { onSubmit, setOption } = await submitCommand('/effort ultra')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(setOption).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe("No effort called 'ultra' for Opus 5.5")
  })

  it('sends other slash text as a message', async () => {
    const { onSubmit } = await submitCommand('/modelling notes')
    expect(onSubmit).toHaveBeenCalledWith('/modelling notes', [])
  })

  it('carries effort across a /model switch and tells the user what it became', async () => {
    const { onSubmit, setOption } = await submitCommand('/model haiku')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(setOption.mock.calls).toEqual([
      ['model', 'haiku'],
      ['effort', 'high']
    ])
    fireEvent.click(screen.getByRole('button', { name: /^Model and effort:/ }))
    expect(screen.getByRole('status').textContent).toBe('Effort is High for Haiku 5.5')
  })

  it('applies an argument command with an image attached and keeps the image', async () => {
    mocks.attachments.images.push({ id: 'img', path: '/tmp/a.png' })
    const draftImages = [{ id: 'img', path: '/tmp/a.png' }]
    updateNativeChatComposerDraft(SCOPE, { images: draftImages }, 'immediate')
    try {
      const { onSubmit, setOption } = await submitCommand('/effort high')
      expect(onSubmit).not.toHaveBeenCalled()
      expect(setOption).toHaveBeenCalledWith('effort', 'high')
      expect(readNativeChatComposerDraft(SCOPE).text).toBe('')
      expect(readNativeChatComposerDraft(SCOPE).images).toEqual(draftImages)
    } finally {
      mocks.attachments.images.length = 0
    }
  })

  it('still carries effort when the chip closes before the model write reports', async () => {
    const session = pickerSession(pickerSnapshot('ask'))
    const accepted = session.setOption.getMockImplementation()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    session.setOption.mockImplementation(async (id, value) => {
      if (id === 'model') {
        await gate
      }
      return accepted ? await accepted(id, value) : false
    })
    setup({ settings: session.settings, planModeAvailable: true }, '')
    const chip = screen.getByRole('button', { name: /^Model and effort:/ })
    fireEvent.click(chip)
    fireEvent.click(screen.getByRole('radio', { name: 'Haiku 5.5' }))
    fireEvent.click(chip)
    expect(screen.queryByRole('dialog')).toBeNull()
    release()
    await settle()
    expect(session.setOption.mock.calls).toEqual([
      ['model', 'haiku'],
      ['effort', 'high']
    ])
  })

  it('shows the effort the agent reports when it refuses the carried write', async () => {
    const session = pickerSession(pickerSnapshot('ask'))
    const accepted = session.setOption.getMockImplementation()
    session.setOption.mockImplementation(async (id, value) =>
      id === 'effort' ? false : accepted ? await accepted(id, value) : false
    )
    await submitCommand('/model haiku', session)
    fireEvent.click(screen.getByRole('button', { name: /^Model and effort:/ }))
    expect(screen.getByRole('status').textContent).toBe('Effort is Medium for Haiku 5.5')
  })
})

describe('Composer sending', () => {
  it('sends the draft on Enter and clears it once the caller takes it', async () => {
    const { onSubmit, content } = setup()
    press(content, { key: 'Enter', keyCode: 13 })
    await settle()
    expect(onSubmit).toHaveBeenCalledWith('hello', [])
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('')
  })

  it('keeps the draft when the caller refuses the message', async () => {
    const { onSubmit, content } = setup()
    onSubmit.mockReturnValue(false)
    press(content, { key: 'Enter', keyCode: 13 })
    await settle()
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('hello')
  })

  it('passes a steer intent when the steer chord sends a draft in chat', async () => {
    const { onSubmit, content } = setup({ queue, working: true })
    press(content, { key: 'Enter', keyCode: 13, metaKey: true })
    await settle()
    expect(onSubmit).toHaveBeenCalledWith('hello', [], { intent: 'steer' })
  })

  it('treats the steer chord as a plain send in terminal mode', async () => {
    const { onSubmit, content } = setup({ mode: 'terminal' })
    press(content, { key: 'Enter', keyCode: 13, metaKey: true })
    await settle()
    expect(onSubmit).toHaveBeenCalledWith('hello', [])
  })

  it('does not send on Shift+Enter', async () => {
    const { onSubmit, content } = setup()
    press(content, { key: 'Enter', keyCode: 13, shiftKey: true })
    await settle()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('does not send while an IME composition is live, and sends once it has ended', async () => {
    const { onSubmit, content } = setup()
    act(() => {
      content.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    })
    press(content, { key: 'Enter', keyCode: 229, isComposing: true })
    await settle()
    expect(onSubmit).not.toHaveBeenCalled()

    act(() => {
      content.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      content.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
    })
    await settle()
    press(content, { key: 'Enter', keyCode: 13 })
    await settle()
    expect(onSubmit).toHaveBeenCalledWith('hello', [])
  })
})

describe('Composer in a quarantined terminal dock', () => {
  it('holds sends and says why', async () => {
    const { onSubmit, content } = setup({
      mode: 'terminal',
      quarantined: true,
      quarantineReason: 'Paused while the terminal reattaches.'
    })
    expect(screen.getByRole('status').textContent).toBe('Paused while the terminal reattaches.')
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    press(content, { key: 'Enter', keyCode: 13 })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await settle()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('hello')
  })
})

describe('Composer focus', () => {
  it('takes focus back when the window regains it with nothing focused', () => {
    const { content } = setup({ mode: 'terminal', autoFocus: true })
    expect(content.contains(document.activeElement)).toBe(true)
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
    expect(content.contains(document.activeElement)).toBe(false)
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(content.contains(document.activeElement)).toBe(true)
  })
})
