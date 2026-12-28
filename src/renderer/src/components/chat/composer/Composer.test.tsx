// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import {
  captureInsertionTarget,
  insertText
} from '@/components/dictation/dictation-insertion-target'
import { getDefaultVoiceSettings } from '../../../../../shared/constants'
import { createGlobalSettingsFixture } from '../../../../../shared/global-settings-test-fixture'
import {
  clearNativeChatComposerDraftsForTests,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/components/native-chat/native-chat-composer-draft-store'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/components/native-chat/native-chat-composer-draft-storage'
import { appendNativeChatDraftCache } from '@/components/native-chat/native-chat-draft-cache'
import { Composer } from './Composer'
import type { SessionOptionDescriptor } from '../../../../../shared/native-chat-session-options'
import type { AgentSessionSlashCommand } from '../../../../../shared/agent-session-wire'
import { composerCommandsFor, type ComposerCommand } from './composer-commands'
import type { ComposerProps, ComposerQueue, ComposerSettings } from './composer-types'
import type { ComposerImage } from './use-composer-attachments'

const mocks = vi.hoisted(() => {
  const images: ComposerImage[] = []
  return {
    attachments: {
      images,
      removeImage: () => {},
      pickAttachments: () => {},
      resolveAttachmentOwner: () => ({ kind: 'local' as const }),
      takePaste: () => false,
      flushPendingAttachments: () => {}
    }
  }
})

vi.mock('./use-composer-attachments', () => ({ useComposerAttachments: () => mocks.attachments }))
vi.mock('./Mentions', () => ({
  useFileSearch: (_workspace: unknown, query: string | null) => ({
    items: query === null ? [] : ['src/app.ts'],
    unavailable: false
  })
}))
vi.mock('./use-peer-suggestions', () => ({
  usePeerSuggestions: ({ open }: { open: boolean }) =>
    open
      ? [
          {
            id: 'peer:fable',
            group: 'Saved peers',
            label: 'fable',
            source: 'peer',
            token: 'fable',
            insert: 'pill'
          }
        ]
      : []
}))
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
  steerFirst: () => false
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
    <TooltipProvider>
      <Composer mode="chat" draftScopeKey={SCOPE} onSubmit={onSubmit} {...overrides} />
    </TooltipProvider>
  )
  const content = view.container.querySelector('.cm-content')
  if (!(content instanceof HTMLElement)) {
    throw new Error('the editor did not mount')
  }
  return { onSubmit, content, ...view }
}

function editorView(content: HTMLElement): EditorView {
  const editor = EditorView.findFromDOM(content)
  if (!editor) {
    throw new Error('the editor view was not found')
  }
  return editor
}

function replaceAsTyped(editor: EditorView, text: string) {
  act(() => {
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: text },
      selection: { anchor: text.length },
      userEvent: 'input.type'
    })
  })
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
  mocks.attachments.images = []
})

it('sends a dictated draft as voice but never marks an identical typed draft as voice', async () => {
  const before = useAppStore.getState().settings
  const settings = createGlobalSettingsFixture({
    voice: { ...getDefaultVoiceSettings(), enabled: true, spokenNativeChatReplies: true }
  })
  useAppStore.setState({ settings })
  onTestFinished(() => useAppStore.setState({ settings: before }))
  const { content, onSubmit } = setup({}, '')
  act(() => screen.getByRole('button', { name: 'Start dictation' }).focus())
  const target = captureInsertionTarget()
  if (!target) {
    throw new Error('The focused chat composer did not register a dictation target.')
  }
  await act(async () => {
    expect(await insertText('please summarize', target)).toBe(true)
  })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send' })))
  expect(onSubmit).toHaveBeenNthCalledWith(1, 'please summarize', [], {
    intent: 'send',
    dictated: true
  })

  replaceAsTyped(editorView(content), 'please summarize')
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send' })))
  expect(onSubmit).toHaveBeenNthCalledWith(2, 'please summarize', [])
})

it('sends once after every attachment settles, in attachment order rather than completion order', async () => {
  const onSubmit = vi.fn()
  const view = () => (
    <TooltipProvider>
      <Composer mode="chat" draftScopeKey={SCOPE} onSubmit={onSubmit} />
    </TooltipProvider>
  )
  const first = { id: 'first', path: '', pending: true }
  const second = { id: 'second', path: '', pending: true }
  const firstStored = { id: first.id, path: '/tmp/first.png' }
  const secondStored = { id: second.id, path: '/tmp/second.png' }
  mocks.attachments.images = [first, second]
  const { rerender } = setup({ onSubmit }, 'caption')
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(screen.getByRole('status')).toHaveTextContent('Waiting for attachments')
  mocks.attachments.images = [first, secondStored]
  rerender(view())
  expect(onSubmit).not.toHaveBeenCalled()
  mocks.attachments.images = [firstStored, secondStored]
  await act(async () => rerender(view()))
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith('caption', [
    { path: '/tmp/first.png', previewUri: '/tmp/first.png' },
    { path: '/tmp/second.png', previewUri: '/tmp/second.png' }
  ])
})

it('shows that a command waits for its chat, and lets the person stop it', () => {
  const cancelHeldCommand = vi.fn()
  setup({ cancelHeldCommand }, '/check-in Export a table')
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel send' }))
  expect(cancelHeldCommand).toHaveBeenCalledOnce()
})

it('does not submit a held draft after a failed upload and retry', async () => {
  const onSubmit = vi.fn()
  const retry = vi.fn()
  const view = () => (
    <TooltipProvider>
      <Composer mode="chat" draftScopeKey={SCOPE} onSubmit={onSubmit} />
    </TooltipProvider>
  )
  const pending = { id: 'file', path: '', pending: true, pendingName: 'shot.png' }
  mocks.attachments.images = [pending]
  const { rerender } = setup({ onSubmit }, 'caption')
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  mocks.attachments.images = [
    { ...pending, uploadFailure: { message: 'The host is offline.', retry } }
  ]
  rerender(view())
  fireEvent.click(screen.getByRole('button', { name: 'Retry shot.png' }))
  expect(retry).toHaveBeenCalledOnce()
  mocks.attachments.images = [{ id: pending.id, path: '/tmp/shot.png' }]
  await act(async () => rerender(view()))
  expect(onSubmit).not.toHaveBeenCalled()
  expect(readNativeChatComposerDraft(SCOPE).text).toBe('caption')
})

describe('Fork commands', () => {
  const offered = {
    supported: true,
    unavailable: null,
    latest: 'reply-1',
    responses: new Map([['reply-1', 0]]),
    pending: false
  }

  it('sends a side question through its pill and keeps edits made before it was accepted', async () => {
    const answer = Promise.withResolvers<boolean>()
    const { onSubmit, content } = setup(
      {
        working: true,
        fork: {
          ...offered,
          run: (fields) =>
            fields.sideQuestion === 'A separate question' ? answer.promise : Promise.resolve(false)
        }
      },
      '/side A separate question'
    )
    expect(screen.getByText('Side chat')).toBeInTheDocument()
    press(content, { key: 'Enter' })
    expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('aria-busy', 'true')
    act(() => updateNativeChatComposerDraft(SCOPE, { text: 'My next source message' }, 'immediate'))
    await act(async () => answer.resolve(true))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('My next source message')
  })

  it('does not hand a typed /fork with arguments to the source agent or remove its text', async () => {
    const run = vi.fn(async () => true)
    const { onSubmit, content } = setup({ fork: { ...offered, run } }, '/fork keep this')
    press(content, { key: 'Enter' })
    expect(screen.getByRole('alert')).toHaveTextContent('Send /fork on its own')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('/fork keep this')
  })

  it('forks from the keyboard picker while a source send is still settling', async () => {
    const forked = Promise.withResolvers<boolean>()
    const sent = Promise.withResolvers<boolean>()
    const run = vi.fn(() => forked.promise)
    const { onSubmit, content } = setup({ fork: { ...offered, run }, working: true, queue })
    onSubmit.mockReturnValueOnce(sent.promise)
    press(content, { key: 'Enter', keyCode: 13 })
    replaceAsTyped(editorView(content), '/fo')
    expect(screen.getByRole('option', { name: /\/fork/ })).toBeInTheDocument()
    press(content, { key: 'Tab' })
    expect(run).toHaveBeenCalledWith({}, expect.any(Function), '/fork')
    expect(onSubmit.mock.calls).toEqual([['hello', []]])
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('/fork')
    act(() => content.blur())
    await act(async () => forked.resolve(true))
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('')
    await act(async () => sent.resolve(true))
  })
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

  it('shows the fixed bot tool profile without offering higher permissions', () => {
    const { settings, setOption } = pickerSession(pickerSnapshot('full-access'))
    const { content } = setup({ settings, fixedPermissionLabel: 'Bot tools only' })
    expect(screen.getByText('Bot tools only')).toBeVisible()
    expect(screen.queryByRole('button', { name: /^Permission mode:/ })).toBeNull()
    press(content, { key: 'Tab', keyCode: 9, shiftKey: true })
    expect(setOption).not.toHaveBeenCalled()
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

  it('takes /plan locally without changing permissions and uses the chip to exit', async () => {
    const session = pickerSession([
      ...pickerSnapshot('ask'),
      select('interactionMode', 'Interaction mode', 'default', [
        ['default', 'Build'],
        ['plan', 'Plan']
      ])
    ])
    const { onSubmit, content } = setup({ settings: session.settings }, '/plan')
    await act(async () => press(content, { key: 'Enter', keyCode: 13 }))
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('')
    const chip = screen.getByRole('button', { name: 'Plan mode', pressed: true })
    await act(async () => fireEvent.click(chip))
    expect(screen.getByRole('button', { name: 'Plan mode', pressed: false })).toBeTruthy()
    expect(session.setOption.mock.calls).toEqual([
      ['interactionMode', 'plan'],
      ['interactionMode', 'default']
    ])
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('applies a keyboard-picked /plan without sending the draft', async () => {
    const session = pickerSession([
      select('interactionMode', 'Interaction mode', 'default', [
        ['default', 'Build'],
        ['plan', 'Plan']
      ])
    ])
    const accepted = Promise.withResolvers<boolean>()
    session.setOption.mockReturnValueOnce(accepted.promise)
    const { onSubmit, content } = setup({ settings: session.settings }, '')
    replaceAsTyped(editorView(content), '/pla')
    expect(screen.getByRole('option', { name: /\/plan/ })).toBeInTheDocument()
    press(content, { key: 'Tab' })
    expect(session.setOption.mock.calls).toEqual([['interactionMode', 'plan']])
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('/pla')
    act(() => content.blur())
    await act(async () => accepted.resolve(true))
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('holds /plan and explains why when a paired host lacks the option', async () => {
    const mode = select('interactionMode', 'Interaction mode', 'default', [
      ['default', 'Build'],
      ['plan', 'Plan']
    ])
    const session = pickerSession([{ ...mode, settable: false, description: 'Update the host' }])
    const { onSubmit, content } = setup({ settings: session.settings }, '/plan')
    await act(async () => press(content, { key: 'Enter', keyCode: 13 }))
    expect(screen.getByRole('alert')).toHaveTextContent('Update the host')
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('/plan')
    expect(session.setOption).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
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

  it('runs a typed /clear with a trailing space, its draft already gone, and never sends it', async () => {
    const drafts: string[] = []
    const onRunCommand = vi.fn(() => {
      drafts.push(readNativeChatComposerDraft(SCOPE).text)
    })
    const clear: ComposerCommand = { name: 'clear', kind: 'host' }
    const { onSubmit, content } = setup({ commands: [clear], onRunCommand }, '/clear ')
    press(content, { key: 'Enter', keyCode: 13 })
    await settle()
    expect(onRunCommand).toHaveBeenCalledExactlyOnceWith(clear)
    expect(drafts).toEqual([''])
    expect(onSubmit).not.toHaveBeenCalled()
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
    mocks.attachments.images = [{ id: 'img', path: '/tmp/a.png' }]
    const draftImages = [{ id: 'img', path: '/tmp/a.png' }]
    updateNativeChatComposerDraft(SCOPE, { images: draftImages }, 'immediate')
    try {
      const { onSubmit, setOption } = await submitCommand('/effort high')
      expect(onSubmit).not.toHaveBeenCalled()
      expect(setOption).toHaveBeenCalledWith('effort', 'high')
      expect(readNativeChatComposerDraft(SCOPE).text).toBe('')
      expect(readNativeChatComposerDraft(SCOPE).images).toEqual(draftImages)
    } finally {
      mocks.attachments.images = []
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
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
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

  it('keeps only the text and images added while the send was settling', async () => {
    const delivery = Promise.withResolvers<boolean>()
    const sent = { id: 'sent', path: '/tmp/sent.png' }
    const added = { id: 'added', path: '/tmp/added.png' }
    updateNativeChatComposerDraft(SCOPE, { images: [sent] }, 'immediate')
    mocks.attachments.images = [sent]
    const { onSubmit, content } = setup({ mode: 'terminal' })
    onSubmit.mockReturnValue(delivery.promise)
    press(content, { key: 'Enter', keyCode: 13 })
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('hello', [
      { path: sent.path, previewUri: sent.path }
    ])

    const editor = editorView(content)
    replaceAsTyped(editor, 'hello then lint')
    act(() => updateNativeChatComposerDraft(SCOPE, { images: [sent, added] }, 'immediate'))
    await act(async () => delivery.resolve(true))

    expect(readNativeChatComposerDraft(SCOPE)).toMatchObject({
      text: ' then lint',
      images: [added]
    })
    expect(editor.state.doc.toString()).toBe(' then lint')
  })

  it('removes the sent text only after a composition live at delivery has ended', async () => {
    const delivery = Promise.withResolvers<boolean>()
    const { onSubmit, content } = setup({ mode: 'terminal' })
    onSubmit.mockReturnValue(delivery.promise)
    press(content, { key: 'Enter', keyCode: 13 })
    expect(onSubmit).toHaveBeenCalledOnce()

    const editor = editorView(content)
    act(() => {
      content.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    })
    replaceAsTyped(editor, 'hello ㅎ')
    await act(async () => delivery.resolve(true))
    expect(editor.state.doc.toString()).toBe('hello ㅎ')

    replaceAsTyped(editor, 'hello 하')
    act(() => {
      content.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    })
    await settle()
    expect(readNativeChatComposerDraft(SCOPE).text).toBe(' 하')
    expect(editor.state.doc.toString()).toBe(' 하')
  })

  it('passes a steer intent when the steer chord sends a draft in chat', async () => {
    const { onSubmit, content } = setup({ queue, working: true })
    press(content, { key: 'Enter', keyCode: 13, metaKey: true })
    await settle()
    expect(onSubmit).toHaveBeenCalledWith('hello', [], { intent: 'steer' })
  })

  it('steers the queue on the steer chord with an empty draft', async () => {
    const steerFirst = vi.fn(() => true)
    const { onSubmit, content } = setup({ queue: { ...queue, steerFirst }, working: true }, '')
    press(content, { key: 'Enter', keyCode: 13, metaKey: true })
    await settle()
    expect(steerFirst).toHaveBeenCalledOnce()
    expect(onSubmit).not.toHaveBeenCalled()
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

describe('Composer text returned during an IME composition', () => {
  const composition = (content: HTMLElement, type: 'compositionstart' | 'compositionend') =>
    act(() => {
      content.dispatchEvent(new CompositionEvent(type, { bubbles: true }))
    })

  // changes the DOM as an input method does, so the editor counts the composition as live
  async function compose(content: HTMLElement, text: string) {
    const typed = content.querySelector('.cm-line')?.firstChild
    if (!(typed instanceof Text)) {
      throw new Error('the composed line has no text')
    }
    typed.data = text
    await settle()
  }

  it('keeps the returned text through later composed edits and shows it once afterwards', async () => {
    const { content } = setup({}, 'next')
    const editor = editorView(content)
    composition(content, 'compositionstart')
    await compose(content, 'next に')
    act(() => {
      appendNativeChatDraftCache(SCOPE, 'returned')
    })
    expect(editor.state.doc.toString()).toBe('next に')
    await compose(content, 'next にほ')
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('next にほ\n\nreturned')

    composition(content, 'compositionend')
    await settle()
    expect(editor.state.doc.toString()).toBe('next にほ\n\nreturned')
    replaceAsTyped(editor, 'next にほ\n\nreturned, edited')
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('next にほ\n\nreturned, edited')
  })

  it('holds queued attachments while another composition is live, then keeps both', async () => {
    const { content } = setup({}, 'next')
    const editor = editorView(content)
    let queued = true
    const { flushPendingAttachments } = mocks.attachments
    onTestFinished(() => {
      mocks.attachments.flushPendingAttachments = flushPendingAttachments
    })
    mocks.attachments.flushPendingAttachments = () => {
      if (queued) {
        queued = false
        updateNativeChatComposerDraft(
          SCOPE,
          { text: `@/tmp/notes.pdf ${editor.state.doc.toString()}` },
          'immediate'
        )
      }
    }
    composition(content, 'compositionstart')
    await compose(content, 'next に')
    act(() => {
      appendNativeChatDraftCache(SCOPE, 'returned')
    })
    composition(content, 'compositionend')
    composition(content, 'compositionstart')
    await compose(content, 'next にほ')
    await compose(content, 'next にほん')
    composition(content, 'compositionend')
    await settle()
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('@/tmp/notes.pdf next にほん\n\nreturned')
    expect(editor.state.doc.toString()).toBe('@/tmp/notes.pdf next にほん\n\nreturned')
  })

  function sendSettlingLater(draft: string) {
    const { onSubmit, content } = setup({}, draft)
    const delivery = Promise.withResolvers<boolean>()
    onSubmit.mockReturnValue(delivery.promise)
    press(content, { key: 'Enter', keyCode: 13 })
    expect(onSubmit).toHaveBeenCalledOnce()
    const accept = () => act(async () => delivery.resolve(true))
    const handBack = (text: string) => act(async () => void appendNativeChatDraftCache(SCOPE, text))
    return { onSubmit, content, editor: editorView(content), accept, handBack }
  }

  it.each(['accepted', 'returned'])(
    'drops the sent text and keeps the returned text when the send is %s first',
    async (first) => {
      const { content, editor, accept, handBack } = sendSettlingLater('hello ')
      composition(content, 'compositionstart')
      await compose(content, 'ㅎhello ')
      if (first === 'accepted') {
        await accept()
        await handBack('returned')
      } else {
        await handBack('returned')
        await accept()
      }
      expect(readNativeChatComposerDraft(SCOPE).text).toBe('ㅎ\n\nreturned')
      await compose(content, '하hello ')
      expect(editor.state.doc.toString()).toBe('하hello ')

      composition(content, 'compositionend')
      await settle()
      expect(readNativeChatComposerDraft(SCOPE).text).toBe('하\n\nreturned')
      expect(editor.state.doc.toString()).toBe('하\n\nreturned')
    }
  )

  it('keeps a message handed back after its own send when the composition is cancelled', async () => {
    const { content, editor, accept, handBack } = sendSettlingLater('hello')
    composition(content, 'compositionstart')
    await compose(content, 'helloㅎ')
    await accept()
    await handBack('hello')
    await compose(content, 'hello')
    composition(content, 'compositionend')
    await settle()
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('hello')
    expect(editor.state.doc.toString()).toBe('hello')
  })

  it('sends nothing until the editor shows both changes, then sends without the sent text', async () => {
    const { onSubmit, content, accept, handBack } = sendSettlingLater('hello')
    const clickSend = () =>
      act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send' })))
    composition(content, 'compositionstart')
    await compose(content, 'hello ㅎ')
    await accept()
    await handBack('returned')
    await clickSend()
    composition(content, 'compositionend')
    composition(content, 'compositionstart')
    await compose(content, 'hello 하')
    await clickSend()
    expect(onSubmit).toHaveBeenCalledOnce()
    expect(readNativeChatComposerDraft(SCOPE).text).toBe(' 하\n\nreturned')

    composition(content, 'compositionend')
    await settle()
    await clickSend()
    expect(onSubmit).toHaveBeenLastCalledWith(' 하\n\nreturned', [])
    expect(readNativeChatComposerDraft(SCOPE).text).toBe('')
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

describe('Composer skill menu', () => {
  const personal = { kind: 'personal', label: 'Personal' } as const
  const row = (
    name: string,
    description: string,
    overrides: Partial<AgentSessionSlashCommand> = {}
  ): AgentSessionSlashCommand => ({
    name,
    kind: 'skill',
    description,
    path: `/skills/${name}/SKILL.md`,
    source: personal,
    ...overrides
  })
  const menu = (
    sessionCommands: AgentSessionSlashCommand[],
    extra: Partial<ComposerProps> = {}
  ) => {
    const view = setup(
      { commands: composerCommandsFor({ sessionCommands, sharedSkills: true }), ...extra },
      ''
    )
    const editor = editorView(view.content)
    const typeSlash = (text = '/') => replaceAsTyped(editor, text)
    return { ...view, editor, typeSlash }
  }
  const optionTexts = () =>
    screen.getAllByRole('option').map((option) =>
      [...option.children]
        .map((part) => part.textContent)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
    )

  it('lists commands, then skills with their source tags', () => {
    const { typeSlash } = menu([
      { name: 'compact', kind: 'command', description: 'Summarize and free context' },
      row('quirk:planning', 'Explore intent', { source: { kind: 'plugin', label: 'quirk' } }),
      row('release', 'Cut a release', { source: { kind: 'project', label: 'Project' } }),
      row('pdf', 'Merge PDF files'),
      row('quirky-chat-visuals', 'Show a chart', { source: { kind: 'quirky', label: 'Quirky' } })
    ])
    typeSlash()
    expect(
      within(screen.getByRole('listbox'))
        .getAllByRole('group')
        .map((group) => group.getAttribute('aria-label'))
    ).toEqual(['Commands', 'Skills'])
    expect(optionTexts()).toEqual([
      '/compact Summarize and free context sent',
      '/quirk:planning Explore intent quirk',
      '/release Cut a release Project',
      '/pdf Merge PDF files Personal',
      '/quirky-chat-visuals Show a chart Quirky'
    ])
    expect(screen.queryAllByRole('note')).toEqual([])
  })

  it('marks a name clash with its copies, listing both paths on hover', async () => {
    const paths = [
      '/home/dev/.claude/skills/review/SKILL.md',
      '/home/dev/.agents/skills/review/SKILL.md'
    ]
    const { typeSlash } = menu([row('review', 'Review the open diff', { clash: { paths } })])
    typeSlash()
    const marker = screen.getByText("2 copies · this engine's runs")
    expect(screen.getByRole('note')).toHaveTextContent('Hover the copies marker to see both paths.')
    fireEvent.focus(marker)
    const tip = await screen.findByRole('tooltip')
    for (const path of paths) {
      expect(within(tip).getByText(path)).toBeTruthy()
    }
  })

  it('says a pick-to-use engine cannot load the skills and marks each row', () => {
    const { typeSlash } = menu([row('pdf', 'Merge PDF files', { pickToUse: true })], {
      agentLabel: 'Antigravity'
    })
    typeSlash()
    expect(screen.getByRole('note')).toHaveTextContent(
      "Antigravity can't load shared skills on its own. Picking one sends the agent a pointer to its SKILL.md; the agent won't choose shared skills by itself."
    )
    expect(optionTexts()).toEqual(['/pdf Merge PDF files Personal pick to use'])
  })

  it('says an engine too old to load shared skills needs updating', () => {
    const { typeSlash } = menu(
      [row('pdf', 'Merge PDF files', { pickToUse: true, pickToUseReason: 'cli-version' })],
      { agentLabel: 'Grok' }
    )
    typeSlash()
    expect(screen.getByRole('note')).toHaveTextContent(
      "This Grok version can't load shared skills. Update it to use them without picking."
    )
    expect(optionTexts()).toEqual(['/pdf Merge PDF files Personal pick to use'])
  })

  it('names the skills that change at the next start, listing only the ones still loaded', () => {
    const { typeSlash } = menu([
      row('pdf', 'Merge PDF files', { pending: 'removed' }),
      row('deploy-check', 'Check a deploy', { pending: 'added' })
    ])
    typeSlash()
    expect(screen.getByRole('note')).toHaveTextContent(
      '2 skill changes apply on this chat’s next start: deploy-check added, pdf no longer shared.'
    )
    expect(optionTexts()).toEqual(['/pdf Merge PDF files Personal'])
  })

  it('shows no note for a plain skill list', () => {
    const { typeSlash } = menu([row('pdf', 'Merge PDF files')])
    typeSlash()
    expect(screen.queryAllByRole('note')).toEqual([])
  })

  it('inserts a pill for the picked skill, leaving the draft as its slash name', () => {
    const { typeSlash, editor } = menu([row('pdf', 'Merge PDF files')])
    typeSlash('/pd')
    fireEvent.click(screen.getByRole('option', { name: /pdf/ }))
    expect(editor.state.doc.toString()).toBe('/pdf ')
    expect(document.querySelector('.cm-composer-pill-skill')?.getAttribute('title')).toBe(
      '/skills/pdf/SKILL.md'
    )
  })
})

describe('Composer @@ picker', () => {
  const agents = [
    {
      handle: 'neon',
      kind: 'structured' as const,
      sessionId: 's2',
      liveSessionId: 's2',
      terminalHandle: null,
      agent: 'codex' as const,
      name: 'Tests',
      workspaceId: 'wt-1'
    }
  ]
  const typeInto = (content: HTMLElement, text: string) => {
    const editor = EditorView.findFromDOM(content)
    if (!editor) {
      throw new Error('the editor view was not found')
    }
    act(() => {
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: text },
        selection: { anchor: text.length },
        userEvent: 'input.type'
      })
    })
    return editor
  }

  it('lists live chats, then saved peers, under @@ and inserts an @@handle pill', () => {
    const { content } = setup(
      {
        workspace: { terminalTabId: 'tab-1', paneKey: 'tab-1:s1', agent: 'claude' },
        mentions: { agents, refresh: vi.fn() },
        peers: { target: { kind: 'local' }, sessionId: 's1' }
      },
      ''
    )
    const editor = typeInto(content, '@@')

    expect(screen.getByText('Live chats')).toBeInTheDocument()
    expect(screen.getByText('Saved peers')).toBeInTheDocument()
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      expect.stringContaining('@@neon'),
      expect.stringContaining('fable')
    ])

    fireEvent.click(screen.getByRole('option', { name: /@@neon/ }))
    expect(editor.state.doc.toString()).toBe('@@neon ')
    expect(document.querySelector('.cm-composer-pill-agent')?.textContent).toBe('@@neon')
  })

  it('lists only files under a single @', () => {
    const { content } = setup(
      {
        workspace: { terminalTabId: 'tab-1', paneKey: 'tab-1:s1', agent: 'claude' },
        mentions: { agents, refresh: vi.fn() },
        peers: { target: { kind: 'local' }, sessionId: 's1' }
      },
      ''
    )
    typeInto(content, '@')

    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      expect.stringContaining('src/app.ts')
    ])
  })
})
