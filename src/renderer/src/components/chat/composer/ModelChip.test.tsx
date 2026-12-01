// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionOptionDescriptor } from '../../../../../shared/native-chat-session-options'
import type { ComposerEngineChoice, ComposerSettings } from './composer-types'
import { ModelChip } from './ModelChip'

const select = (
  id: string,
  label: string,
  currentValue: string,
  choices: [value: string, label: string][],
  overrides: Partial<SessionOptionDescriptor> = {}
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
  settable: true,
  ...overrides
})

const MODELS: [string, string][] = [
  ['opus-55', 'Opus 5.5'],
  ['fable-52', 'Fable 5.2'],
  ['sonnet-55', 'Sonnet 5.5'],
  ['haiku-55', 'Haiku 5.5'],
  ['fable-51', 'Fable 5.1'],
  ['haiku-45', 'Haiku 4.5'],
  ['sonnet-5', 'Sonnet 5'],
  ['opus-5', 'Opus 5']
]
const EFFORTS: [string, string][] = [
  ['low', 'Low'],
  ['medium', 'Medium'],
  ['high', 'High'],
  ['max', 'Max']
]

const baseSnapshot = (): SessionOptionDescriptor[] => [
  select('model', 'Model', 'opus-55', MODELS),
  select('effort', 'Effort', 'high', EFFORTS)
]

function settingsOf(snapshot: SessionOptionDescriptor[]): ComposerSettings {
  return {
    surface: {
      getSnapshot: () => snapshot,
      setOption: vi.fn(),
      invokeAction: vi.fn().mockResolvedValue({ snapshot }),
      subscribe: () => () => {}
    },
    setOption: vi.fn().mockResolvedValue(true)
  }
}

function renderChip(
  snapshot: SessionOptionDescriptor[],
  props: { notice?: string | null; focusControl?: 'model' | 'effort' | null } = {}
) {
  const settings = settingsOf(snapshot)
  const onPickModel = vi.fn()
  const onPickEffort = vi.fn()
  render(
    <ModelChip
      settings={settings}
      open
      onOpenChange={() => {}}
      focusControl={props.focusControl ?? null}
      notice={props.notice ?? null}
      onPickModel={onPickModel}
      onPickEffort={onPickEffort}
    />
  )
  return { settings, onPickModel, onPickEffort }
}

afterEach(cleanup)

describe('ModelChip', () => {
  it('labels the chip with the model and short effort, naming both in full for screen readers', () => {
    renderChip(baseSnapshot())
    const chip = screen.getByRole('button', { name: 'Model and effort: Opus 5.5 · High' })
    expect(chip).toHaveTextContent('Opus 5.5 · High')
  })

  it('shows the newest model per family and keeps the rest behind More models', () => {
    const { onPickModel } = renderChip(baseSnapshot())
    expect(screen.getAllByRole('radio', { name: /^(Opus|Fable|Sonnet|Haiku) \d/ })).toHaveLength(4)
    expect(screen.queryByRole('radio', { name: 'Fable 5.1' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'More models (4)' }))
    expect(screen.getByRole('button', { name: 'Fewer models' })).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'Fable 5.1' }))
    expect(onPickModel).toHaveBeenCalledWith('fable-51')
  })

  it('picks effort from the segmented control by its short labels', () => {
    const { onPickEffort } = renderChip(baseSnapshot())
    expect(screen.getByText('Med')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'Medium' }))
    expect(onPickEffort).toHaveBeenCalledWith('medium')
  })

  it('lists effort as rows when the model offers more than five levels', () => {
    const levels: [string, string][] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map(
      (value) => [value, `Level ${value}`]
    )
    const { onPickEffort } = renderChip([select('effort', 'Effort', 'low', levels)])
    fireEvent.click(screen.getByRole('radio', { name: 'Level max' }))
    expect(onPickEffort).toHaveBeenCalledWith('max')
  })

  it('moves focus down the model list with the arrow keys', () => {
    renderChip(baseSnapshot())
    const first = screen.getByRole('radio', { name: 'Opus 5.5' })
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(screen.getByRole('radio', { name: 'Fable 5.2' })).toHaveFocus()
    fireEvent.keyDown(document.activeElement ?? first, { key: 'ArrowUp' })
    expect(first).toHaveFocus()
  })

  it('opens on the checked effort when a command asks for it', () => {
    renderChip(baseSnapshot(), { focusControl: 'effort' })
    expect(screen.getByRole('radio', { name: 'High' })).toHaveFocus()
  })

  it('dims a control the session cannot change and says why under it', () => {
    renderChip([
      select('model', 'Model', 'opus-55', MODELS),
      select('effort', 'Effort', 'high', EFFORTS, {
        settable: false,
        disabledReason: 'available-after-session-start'
      })
    ])
    expect(screen.getByRole('radio', { name: 'Low' })).toBeDisabled()
    expect(screen.getByText('Available once the session starts')).toBeTruthy()
  })

  it('captions an effort that was sent to the terminal and never read back', () => {
    renderChip([
      select('effort', 'Effort', 'high', EFFORTS, {
        valueSource: 'dispatched',
        transport: 'catalog'
      })
    ])
    expect(screen.getByText('Sent, not confirmed')).toBeTruthy()
  })

  it('shows the carry-over notice under effort', () => {
    renderChip(baseSnapshot(), { notice: 'Effort is High for Haiku 5.5' })
    expect(screen.getByRole('status')).toHaveTextContent('Effort is High for Haiku 5.5')
  })

  it('writes extras through the controller and runs command rows on the surface', () => {
    const snapshot: SessionOptionDescriptor[] = [
      ...baseSnapshot(),
      {
        id: 'fast',
        label: 'Fast mode',
        kind: { type: 'boolean', currentValue: false },
        valueSource: 'applied',
        transport: 'agent-session',
        settable: true
      },
      {
        ...select('thinking', 'Thinking', 'on', [['on', 'On']]),
        action: { type: 'agent-picker' },
        label: "Open agent's /thinking picker"
      }
    ]
    const { settings } = renderChip(snapshot)
    fireEvent.click(screen.getByRole('switch', { name: 'Fast mode' }))
    expect(settings.setOption).toHaveBeenCalledWith('fast', true)
    fireEvent.click(screen.getByRole('button', { name: "Open agent's /thinking picker" }))
    expect(settings.surface.invokeAction).toHaveBeenCalledWith('thinking')
  })

  it('stays out of the toolbar when there is nothing to pick', () => {
    const { container } = render(
      <ModelChip
        settings={settingsOf([])}
        open={false}
        onOpenChange={() => {}}
        focusControl={null}
        notice={null}
        onPickModel={() => {}}
        onPickEffort={() => {}}
      />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('re-renders when the agent reports a new model', () => {
    let snapshot = baseSnapshot()
    const listeners = new Set<(next: SessionOptionDescriptor[]) => void>()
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
      setOption: vi.fn()
    }
    render(
      <ModelChip
        settings={settings}
        open
        onOpenChange={() => {}}
        focusControl={null}
        notice={null}
        onPickModel={() => {}}
        onPickEffort={() => {}}
      />
    )
    act(() => {
      snapshot = [
        select('model', 'Model', 'fable-52', MODELS),
        select('effort', 'Effort', 'high', EFFORTS)
      ]
      listeners.forEach((listener) => listener(snapshot))
    })
    expect(screen.getByRole('radio', { name: 'Fable 5.2' })).toHaveAttribute('aria-checked', 'true')
  })
})

describe('ModelChip engine choice', () => {
  const ENGINES = [
    { id: 'claude', label: 'Claude' },
    { id: 'codex', label: 'Codex' }
  ] as const
  const choice = (overrides: Partial<ComposerEngineChoice> = {}): ComposerEngineChoice => ({
    engines: [...ENGINES],
    current: 'claude',
    locked: false,
    onPick: vi.fn(),
    ...overrides
  })

  function renderWithEngine(engineChoice: ComposerEngineChoice, snapshot = baseSnapshot()) {
    render(
      <ModelChip
        settings={settingsOf(snapshot)}
        engineChoice={engineChoice}
        open
        onOpenChange={() => {}}
        focusControl={null}
        notice={null}
        onPickModel={() => {}}
        onPickEffort={() => {}}
      />
    )
  }

  it('lists the engines before the model and effort, and picks one', () => {
    const engineChoice = choice()
    renderWithEngine(engineChoice)

    const groups = screen
      .getAllByRole('radiogroup')
      .map((group) => group.getAttribute('aria-label'))
    expect(groups.slice(0, 3)).toEqual(['Engine', 'Model', 'Effort'])
    expect(screen.getByRole('radio', { name: 'Claude' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('radio', { name: 'Codex' }))
    expect(engineChoice.onPick).toHaveBeenCalledWith('codex')
  })

  it('names the engine in the chip next to the model and effort in force', () => {
    renderWithEngine(choice())

    expect(
      screen.getByRole('button', { name: 'Model and effort: Claude · Opus 5.5 · High' })
    ).toHaveTextContent('Claude · Opus 5.5 · High')
  })

  it('shows the engine read-only once the first message has gone', () => {
    renderWithEngine(choice({ engines: [ENGINES[1]], current: 'codex', locked: true }))

    expect(screen.queryByRole('radiogroup', { name: 'Engine' })).toBeNull()
    expect(screen.getByText('Codex', { selector: 'p' })).toBeTruthy()
    expect(screen.getByTitle('The engine is set for this chat.')).toBeTruthy()
    expect(screen.getByRole('radiogroup', { name: 'Model' })).toBeTruthy()
  })

  it('still draws the chip, saying there is no engine, when no engine runs the chat', () => {
    renderWithEngine(choice({ engines: [], current: null }), [])

    expect(screen.getByRole('button', { name: /No engine/ })).toBeTruthy()
  })
})
