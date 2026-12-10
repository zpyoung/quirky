import { createElement, useState } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { colors } from '../theme/mobile-theme'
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

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Keyboard: { dismiss: vi.fn() },
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Switch: 'Switch',
  Text: 'Text',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  ChevronDown: 'ChevronDown',
  ChevronLeft: 'ChevronLeft',
  ChevronRight: 'ChevronRight',
  ChevronUp: 'ChevronUp',
  ClipboardList: 'ClipboardList',
  FilePenLine: 'FilePenLine',
  Hand: 'Hand',
  ShieldAlert: 'ShieldAlert',
  ShieldCheck: 'ShieldCheck',
  X: 'X'
}))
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

const MODEL_DESCRIPTOR: SessionOptionDescriptor = {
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
  },
  valueSource: 'reported',
  transport: 'catalog',
  settable: true
}

const EFFORT_DESCRIPTOR: SessionOptionDescriptor = {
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
  valueSource: 'dispatched',
  transport: 'catalog',
  settable: true
}

const FAST_MODE_DESCRIPTOR: SessionOptionDescriptor = {
  id: 'fastMode',
  label: 'Fast mode',
  category: 'mode',
  kind: { type: 'boolean', currentValue: false },
  valueSource: 'reported',
  transport: 'catalog',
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

const OPUS_AT_MAX = [
  modelDescriptor('opus', [
    ['opus', 'Opus 5.5'],
    ['haiku', 'Haiku 5.5']
  ]),
  effortDescriptor('max', ['low', 'medium', 'high', 'max'])
]

const HAIKU_LEVELS = ['low', 'medium', 'high'] as const

const afterModelSwitch = (effort: SessionOptionDescriptor): SessionOptionDescriptor[] => [
  modelDescriptor('haiku', [
    ['opus', 'Opus 5.5'],
    ['haiku', 'Haiku 5.5']
  ]),
  effort
]

describe('MobileNativeChatSessionOptionPickers', () => {
  let renderer: ReactTestRenderer | null = null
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
    act(() => {
      renderer = create(createElement(Pickers))
    })
  }

  const pill = (name: string): ReactTestInstance =>
    renderer!.root.find(
      (node) =>
        node.type === 'Pressable' &&
        typeof node.props.accessibilityLabel === 'string' &&
        node.props.accessibilityLabel.startsWith(name)
    )

  const drawerTexts = (): string[] =>
    renderer!.root
      .findByType('BottomDrawer')
      .findAll((node) => node.type === 'Text')
      .flatMap((node) => {
        const children = node.props.children
        return typeof children === 'string' ? [children] : []
      })

  const rowByText = (text: string): ReactTestInstance => {
    // The sheet's rows only: the pills name the model too.
    const label = renderer!.root
      .findByType('BottomDrawer')
      .findAll((node) => node.type === 'Text')
      .find((node) => node.props.children === text)
    if (!label) {
      throw new Error(`No row labeled ${text}`)
    }
    let parent = label.parent
    while (parent && parent.type !== 'Pressable') {
      parent = parent.parent
    }
    if (!parent) {
      throw new Error(`No pressable row for ${text}`)
    }
    return parent
  }

  const radioLabels = (): string[] =>
    renderer!.root
      .findByType('BottomDrawer')
      .findAll((node) => node.type === 'Pressable' && node.props.accessibilityRole === 'radio')
      .map((node) => String(node.findAllByType('Text')[0]!.props.children))

  beforeEach(() => {
    setOption.mockReset()
    setOption.mockResolvedValue(true)
    invokeAction.mockReset()
    invokeAction.mockResolvedValue(true)
  })
  afterEach(() => {
    act(() => {
      renderer?.unmount()
    })
    renderer = null
  })

  it('renders nothing without a model or mode descriptor', () => {
    mount([])
    expect(renderer!.toJSON()).toBeNull()
  })

  it('shows the model and its effort in the model pill', () => {
    mount([MODEL_DESCRIPTOR, EFFORT_DESCRIPTOR])
    expect(pill('Model,').props).toMatchObject({
      accessibilityLabel: 'Model, Sonnet 5 · High',
      accessibilityRole: 'button',
      accessibilityState: { disabled: false }
    })
    expect(
      renderer!.root.findAll((node) => node.props.accessibilityLabel?.startsWith('Mode,'))
    ).toEqual([])
  })

  it('lets the pills shrink so a long label never pushes the composer buttons off the row', () => {
    mount([MODEL_DESCRIPTOR, EFFORT_DESCRIPTOR])
    // Style-level only: the test renderer runs no layout.
    expect(renderer!.root.findAllByType('View')[0]!.props.style).toMatchObject({ flexShrink: 1 })
  })

  it('opens the model drawer and applies a picked model', async () => {
    mount([MODEL_DESCRIPTOR, EFFORT_DESCRIPTOR])
    await act(async () => pill('Model,').props.onPress())
    expect(renderer!.root.findByType('BottomDrawer').props.visible).toBe(true)
    await act(async () => rowByText('Opus 4.8').props.onPress())
    expect(setOption).toHaveBeenCalledWith('model', 'opus')
  })

  it('picks effort in place with short segment labels', async () => {
    mount([MODEL_DESCRIPTOR, effortDescriptor('high', ['low', 'medium', 'high', 'xhigh'])])
    await act(async () => pill('Model,').props.onPress())
    expect(pill('XHigh').props.accessibilityRole).toBe('radio')
    await act(async () => pill('Med').props.onPress())
    expect(setOption).toHaveBeenCalledWith('effort', 'medium')
  })

  it('lists an effort the segments cannot hold as rows under its label', async () => {
    mount([
      MODEL_DESCRIPTOR,
      effortDescriptor('low', ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
    ])
    await act(async () => pill('Model,').props.onPress())
    await act(async () => rowByText('Max').props.onPress())
    expect(setOption).toHaveBeenCalledWith('effort', 'max')
  })

  it('flips a yes-or-no option in place', async () => {
    mount([MODEL_DESCRIPTOR, FAST_MODE_DESCRIPTOR])
    await act(async () => pill('Model,').props.onPress())
    const toggle = renderer!.root.findByProps({ accessibilityLabel: 'Fast mode' })
    await act(async () => toggle.props.onValueChange(true))
    expect(setOption).toHaveBeenCalledWith('fastMode', true)
  })

  it('announces choice selection and disabled state', async () => {
    mount([MODEL_DESCRIPTOR, EFFORT_DESCRIPTOR])
    await act(async () => pill('Model,').props.onPress())
    expect(rowByText('Sonnet 5').props).toMatchObject({
      accessibilityRole: 'radio',
      accessibilityState: { checked: true, disabled: false }
    })
    expect(rowByText('Opus 4.8').props.accessibilityState?.checked).toBe(false)
  })

  it('does not dispatch when re-picking the tracked value', async () => {
    mount([MODEL_DESCRIPTOR, EFFORT_DESCRIPTOR])
    await act(async () => pill('Model,').props.onPress())
    await act(async () => rowByText('Sonnet 5').props.onPress())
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
    await act(async () => pill('Model,').props.onPress())
    expect(radioLabels()).not.toContain('Opus 4')
    expect(rowByText('More models (1)').props.accessibilityState).toMatchObject({ expanded: false })
    await act(async () => rowByText('More models (1)').props.onPress())
    expect(rowByText('Fewer models').props.accessibilityState).toMatchObject({ expanded: true })
    await act(async () => rowByText('Opus 4').props.onPress())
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
    await act(async () => pill('Model,').props.onPress())
    expect(rowByText('Choose in agent picker…').props.accessibilityRole).toBe('button')
    await act(async () => rowByText('Choose in agent picker…').props.onPress())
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
    await act(async () => pill('Model,').props.onPress())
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
    await act(async () => pill('Model,').props.onPress())
    expect(drawerTexts()).toEqual(
      expect.arrayContaining(['Not reported', 'Available once the session starts'])
    )
  })

  it('locks the model and effort while the agent works, but never the mode', async () => {
    mount([MODEL_DESCRIPTOR, EFFORT_DESCRIPTOR, PERMISSION_DESCRIPTOR], true)
    expect(pill('Model,').props.accessibilityState).toMatchObject({ disabled: false })
    expect(pill('Mode,').props.accessibilityState).toMatchObject({ disabled: false })
    await act(async () => pill('Model,').props.onPress())
    expect(rowByText('Opus 4.8').props.accessibilityState?.disabled).toBe(true)
    expect(pill('Low').props.accessibilityState?.disabled).toBe(true)
    await act(async () =>
      renderer!.root.findByProps({ accessibilityLabel: 'Close picker' }).props.onPress()
    )
    await act(async () => pill('Mode,').props.onPress())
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
    await act(async () => pill('Mode,').props.onPress())
    expect(rowByText('Full access').props.accessibilityState?.disabled).toBe(true)
    expect(drawerTexts()).toContain('Set when the session starts')
    await act(async () => rowByText('Full access').props.onPress())
    expect(setOption).not.toHaveBeenCalled()
  })

  it('captions an unconfirmed mode under the rows', async () => {
    mount([{ ...PERMISSION_DESCRIPTOR, valueSource: 'dispatched', transport: 'catalog' }])
    await act(async () => pill('Mode,').props.onPress())
    expect(drawerTexts()).toContain('Sent, not confirmed')
  })

  it('opens the settings drawer for an effort without a model', async () => {
    mount([EFFORT_DESCRIPTOR])
    expect(pill('Model,').props.accessibilityLabel).toBe('Model, High')
    await act(async () => pill('Model,').props.onPress())
    await act(async () => pill('Low').props.onPress())
    expect(setOption).toHaveBeenCalledWith('effort', 'low')
  })

  it('shows a Settings pill for extras without a model or effort', async () => {
    mount([FAST_MODE_DESCRIPTOR])
    expect(pill('Model,').props.accessibilityLabel).toBe('Model, Settings')
    await act(async () => pill('Model,').props.onPress())
    expect(renderer!.root.findByType('BottomDrawer').props.visible).toBe(true)
  })

  it('keeps the permission mode out of the model drawer', async () => {
    mount([MODEL_DESCRIPTOR, PERMISSION_DESCRIPTOR])
    await act(async () => pill('Model,').props.onPress())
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
      expect(renderer!.root.findAllByType('Pressable')).toHaveLength(1)
      expect(renderer!.root.findByType(icon).props.color).toBe(
        value === 'full-access' ? colors.statusAmber : colors.textSecondary
      )
      setOption.mockImplementation(() => new Promise(() => {}))
      await act(async () => pill('Mode,').props.onPress())
      expect(rowByText(nextLabel).props.accessibilityRole).toBe('radio')
      await act(async () => rowByText(nextLabel).props.onPress())
      expect(setOption).toHaveBeenCalledWith('permissionMode', nextValue)
      expect(renderer!.root.findAllByType('BottomDrawer')).toEqual([])
    }
  )

  it('opens and exits Plan from the phone on a capable host', async () => {
    const state = {
      ...createStructuredAgentSessionOptionState('opencode2'),
      interactionModeHost: true
    }
    mount(structuredAgentSessionShownSnapshot(state))
    await act(async () => pill('Build mode').props.onPress())
    act(() =>
      pushSnapshot(structuredAgentSessionShownSnapshot({ ...state, interactionMode: 'plan' }))
    )
    await act(async () => pill('Plan mode').props.onPress())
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
    await act(async () => pill('Mode,').props.onPress())
    expect(radioLabels()).toEqual(['Plan', 'Ask for approval', 'Full access'])
    await act(async () => rowByText('Plan').props.onPress())
    expect(setOption).toHaveBeenCalledWith('permissionMode', 'plan')
    expect(renderer!.root.findAllByType('BottomDrawer')).toEqual([])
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
      await act(async () => pill('Model,').props.onPress())
      await act(async () => rowByText('Haiku 5.5').props.onPress())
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
      await act(async () => pill('Low').props.onPress())
      expect(setOption).toHaveBeenLastCalledWith('effort', 'low')
      expect(noticeTexts()).toEqual([])
    })

    it('clears the notice when the drawer closes', async () => {
      await switchToHaiku(effortDescriptor('high', HAIKU_LEVELS, 'dispatched'))
      await act(async () =>
        renderer!.root.findByProps({ accessibilityLabel: 'Close picker' }).props.onPress()
      )
      await act(async () => pill('Model,').props.onPress())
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
      await act(async () => pill('Model,').props.onPress())
      await act(async () => rowByText('Haiku 5.5').props.onPress())
      await act(async () =>
        renderer!.root.findByProps({ accessibilityLabel: 'Close picker' }).props.onPress()
      )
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
      await act(async () => pill('High').props.onPress())
      expect(setOption).not.toHaveBeenCalled()
      expect(noticeTexts()).toEqual([])
    })

    it('shows no notice when the prior effort is still offered', async () => {
      mount([
        modelDescriptor('opus', [
          ['opus', 'Opus 5.5'],
          ['haiku', 'Haiku 5.5']
        ]),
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
      await act(async () => pill('Model,').props.onPress())
      await act(async () => rowByText('Haiku 5.5').props.onPress())
      expect(setOption).toHaveBeenLastCalledWith('effort', 'high')
      expect(noticeTexts()).toEqual([])
    })

    it('drops the carry-over when the model write is refused', async () => {
      setOption.mockResolvedValue(false)
      mount(OPUS_AT_MAX)
      await act(async () => pill('Model,').props.onPress())
      await act(async () => rowByText('Haiku 5.5').props.onPress())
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
    const openHarnessPage = async (): Promise<void> => {
      await act(async () => pill('Model').props.onPress())
      await act(async () => pill('Engine').props.onPress())
    }
    const texts = (): string[] =>
      renderer!.root
        .findAll((node) => node.type === 'Text')
        .map((node) => (node.props as { children?: unknown }).children)
        .filter((child): child is string => typeof child === 'string')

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
      mount([MODEL_DESCRIPTOR], false, { agentLabel: 'Claude', harnessSwitch: available() })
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
      mount([MODEL_DESCRIPTOR], false, { agentLabel: 'Claude', harnessSwitch: available() })
      await openHarnessPage()
      expect(rowByText('Pi').props.accessibilityState?.disabled).toBe(true)
      expect(rowByText('OMP').props.accessibilityState?.disabled).toBe(true)
      expect(texts()).toContain('Signed out, sign in in Accounts')
      expect(texts()).toContain('Not installed on mac-studio')
      await act(async () => rowByText('OMP').props.onPress())
      expect(switchTo).not.toHaveBeenCalled()
    })

    it('says so while the roster loads and when it cannot be read', async () => {
      mount([MODEL_DESCRIPTOR], false, {
        agentLabel: 'Claude',
        harnessSwitch: available({ status: 'loading' })
      })
      await openHarnessPage()
      expect(texts()).toContain('Loading engines…')
      act(() => renderer?.unmount())
      mount([MODEL_DESCRIPTOR], false, {
        agentLabel: 'Claude',
        harnessSwitch: available({ status: 'failed' })
      })
      await openHarnessPage()
      expect(texts()).toContain("Couldn't read the engines on mac-studio.")
    })

    it('switches without interrupting and closes the sheet', async () => {
      mount([MODEL_DESCRIPTOR], false, { agentLabel: 'Claude', harnessSwitch: available() })
      await openHarnessPage()
      await act(async () => rowByText('Codex').props.onPress())
      expect(switchTo).toHaveBeenCalledWith('codex', 'plain')
      expect(renderer!.root.findAllByType('BottomDrawer')).toEqual([])
    })

    it('does nothing when the chat is already on the picked harness', async () => {
      mount([MODEL_DESCRIPTOR], false, { agentLabel: 'Claude', harnessSwitch: available() })
      await openHarnessPage()
      await act(async () => rowByText('Claude').props.onPress())
      expect(switchTo).not.toHaveBeenCalled()
    })

    it('offers Stop and switch once the sheet has left, and re-calls with it', async () => {
      switchTo.mockResolvedValueOnce({
        status: 'busy',
        title: 'Claude is still working',
        message: 'Stop this turn and switch to Codex?'
      })
      mount([MODEL_DESCRIPTOR], false, { agentLabel: 'Claude', harnessSwitch: available() })
      await openHarnessPage()
      await act(async () => rowByText('Codex').props.onPress())
      const sheet = () => renderer!.root.findByType('ActionSheetModal')
      // A second native sheet cannot present while the first is still leaving the screen.
      expect(sheet().props.visible).toBe(false)
      await act(async () => drawer.afterClose?.())
      expect(sheet().props).toMatchObject({
        visible: true,
        title: 'Claude is still working',
        message: 'Stop this turn and switch to Codex?'
      })
      const actions = sheet().props.actions as { label: string; onPress: () => void }[]
      expect(actions.map((action) => action.label)).toEqual(['Stop and switch', 'Cancel'])
      await act(async () => actions[0]!.onPress())
      expect(switchTo).toHaveBeenLastCalledWith('codex', 'stop-and-switch')
    })

    it('drops the busy sheet on Cancel without switching again', async () => {
      switchTo.mockResolvedValueOnce({ status: 'busy', title: 'Busy', message: 'Busy' })
      mount([MODEL_DESCRIPTOR], false, { agentLabel: 'Claude', harnessSwitch: available() })
      await openHarnessPage()
      await act(async () => rowByText('Codex').props.onPress())
      await act(async () => drawer.afterClose?.())
      await act(async () => renderer!.root.findByType('ActionSheetModal').props.onClose())
      expect(renderer!.root.findByType('ActionSheetModal').props.visible).toBe(false)
      expect(switchTo).toHaveBeenCalledTimes(1)
    })

    it.each<MobileHarnessSwitchOutcome>([
      { status: 'refused', message: 'Codex is signed out.' },
      { status: 'failed', message: "Couldn't switch engine." }
    ])(
      'closes the sheet on a $status answer and leaves its wording to the chat notice',
      async (outcome) => {
        switchTo.mockResolvedValueOnce(outcome)
        mount([MODEL_DESCRIPTOR], false, { agentLabel: 'Claude', harnessSwitch: available() })
        await openHarnessPage()
        await act(async () => rowByText('Codex').props.onPress())
        await act(async () => drawer.afterClose?.())
        expect(renderer!.root.findAllByType('BottomDrawer')).toEqual([])
        expect(renderer!.root.findByType('ActionSheetModal').props.visible).toBe(false)
      }
    )

    it('locks the harness rows while the agent works', async () => {
      mount([MODEL_DESCRIPTOR], true, { agentLabel: 'Claude', harnessSwitch: available() })
      await openHarnessPage()
      expect(rowByText('Codex').props.accessibilityState?.disabled).toBe(true)
      await act(async () => rowByText('Codex').props.onPress())
      expect(switchTo).not.toHaveBeenCalled()
    })

    it('opens the harness page straight from a pill when the chat has nothing else to pick', async () => {
      mount([], false, { agentLabel: 'OMP', harnessSwitch: available() })
      expect(pill('Model').props.accessibilityLabel).toBe('Model, OMP')
      await act(async () => pill('Model').props.onPress())
      expect(texts()).toContain('Switch engine on mac-studio')
    })

    it('shows the update note and no harness list on an older host', async () => {
      mount([MODEL_DESCRIPTOR], false, {
        agentLabel: 'Claude',
        harnessSwitch: { kind: 'older-host', hostName: 'mac-studio' }
      })
      await act(async () => pill('Model').props.onPress())
      expect(texts()).toContain('Update Quirky on mac-studio to switch engine in this chat')
      expect(
        renderer!.root.findAll(
          (node) =>
            node.type === 'Pressable' &&
            typeof node.props.accessibilityLabel === 'string' &&
            node.props.accessibilityLabel.startsWith('Engine')
        )
      ).toEqual([])
    })

    it('offers neither the page nor the note before the host has answered', async () => {
      mount([MODEL_DESCRIPTOR], false, { agentLabel: 'Claude', harnessSwitch: null })
      await act(async () => pill('Model').props.onPress())
      expect(texts().some((text) => text.includes('Update Quirky'))).toBe(false)
    })
  })
})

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
