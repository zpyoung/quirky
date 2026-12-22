import { createElement, createRef, StrictMode, type ComponentProps } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { Keyboard, type TextInput } from 'react-native'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionOptionDescriptor } from '../../../src/shared/native-chat-session-options'
import { radii, spacing } from '../theme/mobile-theme'
import { MobileNativeChatComposer } from './MobileNativeChatComposer'
import { deferredPromise } from '../test-support/deferred-promise'

vi.mock('../components/mounted-bottom-drawer', () => ({ MountedBottomDrawer: 'BottomDrawer' }))
vi.mock('../components/bottom-drawer-modal-host-scope', () => ({
  useBottomDrawerModalHost: () => null
}))

type ComposerProps = ComponentProps<typeof MobileNativeChatComposer>
type Controller = NonNullable<ComposerProps['sessionOptions']>['controller']

const element = (props: Partial<ComposerProps> = {}) =>
  createElement(MobileNativeChatComposer, {
    value: '',
    onChangeText: vi.fn(),
    onSend: vi.fn().mockResolvedValue(true),
    sendSurfaceId: 'tab-a',
    getSendCompletionGeneration: () => 0,
    getComposerEditGeneration: () => 0,
    ...props
  })

const controllerWith = (overrides: Partial<Controller> = {}): Controller => ({
  snapshot: [],
  pendingId: null,
  setOption: vi.fn(),
  invokeAction: vi.fn(),
  recordCommand: vi.fn(),
  ...overrides
})

let renderer: ReactTestRenderer | null = null

beforeEach(() => {
  vi.mocked(Keyboard.dismiss).mockClear()
})
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

async function mount(
  props: Partial<ComposerProps> = {},
  createNodeMock: (node: { type: unknown }) => unknown = () => null
): Promise<void> {
  await act(async () => {
    renderer = create(element(props), { createNodeMock })
  })
}

async function redraw(props: Partial<ComposerProps>): Promise<void> {
  await act(async () => renderer!.update(element(props)))
}

const pressable = (label: string): ReactTestInstance =>
  renderer!.root.find(
    (node) => node.type === 'Pressable' && node.props.accessibilityLabel === label
  )
const labelled = (label: string): ReactTestInstance[] =>
  renderer!.root.findAll(
    (node) => node.props.accessibilityLabel === label && node.props.onPress !== undefined
  )
const sendButton = (): ReactTestInstance => pressable('Send message')
const field = (): ReactTestInstance => renderer!.root.findByType('TextInput')
const pressSend = () => act(async () => sendButton().props.onPress())
const press = (node: ReactTestInstance) => act(async () => node.props.onPress())
const moveCaret = (end: number) =>
  act(async () => field().props.onSelectionChange({ nativeEvent: { selection: { end } } }))

/** A send that stays in flight until `settle`; `start` presses Send without awaiting it. */
function heldSend() {
  const { promise, resolve } = deferredPromise<boolean>()
  let pressed: Promise<void> | undefined
  return {
    onSend: vi.fn(() => promise),
    start: () =>
      act(async () => {
        pressed = sendButton().props.onPress()
        await Promise.resolve()
      }),
    settle: () =>
      act(async () => {
        resolve(true)
        await pressed
      })
  }
}

describe('MobileNativeChatComposer', () => {
  // Verbatim text: the send seam trims for the wire, so a rejected send can hand the draft back.
  it.each([
    { name: 'an accepted send drops the keyboard over the reply', accepted: true, dismissals: 1 },
    { name: 'a rejected send keeps the keyboard up to retry', accepted: false, dismissals: 0 }
  ])('$name, leaving draft cleanup to the route', async ({ accepted, dismissals }) => {
    const onChangeText = vi.fn()
    const onSend = vi.fn().mockResolvedValue(accepted)
    await mount({ value: ' hello ', onChangeText, onSend })
    await pressSend()
    expect(onSend).toHaveBeenCalledWith(' hello ')
    expect(onChangeText).not.toHaveBeenCalled()
    expect(Keyboard.dismiss).toHaveBeenCalledTimes(dismissals)
  })

  it('stacks the input above the composer action row', async () => {
    await mount()
    const byTestId = (testID: string) => renderer!.root.findByProps({ testID })
    const composer = byTestId('native-chat-composer')
    expect(composer.findAllByType('TextInput')).toHaveLength(1)
    expect(composer.children.at(-1)).toBe(byTestId('native-chat-composer-actions'))
    expect(byTestId('native-chat-composer-inset').props.style).toMatchObject({
      paddingBottom: spacing.sm
    })
    expect(composer.props.style).toMatchObject({ borderWidth: 1, borderRadius: radii.composer })
  })

  it('preserves leading whitespace so prose is not turned into a slash command', async () => {
    const onSend = vi.fn().mockResolvedValue(true)
    await mount({ value: ' /clear is prose ', onSend })
    await pressSend()
    expect(onSend).toHaveBeenCalledWith(' /clear is prose ')
  })

  it('locks pickers during a pending send while keeping Stop and the next draft usable', async () => {
    // The host spaces a send's body and its Enter ~500ms apart, so an apply tapped inside that
    // window would be submitted as part of the prompt.
    const send = heldSend()
    const onStop = vi.fn()
    const controller = controllerWith({
      snapshot: [
        {
          id: 'model',
          label: 'Model',
          category: 'model',
          kind: {
            type: 'select',
            choices: [
              { value: 'sonnet', label: 'Sonnet 5' },
              { value: 'opus', label: 'Opus 4.8' }
            ]
          },
          valueSource: 'unknown',
          settable: true
        }
      ]
    })
    const props = (value: string): Partial<ComposerProps> => ({
      value,
      onSend: send.onSend,
      sessionOptions: { isWorking: false, controller },
      stop: { onStop, held: false }
    })
    await mount(props('run the tests'))
    const modelPill = () => pressable('Model, Settings')
    expect(modelPill().props.accessibilityState).toMatchObject({ disabled: false })
    await send.start()
    expect(send.onSend).toHaveBeenCalled()
    await redraw(props(''))
    await redraw(props('next draft'))
    await press(renderer!.root.findByProps({ accessibilityLabel: 'Stop the agent' }))
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(send.onSend).toHaveBeenCalledTimes(1)
    expect(field().props.value).toBe('next draft')
    expect(modelPill().props.accessibilityState).toMatchObject({ disabled: true })
    await send.settle()
    expect(modelPill().props.accessibilityState).toMatchObject({ disabled: false })
    expect(sendButton().props.disabled).toBe(false)
  })

  it.each<{ name: string; props: Partial<ComposerProps> }>([
    {
      name: 'a session-option command is pending',
      props: {
        sessionOptions: { isWorking: false, controller: controllerWith({ pendingId: 'model' }) }
      }
    },
    { name: 'an attachment path is still being injected', props: { isAttaching: true } }
  ])('blocks submission while $name', async ({ props }) => {
    const onSend = vi.fn().mockResolvedValue(true)
    await mount({ value: 'hello', onSend, ...props })
    expect(sendButton().props).toMatchObject({ disabled: true })
    await pressSend()
    expect(onSend).not.toHaveBeenCalled()
  })

  it('keeps the text input editable while the send is locked', async () => {
    await mount({ value: 'half-typed', disabled: true })
    // Revoking `editable` on a focused field resigns first responder on iOS and drops the
    // keyboard mid-typing, so the lock may only gate sending.
    expect(field().props.editable).not.toBe(false)
    expect(sendButton().props).toMatchObject({ disabled: true })
  })

  it('hands its owner the text field, so Edit can focus it', async () => {
    const focus = vi.fn()
    const inputRef = createRef<TextInput>()
    await mount({ inputRef }, (node) => (node.type === 'TextInput' ? { focus } : null))
    inputRef.current?.focus()
    expect(focus).toHaveBeenCalledTimes(1)
  })

  it('keeps one shape focused or not, and puts Stop in Send’s slot only while nothing is typed', async () => {
    let fieldMounts = 0
    const props = {
      onAttachImage: vi.fn(),
      onMicPress: vi.fn(),
      stop: { onStop: vi.fn(), held: false }
    }
    await mount(props, (node) => {
      fieldMounts += node.type === 'TextInput' ? 1 : 0
      return {}
    })
    const bar = () => renderer!.root.findByProps({ testID: 'native-chat-composer' })
    const all = (label: string) => renderer!.root.findAllByProps({ accessibilityLabel: label })
    const unfocused = bar().props.style
    expect(all('Stop the agent')).toHaveLength(1)
    expect(all('Send message')).toHaveLength(0)

    await act(async () => field().props.onFocus())
    expect(bar().props.style).toBe(unfocused)
    await act(async () => field().props.onBlur())

    // A typed draft takes Send back, unless a prompt card owns Send.
    await redraw({ ...props, value: 'queue this' })
    expect(bar().props.style).toBe(unfocused)
    expect(all('Send message')).toHaveLength(1)
    await redraw({ ...props, value: 'queue this', sendDisabled: true })
    expect(all('Stop the agent')).toHaveLength(1)
    expect(fieldMounts).toBe(1)
  })

  it('drops a pending effort carry-over when the chat switches', async () => {
    const select = (
      id: 'model' | 'effort',
      currentValue: string,
      choices: { value: string; label: string }[]
    ): SessionOptionDescriptor => ({
      id,
      label: id === 'model' ? 'Model' : 'Effort',
      category: id === 'model' ? 'model' : 'thought_level',
      kind: { type: 'select', currentValue, choices },
      valueSource: 'reported',
      transport: 'catalog',
      settable: true
    })
    const descriptors = (model: string) => [
      select('model', model, [
        { value: 'opus', label: 'Opus 5.5' },
        { value: 'haiku', label: 'Haiku 5.5' }
      ]),
      select(
        'effort',
        'max',
        ['low', 'medium', 'high', 'max'].map((value) => ({ value, label: value }))
      )
    ]
    const setOption = vi.fn().mockResolvedValue(true)
    const props = (sendSurfaceId: string, model: string): Partial<ComposerProps> => ({
      sendSurfaceId,
      sessionOptions: {
        isWorking: false,
        controller: controllerWith({ snapshot: descriptors(model), setOption })
      }
    })
    await mount(props('tab-a', 'opus'))
    await press(
      renderer!.root.find(
        (node) =>
          node.type === 'Pressable' && String(node.props.accessibilityLabel).startsWith('Model,')
      )
    )
    let row = renderer!.root
      .findAllByType('Text')
      .find((node) => node.props.children === 'Haiku 5.5')!.parent
    while (row && row.type !== 'Pressable') {
      row = row.parent
    }
    await press(row!)
    expect(setOption.mock.calls).toEqual([['model', 'haiku']])
    await redraw(props('tab-b', 'haiku'))
    expect(setOption.mock.calls).toEqual([['model', 'haiku']])
  })

  it('holds each picker through dismissal and restores only pill-displaced focus', async () => {
    const focus = vi.fn()
    const nodeMock = (node: { type: unknown }) => (node.type === 'TextInput' ? { focus } : null)
    const controller = controllerWith({
      snapshot: ['model', 'effort'].map((id) => ({
        id,
        label: id,
        category: id === 'model' ? ('model' as const) : ('thought_level' as const),
        kind: { type: 'select' as const, choices: [{ value: `${id}-a`, label: `${id} A` }] },
        valueSource: 'unknown' as const,
        settable: true
      })),
      optionPickerRequest: { id: 'model', sequence: 0 }
    })
    const props = { sessionOptions: { controller, isWorking: false } }
    await mount(props, nodeMock)
    const drawers = () => renderer!.root.findAllByType('BottomDrawer')
    const drawer = () => renderer!.root.findByType('BottomDrawer')
    const pressLabel = (label: string) =>
      press(renderer!.root.findByProps({ accessibilityLabel: label }))
    const focusField = () => act(async () => field().props.onFocus())
    const blurField = () => act(async () => field().props.onBlur())
    expect(drawers()).toHaveLength(0)
    await focusField()
    await pressLabel('Model, Settings')
    await blurField()
    await pressLabel('Close picker')
    await act(async () => drawer().props.onHidden())
    expect(focus).toHaveBeenCalledTimes(1)
    for (const id of ['model', 'effort']) {
      await focusField()
      controller.optionPickerRequest = {
        id,
        sequence: controller.optionPickerRequest!.sequence + 1
      }
      await redraw(props)
      await blurField()
      await act(async () => drawer().props.onClose())
      await act(async () => drawer().props.onHidden())
      expect(focus).toHaveBeenCalledTimes(1)
    }
    await act(async () => renderer!.unmount())
    await mount(props)
    expect(drawers()).toHaveLength(0)
  })

  it('renders a removable thumbnail for each pending image attachment', async () => {
    const onRemoveAttachment = vi.fn()
    await mount({
      attachments: [
        { id: 'img-1', path: '/tmp/a.png', previewUri: 'file:///a.png' },
        { id: 'img-2', path: '/tmp/b.png', previewUri: 'file:///b.png' }
      ],
      onRemoveAttachment
    })
    const thumbs = renderer!.root.findAllByType('Image')
    expect(thumbs.map((thumb) => thumb.props.source.uri)).toEqual([
      'file:///a.png',
      'file:///b.png'
    ])
    const remove = renderer!.root.findAll(
      (node) => node.type === 'Pressable' && node.props.accessibilityLabel === 'Remove image'
    )
    remove[1]!.props.onPress()
    expect(onRemoveAttachment).toHaveBeenCalledWith('img-2')
  })

  it('enables send with an attached image even when the text is empty', async () => {
    const onSend = vi.fn().mockResolvedValue(true)
    await mount({
      onSend,
      attachments: [{ id: 'img-1', path: '/tmp/a.png', previewUri: 'file:///a.png' }]
    })
    expect(sendButton().props).toMatchObject({ disabled: false })
    await pressSend()
    expect(onSend).toHaveBeenCalledWith('')
  })

  it('moves the caret to the insert point after an autocomplete pick, then releases control', async () => {
    const onChangeText = vi.fn()
    await mount({ value: '/c', onChangeText, agent: 'claude' })
    expect(field().props.selection).toBeUndefined()
    // The caret at the end arms the slash trigger.
    await moveCaret(2)
    await press(labelled('/clear')[0]!)
    expect(onChangeText).toHaveBeenCalledWith('/clear ')
    expect(field().props.selection).toEqual({ start: 7, end: 7 })
    // The next native selection event releases control so manual placement still works.
    await moveCaret(7)
    expect(field().props.selection).toBeUndefined()
  })

  it('serves the active agent’s shared command catalog with descriptions', async () => {
    await mount({ value: '/', agent: 'codex' })
    await moveCaret(1)
    const texts = renderer!.root.findAllByType('Text').map((node) => node.props.children)
    expect(texts).toContain('/permissions')
    expect(texts).toContain('Choose what Codex is allowed to do')
    expect(texts).not.toContain('/cost')
  })

  it('wires the mic for hold vs toggle dictation like the terminal composer', async () => {
    const handlers = { onMicPress: vi.fn(), onMicPressIn: vi.fn(), onMicPressOut: vi.fn() }
    const mic = () => pressable('Dictate').props
    await mount({ ...handlers, dictationMode: 'hold' })
    // Hold mode is walkie-talkie: press-in/out drive dictation, tap is inert.
    expect(mic().onPress).toBeUndefined()
    expect(mic().onPressIn).toBe(handlers.onMicPressIn)
    expect(mic().onPressOut).toBe(handlers.onMicPressOut)

    await redraw({ ...handlers, dictationMode: 'toggle' })
    expect(mic().onPress).toBe(handlers.onMicPress)
    expect(mic().onPressIn).toBeUndefined()
    expect(mic().onPressOut).toBeUndefined()
  })

  it('dismisses an accepted send after Strict Mode replays mount effects', async () => {
    await act(async () => {
      renderer = create(createElement(StrictMode, null, element({ value: 'hello' })))
    })
    await pressSend()
    expect(Keyboard.dismiss).toHaveBeenCalledTimes(1)
  })

  type Interference = {
    name: string
    props?: Partial<ComposerProps>
    beforeSend?: () => Promise<void>
    duringSend: (draw: Partial<ComposerProps>, bump: (kind: 'edit' | 'focus') => void) => unknown
  }

  it.each<Interference>([
    {
      name: 'the composer moved to another chat',
      duringSend: (draw) => redraw({ ...draw, value: 'new surface draft', sendSurfaceId: 'tab-b' })
    },
    {
      name: 'the draft was edited on the same surface',
      duringSend: () => act(async () => field().props.onChangeText('newer draft'))
    },
    {
      name: 'autocomplete mutated the draft',
      props: { value: '/c', agent: 'claude' },
      beforeSend: () => moveCaret(2),
      duringSend: () => press(labelled('/clear')[0]!)
    },
    {
      name: 'dictation mutated the controlled draft',
      duringSend: (draw, bump) => {
        bump('edit')
        return redraw({ ...draw, value: 'hello dictated text' })
      }
    },
    { name: 'its retained route lost focus', duringSend: (_draw, bump) => bump('focus') }
  ])('keeps the keyboard when a send is accepted after $name', async (scenario) => {
    const generations = { edit: 0, focus: 0 }
    const bump = (kind: 'edit' | 'focus') => {
      generations[kind] += 1
    }
    const send = heldSend()
    const draw: Partial<ComposerProps> = {
      value: 'hello',
      onSend: send.onSend,
      onChangeText: () => bump('edit'),
      getComposerEditGeneration: () => generations.edit,
      getSendCompletionGeneration: () => generations.focus,
      ...scenario.props
    }
    await mount(draw)
    await scenario.beforeSend?.()
    await send.start()
    await scenario.duringSend(draw, bump)
    await send.settle()
    expect(Keyboard.dismiss).not.toHaveBeenCalled()
  })
})

describe('MobileNativeChatComposer on a structured chat', () => {
  const structured = (
    overrides: Partial<NonNullable<ComposerProps['structured']>> = {}
  ): NonNullable<ComposerProps['structured']> => ({
    catalog: {
      reported: [
        { name: 'compact', kind: 'command' },
        { name: 'review-pr', kind: 'skill', description: 'Review a pull request' }
      ],
      conversationCommands: []
    },
    onSlashMenuOpen: vi.fn(),
    files: [],
    onRemoveFile: vi.fn(),
    ...overrides
  })
  const multiline = () => renderer!.root.find((node) => node.props.multiline === true)

  it('puts a picked skill at the start of the draft, highlighted, and deletes it as one unit', async () => {
    const onChangeText = vi.fn()
    const chat = structured()
    const props = (value: string) => ({ value, onChangeText, agent: 'claude', structured: chat })
    await mount(props('/re'))
    await act(async () =>
      multiline().props.onSelectionChange({ nativeEvent: { selection: { end: 3 } } })
    )
    expect(chat.onSlashMenuOpen).toHaveBeenCalled()
    await press(labelled('/review-pr')[0]!)
    expect(onChangeText).toHaveBeenLastCalledWith('/review-pr ')
    expect(multiline().props.selection).toEqual({ start: 11, end: 11 })

    await redraw(props('/review-pr focus'))
    const token = multiline().find((node) => node.props.children === '/review-pr')
    expect(token.props.style).toMatchObject({ backgroundColor: expect.any(String) })
    await act(async () => multiline().props.onChangeText('/review-pr focus on auth'))
    expect(onChangeText).toHaveBeenLastCalledWith('/review-pr focus on auth')
    await act(async () => multiline().props.onChangeText('/review-prfocus'))
    expect(onChangeText).toHaveBeenLastCalledWith('focus')
  })

  it('opens the + sheet on a structured chat, and the photo library at once otherwise', async () => {
    const onAttachImage = vi.fn()
    await mount({ agent: 'claude', onAttachImage, structured: structured() })
    await press(labelled('Add to message')[0]!)
    expect(onAttachImage).not.toHaveBeenCalled()
    expect(renderer!.root.findAll((node) => node.props.onHidden !== undefined)).toHaveLength(1)

    await redraw({ agent: 'claude', onAttachImage, structured: null })
    await press(labelled('Attach image')[0]!)
    expect(onAttachImage).toHaveBeenCalledTimes(1)
  })

  it('offers paste in the + sheet only while a clipboard can be read into an editable draft', async () => {
    const chat = structured()
    const clipboard = { contents: vi.fn(), readText: vi.fn(), readImage: vi.fn() }
    const pasteRows = () =>
      renderer!.root.findAll(
        (node) => node.type === 'Text' && node.props.children === 'Paste from clipboard'
      )
    await mount({ agent: 'claude', structured: chat, clipboard })
    await press(labelled('Add to message')[0]!)
    expect(pasteRows()).toHaveLength(1)
    await redraw({ agent: 'claude', structured: chat })
    expect(pasteRows()).toHaveLength(0)
    await redraw({ agent: 'claude', structured: chat, clipboard, disabled: true })
    expect(pasteRows()).toHaveLength(0)
  })

  it('holds Send while a file is still uploading, and sends a stored file alone', async () => {
    const file = { id: 'f1', name: 'spec.pdf', mime: 'application/pdf', byteLength: 10 }
    const props = (value: string, path: string | null) => ({
      value,
      agent: 'claude',
      structured: structured({ files: [{ ...file, path }] })
    })
    await mount(props('see attached', null))
    expect(labelled('Send message')[0]!.props.disabled).toBe(true)
    await redraw(props('', '/s/spec.pdf'))
    expect(labelled('Send message')[0]!.props.disabled).toBe(false)
  })
})
