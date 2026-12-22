import { createElement, useState } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { colors } from '../theme/mobile-theme'
import { mountTree } from '../test-support/mounted-react'
import { createStructuredAgentSessionOptionState } from '../../../src/shared/structured-agent-session-options'
import { structuredAgentSessionShownSnapshot } from '../../../src/shared/structured-agent-session-option-view'
import type { SessionOptionDescriptor } from '../../../src/shared/native-chat-session-options'
import {
  MobileNativeChatSessionOptionPickers,
  type MobileNativeChatPickerPresentation
} from './MobileNativeChatSessionOptionPickers'
import type { MobileNativeChatSessionOptionsController } from './use-mobile-native-chat-session-options'
import type {
  MobileHarnessRosterEntry,
  MobileHarnessSwitchOutcome,
  MobileNativeChatHarnessSwitch
} from './mobile-native-chat-harness-switch'

const drawer = vi.hoisted(() => ({ afterClose: undefined as (() => void) | undefined }))

vi.mock('../components/BottomDrawer', async () => {
  const React = await import('react')
  return {
    BottomDrawer: ({
      visible,
      onAfterClose,
      children
    }: {
      visible: boolean
      onAfterClose?: () => void
      children?: unknown
    }) => {
      drawer.afterClose = onAfterClose
      return visible ? React.createElement('BottomDrawer', { visible }, children) : null
    }
  }
})
// The real sheet draws through icons this file does not mock; its props are what the picker owns.
vi.mock('../components/ActionSheetModal', async () => {
  const React = await import('react')
  return {
    ActionSheetModal: (props: Record<string, unknown>) =>
      React.createElement('ActionSheetModal', props)
  }
})

const reported = { valueSource: 'reported', transport: 'catalog', settable: true } as const

const MODEL_DESCRIPTOR: SessionOptionDescriptor = {
  ...reported,
  id: 'model',
  label: 'Model',
  category: 'model',
  kind: {
    type: 'select',
    currentValue: 'sonnet',
    choices: [
      { value: 'sonnet', label: 'Sonnet 5' },
      { value: 'opus', label: 'Opus 4.8', description: 'Most capable' }
    ]
  }
}

const EFFORT_DESCRIPTOR: SessionOptionDescriptor = {
  ...reported,
  id: 'effort',
  label: 'Effort',
  category: 'thought_level',
  kind: {
    type: 'select',
    currentValue: 'high',
    choices: [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' }
    ]
  },
  valueSource: 'dispatched'
}

const FAST_MODE_DESCRIPTOR: SessionOptionDescriptor = {
  ...reported,
  id: 'fastMode',
  label: 'Fast mode',
  category: 'mode',
  kind: { type: 'boolean', currentValue: false }
}

const PERMISSION_DESCRIPTOR: SessionOptionDescriptor = {
  id: 'permissionMode',
  label: 'Permissions',
  category: 'mode',
  kind: {
    type: 'select',
    currentValue: 'ask',
    choices: [
      { value: 'ask', label: 'Ask for approval' },
      { value: 'full-access', label: 'Full access' }
    ]
  },
  valueSource: 'applied',
  transport: 'agent-session',
  settable: true
}

const effortDescriptor = (
  currentValue: string,
  levels: readonly string[],
  valueSource: SessionOptionDescriptor['valueSource'] = 'reported'
): SessionOptionDescriptor => ({
  ...EFFORT_DESCRIPTOR,
  kind: {
    type: 'select',
    currentValue,
    choices: levels.map((level) => ({
      value: level,
      label: level[0]!.toUpperCase() + level.slice(1)
    }))
  },
  valueSource
})

const modelDescriptor = (
  currentValue: string,
  choices: readonly [string, string][]
): SessionOptionDescriptor => ({
  ...MODEL_DESCRIPTOR,
  kind: {
    type: 'select',
    currentValue,
    choices: choices.map(([value, label]) => ({ value, label }))
  }
})

const TWO_MODELS: [string, string][] = [
  ['opus', 'Opus 5.5'],
  ['haiku', 'Haiku 5.5']
]

const OPUS_AT_MAX = [
  modelDescriptor('opus', TWO_MODELS),
  effortDescriptor('max', ['low', 'medium', 'high', 'max'])
]

const HAIKU_LEVELS = ['low', 'medium', 'high'] as const

const afterModelSwitch = (effort: SessionOptionDescriptor): SessionOptionDescriptor[] => [
  modelDescriptor('haiku', TWO_MODELS),
  effort
]

describe('MobileNativeChatSessionOptionPickers', () => {
  let renderer: ReactTestRenderer
  let pushSnapshot: (snapshot: SessionOptionDescriptor[]) => void = () => {}
  const setOption = vi.fn<MobileNativeChatSessionOptionsController['setOption']>()
  const invokeAction = vi.fn<MobileNativeChatSessionOptionsController['invokeAction']>()

  const mount = (
    initial: SessionOptionDescriptor[],
    isWorking = false,
    extra: {
      agentLabel?: string | null
      harnessSwitch?: MobileNativeChatHarnessSwitch | null
    } = {}
  ): void => {
    function Pickers() {
      const [snapshot, setSnapshot] = useState(initial)
      pushSnapshot = setSnapshot
      const [presentation, setPresentation] = useState<MobileNativeChatPickerPresentation | null>(
        null
      )
      const controller: MobileNativeChatSessionOptionsController = {
        snapshot,
        pendingId: null,
        setOption,
        invokeAction,
        recordCommand: vi.fn()
      }
      return createElement(MobileNativeChatSessionOptionPickers, {
        controller,
        isWorking,
        ...extra,
        presentation,
        onDrawerOpen: (page) => setPresentation({ page, refocus: false }),
        onNavigate: (page) => setPresentation((current) => current && { ...current, page })
      })
    }
    renderer = mountTree(createElement(Pickers))
  }

  const pill = (name: string): ReactTestInstance =>
    renderer.root.find(
      (node) =>
        node.type === 'Pressable' && String(node.props.accessibilityLabel ?? '').startsWith(name)
    )

  const sheet = (): ReactTestInstance => renderer.root.findByType('BottomDrawer')
  const drawers = (): ReactTestInstance[] => renderer.root.findAllByType('BottomDrawer')
  const stringsIn = (node: ReactTestInstance): string[] =>
    node
      .findAll((child) => child.type === 'Text')
      .flatMap((child) => (typeof child.props.children === 'string' ? [child.props.children] : []))
  const drawerTexts = (): string[] => stringsIn(sheet())

  const rowByText = (text: string): ReactTestInstance => {
    // The sheet's rows only: the pills name the model too.
    let node: ReactTestInstance | null | undefined = sheet()
      .findAll((child) => child.type === 'Text')
      .find((child) => child.props.children === text)
    while (node && node.type !== 'Pressable') {
      node = node.parent
    }
    if (!node) {
      throw new Error(`No pressable row labeled ${text}`)
    }
    return node
  }

  const press = (node: ReactTestInstance) => act(async () => node.props.onPress())
  const openModel = () => press(pill('Model,'))
  const openMode = () => press(pill('Mode,'))
  const pressRow = (text: string) => press(rowByText(text))
  const closePicker = () => press(renderer.root.findByProps({ accessibilityLabel: 'Close picker' }))

  const radioLabels = (): string[] =>
    sheet()
      .findAll((node) => node.type === 'Pressable' && node.props.accessibilityRole === 'radio')
      .map((node) => String(node.findAllByType('Text')[0]!.props.children))

  beforeEach(() => {
    setOption.mockReset()
    setOption.mockResolvedValue(true)
    invokeAction.mockReset()
    invokeAction.mockResolvedValue(true)
  })
  it('renders nothing without a model or mode descriptor', () => {
    mount([])
    expect(renderer.toJSON()).toBeNull()
  })

  it('shows the model and its effort in the model pill', () => {
    mount([MODEL_DESCRIPTOR, EFFORT_DESCRIPTOR])
    expect(pill('Model,').props).toMatchObject({
      accessibilityLabel: 'Model, Sonnet 5 · High',
      accessibilityRole: 'button',
      accessibilityState: { disabled: false }
    })
    expect(
      renderer.root.findAll((node) => node.props.accessibilityLabel?.startsWith('Mode,'))
    ).toEqual([])
  })

  it('lets the pills shrink so a long label never pushes the composer buttons off the row', () => {
    mount([MODEL_DESCRIPTOR, EFFORT_DESCRIPTOR])
    // Style-level only: the test renderer runs no layout.
    expect(renderer.root.findAllByType('View')[0]!.props.style).toMatchObject({ flexShrink: 1 })
  })

  it('opens the model drawer and applies a picked model', async () => {
    mount([MODEL_DESCRIPTOR, EFFORT_DESCRIPTOR])
    await openModel()
    expect(sheet().props.visible).toBe(true)
    await pressRow('Opus 4.8')
    expect(setOption).toHaveBeenCalledWith('model', 'opus')
  })

  it('picks effort in place with short segment labels', async () => {
    mount([MODEL_DESCRIPTOR, effortDescriptor('high', ['low', 'medium', 'high', 'xhigh'])])
    await openModel()
    expect(pill('XHigh').props.accessibilityRole).toBe('radio')
    await press(pill('Med'))
    expect(setOption).toHaveBeenCalledWith('effort', 'medium')
  })

  it('lists an effort the segments cannot hold as rows under its label', async () => {
    mount([
      MODEL_DESCRIPTOR,
      effortDescriptor('low', ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
    ])
    await openModel()
    await pressRow('Max')
    expect(setOption).toHaveBeenCalledWith('effort', 'max')
  })

  it('flips a yes-or-no option in place', async () => {
    mount([MODEL_DESCRIPTOR, FAST_MODE_DESCRIPTOR])
    await openModel()
    const toggle = renderer.root.findByProps({ accessibilityLabel: 'Fast mode' })
    await act(async () => toggle.props.onValueChange(true))
    expect(setOption).toHaveBeenCalledWith('fastMode', true)
  })

  it('announces choice selection and disabled state', async () => {
    mount([MODEL_DESCRIPTOR, EFFORT_DESCRIPTOR])
    await openModel()
    expect(rowByText('Sonnet 5').props).toMatchObject({
      accessibilityRole: 'radio',
      accessibilityState: { checked: true, disabled: false }
    })
    expect(rowByText('Opus 4.8').props.accessibilityState?.checked).toBe(false)
  })

  it('does not dispatch when re-picking the tracked value', async () => {
    mount([MODEL_DESCRIPTOR, EFFORT_DESCRIPTOR])
    await openModel()
    await pressRow('Sonnet 5')
    expect(setOption).not.toHaveBeenCalled()
  })

  it('folds older models behind a More models row that unfolds in place', async () => {
    mount([
      modelDescriptor('opus5', [
        ['opus5', 'Opus 5'],
        ['opus4', 'Opus 4'],
        ['sonnet', 'Sonnet 5'],
        ['haiku', 'Haiku 5'],
        ['fable', 'Fable 1'],
        ['astra', 'Astra 1'],
        ['argon', 'Argon 1']
      ])
    ])
    await openModel()
    expect(radioLabels()).not.toContain('Opus 4')
    expect(rowByText('More models (1)').props.accessibilityState).toMatchObject({ expanded: false })
    await pressRow('More models (1)')
    expect(rowByText('Fewer models').props.accessibilityState).toMatchObject({ expanded: true })
    await pressRow('Opus 4')
    expect(setOption).toHaveBeenCalledWith('model', 'opus4')
  })

  it('renders agent-picker descriptors as a single action row', async () => {
    mount([
      {
        ...MODEL_DESCRIPTOR,
        kind: { type: 'select', choices: [] },
        valueSource: 'unknown',
        transport: 'catalog',
        action: { type: 'agent-picker' }
      }
    ])
    await openModel()
    expect(rowByText('Choose in agent picker…').props.accessibilityRole).toBe('button')
    await pressRow('Choose in agent picker…')
    expect(invokeAction).toHaveBeenCalledWith('model')
  })

  // The terminal transport can only learn the outcome by parsing the screen back,
  // so the drawer admits the value is unconfirmed; the structured transport reports
  // it every turn, which makes the same caption noise there.
  it.each([
    { transport: 'catalog' as const, caption: true },
    { transport: 'agent-session' as const, caption: false }
  ])('captions a dispatched value only on the terminal transport', async (scenario) => {
    mount([
      MODEL_DESCRIPTOR,
      { ...EFFORT_DESCRIPTOR, valueSource: 'dispatched', transport: scenario.transport }
    ])
    await openModel()
    expect(drawerTexts().includes('Sent, not confirmed')).toBe(scenario.caption)
  })

  it('captions an unreported value and a control that cannot change yet', async () => {
    mount([
      { ...MODEL_DESCRIPTOR, valueSource: 'unknown' },
      {
        ...EFFORT_DESCRIPTOR,
        settable: false,
        disabledReason: 'available-after-session-start' as const
      }
    ])
    await openModel()
    expect(drawerTexts()).toEqual(
      expect.arrayContaining(['Not reported', 'Available once the session starts'])
    )
  })

  it('locks the model and effort while the agent works, but never the mode', async () => {
    mount([MODEL_DESCRIPTOR, EFFORT_DESCRIPTOR, PERMISSION_DESCRIPTOR], true)
    expect(pill('Model,').props.accessibilityState).toMatchObject({ disabled: false })
    expect(pill('Mode,').props.accessibilityState).toMatchObject({ disabled: false })
    await openModel()
    expect(rowByText('Opus 4.8').props.accessibilityState?.disabled).toBe(true)
    expect(pill('Low').props.accessibilityState?.disabled).toBe(true)
    await closePicker()
    await openMode()
    expect(rowByText('Full access').props.accessibilityState?.disabled).toBe(false)
  })

  it('locks the mode rows and captions why when the permission is not settable', async () => {
    mount([
      {
        ...PERMISSION_DESCRIPTOR,
        settable: false,
        disabledReason: 'set-when-session-starts' as const
      }
    ])
    await openMode()
    expect(rowByText('Full access').props.accessibilityState?.disabled).toBe(true)
    expect(drawerTexts()).toContain('Set when the session starts')
    await pressRow('Full access')
    expect(setOption).not.toHaveBeenCalled()
  })

  it('captions an unconfirmed mode under the rows', async () => {
    mount([{ ...PERMISSION_DESCRIPTOR, valueSource: 'dispatched', transport: 'catalog' }])
    await openMode()
    expect(drawerTexts()).toContain('Sent, not confirmed')
  })

  it('opens the settings drawer for an effort without a model', async () => {
    mount([EFFORT_DESCRIPTOR])
    expect(pill('Model,').props.accessibilityLabel).toBe('Model, High')
    await openModel()
    await press(pill('Low'))
    expect(setOption).toHaveBeenCalledWith('effort', 'low')
  })

  it('shows a Settings pill for extras without a model or effort', async () => {
    mount([FAST_MODE_DESCRIPTOR])
    expect(pill('Model,').props.accessibilityLabel).toBe('Model, Settings')
    await openModel()
    expect(sheet().props.visible).toBe(true)
  })

  it('keeps the permission mode out of the model drawer', async () => {
    mount([MODEL_DESCRIPTOR, PERMISSION_DESCRIPTOR])
    await openModel()
    expect(drawerTexts()).not.toContain('Ask for approval')
  })

  it.each([
    ['ask', 'Ask for approval', 'Hand', 'full-access', 'Full access'],
    ['full-access', 'Full access', 'ShieldAlert', 'ask', 'Ask for approval']
  ] as const)(
    'names the %s mode pill and closes its drawer on a pick',
    async (value, label, icon, nextValue, nextLabel) => {
      const choices = [
        { value, label },
        { value: nextValue, label: nextLabel }
      ]
      const kind = { type: 'select' as const, currentValue: value, choices }
      mount([{ ...PERMISSION_DESCRIPTOR, kind }], true)
      expect(pill('Mode,').props).toMatchObject({
        accessibilityLabel: `Mode, ${label}`,
        accessibilityState: { disabled: false }
      })
      expect(renderer.root.findAllByType('Pressable')).toHaveLength(1)
      expect(renderer.root.findByType(icon).props.color).toBe(
        value === 'full-access' ? colors.statusAmber : colors.textSecondary
      )
      setOption.mockImplementation(() => new Promise(() => {}))
      await openMode()
      expect(rowByText(nextLabel).props.accessibilityRole).toBe('radio')
      await pressRow(nextLabel)
      expect(setOption).toHaveBeenCalledWith('permissionMode', nextValue)
      expect(drawers()).toEqual([])
    }
  )

  it('opens and exits Plan from the phone on a capable host', async () => {
    const state = {
      ...createStructuredAgentSessionOptionState('opencode2'),
      interactionModeHost: true
    }
    mount(structuredAgentSessionShownSnapshot(state))
    await press(pill('Build mode'))
    act(() =>
      pushSnapshot(structuredAgentSessionShownSnapshot({ ...state, interactionMode: 'plan' }))
    )
    await press(pill('Plan mode'))
    expect(setOption.mock.calls).toEqual([
      ['interactionMode', 'plan'],
      ['interactionMode', 'default']
    ])
  })

  it('shows a disabled mode action on an older paired host', () => {
    mount(
      structuredAgentSessionShownSnapshot({
        ...createStructuredAgentSessionOptionState('opencode2'),
        interactionModeHost: false
      })
    )
    expect(pill('Update the host').props.disabled).toBe(true)
  })

  it('lists Plan first when the host offers it and picks it as a mode', async () => {
    mount([
      {
        ...PERMISSION_DESCRIPTOR,
        kind: {
          type: 'select',
          currentValue: 'ask',
          choices: [
            { value: 'ask', label: 'Ask for approval' },
            { value: 'full-access', label: 'Full access' },
            { value: 'plan', label: 'Plan' }
          ]
        }
      }
    ])
    await openMode()
    expect(radioLabels()).toEqual(['Plan', 'Ask for approval', 'Full access'])
    await pressRow('Plan')
    expect(setOption).toHaveBeenCalledWith('permissionMode', 'plan')
    expect(drawers()).toEqual([])
  })

  describe('effort carry-over across a model switch', () => {
    const noticeTexts = (): string[] =>
      drawerTexts().filter((text) => text.startsWith('Effort is '))

    const switchToHaiku = async (effortAfterWrite: SessionOptionDescriptor): Promise<void> => {
      setOption.mockImplementation(async (id) => {
        pushSnapshot(
          afterModelSwitch(
            id === 'model' ? effortDescriptor('medium', HAIKU_LEVELS) : effortAfterWrite
          )
        )
        return true
      })
      mount(OPUS_AT_MAX)
      await openModel()
      await pressRow('Haiku 5.5')
    }

    it('writes the nearest lower effort after the model and says so', async () => {
      await switchToHaiku(effortDescriptor('high', HAIKU_LEVELS, 'dispatched'))
      expect(setOption.mock.calls).toEqual([
        ['model', 'haiku'],
        ['effort', 'high']
      ])
      expect(noticeTexts()).toEqual(['Effort is High for Haiku 5.5'])
    })

    it('names the effort the agent reports when it refuses the write', async () => {
      await switchToHaiku(effortDescriptor('medium', HAIKU_LEVELS))
      expect(noticeTexts()).toEqual(['Effort is Medium for Haiku 5.5'])
    })

    it('clears the notice on the next effort pick', async () => {
      await switchToHaiku(effortDescriptor('high', HAIKU_LEVELS, 'dispatched'))
      expect(noticeTexts()).toHaveLength(1)
      await press(pill('Low'))
      expect(setOption).toHaveBeenLastCalledWith('effort', 'low')
      expect(noticeTexts()).toEqual([])
    })

    it('clears the notice when the drawer closes', async () => {
      await switchToHaiku(effortDescriptor('high', HAIKU_LEVELS, 'dispatched'))
      await closePicker()
      await openModel()
      expect(noticeTexts()).toEqual([])
    })

    it('still writes the carried effort when the drawer closes before the model reports', async () => {
      let reportModel: () => void = () => {}
      setOption.mockImplementation(async (id) => {
        if (id === 'model') {
          reportModel = () =>
            pushSnapshot(afterModelSwitch(effortDescriptor('medium', HAIKU_LEVELS)))
        }
        return true
      })
      mount(OPUS_AT_MAX)
      await openModel()
      await pressRow('Haiku 5.5')
      await closePicker()
      await act(async () => reportModel())
      expect(setOption.mock.calls).toEqual([
        ['model', 'haiku'],
        ['effort', 'high']
      ])
    })

    it('clears the notice when the current effort is re-picked', async () => {
      await switchToHaiku(effortDescriptor('high', HAIKU_LEVELS, 'dispatched'))
      expect(noticeTexts()).toHaveLength(1)
      setOption.mockClear()
      await press(pill('High'))
      expect(setOption).not.toHaveBeenCalled()
      expect(noticeTexts()).toEqual([])
    })

    it('shows no notice when the prior effort is still offered', async () => {
      mount([
        modelDescriptor('opus', TWO_MODELS),
        effortDescriptor('high', ['low', 'medium', 'high', 'max'])
      ])
      setOption.mockImplementation(async (id) => {
        pushSnapshot(
          afterModelSwitch(
            id === 'model'
              ? effortDescriptor('medium', HAIKU_LEVELS)
              : effortDescriptor('high', HAIKU_LEVELS, 'dispatched')
          )
        )
        return true
      })
      await openModel()
      await pressRow('Haiku 5.5')
      expect(setOption).toHaveBeenLastCalledWith('effort', 'high')
      expect(noticeTexts()).toEqual([])
    })

    it('drops the carry-over when the model write is refused', async () => {
      setOption.mockResolvedValue(false)
      mount(OPUS_AT_MAX)
      await openModel()
      await pressRow('Haiku 5.5')
      expect(setOption.mock.calls).toEqual([['model', 'haiku']])
    })
  })

  describe('switching engine', () => {
    const switchTo =
      vi.fn<
        (agent: string, mode: 'plain' | 'stop-and-switch') => Promise<MobileHarnessSwitchOutcome>
      >()
    const onOpen = vi.fn()
    const ENTRIES: MobileHarnessRosterEntry[] = [
      {
        agent: 'claude',
        availability: null,
        defaultModelLabel: 'Opus 5.5',
        lastUsedModelLabel: null
      },
      {
        agent: 'codex',
        availability: { agent: 'codex', state: 'available' },
        defaultModelLabel: 'gpt-5',
        lastUsedModelLabel: 'gpt-6'
      },
      {
        agent: 'pi',
        availability: { agent: 'pi', state: 'refused', reason: 'signed-out' },
        defaultModelLabel: null,
        lastUsedModelLabel: null
      },
      {
        agent: 'omp',
        availability: { agent: 'omp', state: 'refused', reason: 'not-installed' },
        defaultModelLabel: null,
        lastUsedModelLabel: null
      }
    ]
    const available = (
      roster: Extract<MobileNativeChatHarnessSwitch, { kind: 'available' }>['roster'] = {
        status: 'ready',
        entries: ENTRIES
      }
    ): MobileNativeChatHarnessSwitch => ({
      kind: 'available',
      hostName: 'mac-studio',
      currentAgent: 'claude',
      roster,
      onOpen,
      switchTo
    })
    const mountSwitch = (
      harnessSwitch: MobileNativeChatHarnessSwitch | null = available(),
      { descriptors = [MODEL_DESCRIPTOR], isWorking = false } = {}
    ) => mount(descriptors, isWorking, { agentLabel: 'Claude', harnessSwitch })
    const openHarnessPage = async (): Promise<void> => {
      await press(pill('Model'))
      await press(pill('Engine'))
    }
    /** The engine page of an available switch, with Codex picked. */
    const pickCodex = async (): Promise<void> => {
      mountSwitch()
      await openHarnessPage()
      await pressRow('Codex')
    }
    const busySheet = () => renderer.root.findByType('ActionSheetModal')
    const texts = (): string[] => stringsIn(renderer.root)

    beforeEach(() => {
      switchTo.mockReset()
      switchTo.mockResolvedValue({ status: 'switched' })
      onOpen.mockReset()
      drawer.afterClose = undefined
    })

    it('leads the pill with the harness', () => {
      mount([MODEL_DESCRIPTOR, EFFORT_DESCRIPTOR], false, { agentLabel: 'Claude' })
      expect(pill('Model').props.accessibilityLabel).toBe('Model, Claude · Sonnet 5 · High')
    })

    it('titles the harness page with the host and lists each harness with its model', async () => {
      mountSwitch()
      await openHarnessPage()
      expect(texts()).toContain('Switch engine on mac-studio')
      expect(onOpen).toHaveBeenCalledTimes(1)
      expect(rowByText('Claude').props.accessibilityState).toMatchObject({ checked: true })
      expect(texts()).toContain('Current')
      expect(rowByText('Codex').props.accessibilityState).toMatchObject({
        checked: false,
        disabled: false
      })
      expect(texts()).toContain('gpt-6 · last used')
    })

    it('disables a harness the host cannot run and says why', async () => {
      mountSwitch()
      await openHarnessPage()
      expect(rowByText('Pi').props.accessibilityState?.disabled).toBe(true)
      expect(rowByText('OMP').props.accessibilityState?.disabled).toBe(true)
      expect(texts()).toContain('Signed out, sign in in Accounts')
      expect(texts()).toContain('Not installed on mac-studio')
      await pressRow('OMP')
      expect(switchTo).not.toHaveBeenCalled()
    })

    it('says so while the roster loads and when it cannot be read', async () => {
      mountSwitch(available({ status: 'loading' }))
      await openHarnessPage()
      expect(texts()).toContain('Loading engines…')
      act(() => renderer.unmount())
      mountSwitch(available({ status: 'failed' }))
      await openHarnessPage()
      expect(texts()).toContain("Couldn't read the engines on mac-studio.")
    })

    it('switches without interrupting and closes the sheet', async () => {
      await pickCodex()
      expect(switchTo).toHaveBeenCalledWith('codex', 'plain')
      expect(drawers()).toEqual([])
    })

    it('does nothing when the chat is already on the picked harness', async () => {
      mountSwitch()
      await openHarnessPage()
      await pressRow('Claude')
      expect(switchTo).not.toHaveBeenCalled()
    })

    it('offers Stop and switch once the sheet has left, and re-calls with it', async () => {
      switchTo.mockResolvedValueOnce({
        status: 'busy',
        title: 'Claude is still working',
        message: 'Stop this turn and switch to Codex?'
      })
      await pickCodex()
      // A second native sheet cannot present while the first is still leaving the screen.
      expect(busySheet().props.visible).toBe(false)
      await act(async () => drawer.afterClose?.())
      expect(busySheet().props).toMatchObject({
        visible: true,
        title: 'Claude is still working',
        message: 'Stop this turn and switch to Codex?'
      })
      const actions = busySheet().props.actions as { label: string; onPress: () => void }[]
      expect(actions.map((action) => action.label)).toEqual(['Stop and switch', 'Cancel'])
      await act(async () => actions[0]!.onPress())
      expect(switchTo).toHaveBeenLastCalledWith('codex', 'stop-and-switch')
    })

    it('drops the busy sheet on Cancel without switching again', async () => {
      switchTo.mockResolvedValueOnce({ status: 'busy', title: 'Busy', message: 'Busy' })
      await pickCodex()
      await act(async () => drawer.afterClose?.())
      await act(async () => busySheet().props.onClose())
      expect(busySheet().props.visible).toBe(false)
      expect(switchTo).toHaveBeenCalledTimes(1)
    })

    it.each<MobileHarnessSwitchOutcome>([
      { status: 'refused', message: 'Codex is signed out.' },
      { status: 'failed', message: "Couldn't switch engine." }
    ])(
      'closes the sheet on a $status answer and leaves its wording to the chat notice',
      async (outcome) => {
        switchTo.mockResolvedValueOnce(outcome)
        await pickCodex()
        await act(async () => drawer.afterClose?.())
        expect(drawers()).toEqual([])
        expect(busySheet().props.visible).toBe(false)
      }
    )

    it('locks the harness rows while the agent works', async () => {
      mountSwitch(available(), { isWorking: true })
      await openHarnessPage()
      expect(rowByText('Codex').props.accessibilityState?.disabled).toBe(true)
      await pressRow('Codex')
      expect(switchTo).not.toHaveBeenCalled()
    })

    it('opens the harness page straight from a pill when the chat has nothing else to pick', async () => {
      mount([], false, { agentLabel: 'OMP', harnessSwitch: available() })
      expect(pill('Model').props.accessibilityLabel).toBe('Model, OMP')
      await press(pill('Model'))
      expect(texts()).toContain('Switch engine on mac-studio')
    })

    it('shows the update note and no harness list on an older host', async () => {
      mountSwitch({ kind: 'older-host', hostName: 'mac-studio' })
      await press(pill('Model'))
      expect(texts()).toContain('Update Quirky on mac-studio to switch engine in this chat')
      expect(
        renderer.root.findAll(
          (node) =>
            node.type === 'Pressable' &&
            typeof node.props.accessibilityLabel === 'string' &&
            node.props.accessibilityLabel.startsWith('Engine')
        )
      ).toEqual([])
    })

    it('offers neither the page nor the note before the host has answered', async () => {
      mountSwitch(null)
      await press(pill('Model'))
      expect(texts().some((text) => text.includes('Update Quirky'))).toBe(false)
    })
  })
})
