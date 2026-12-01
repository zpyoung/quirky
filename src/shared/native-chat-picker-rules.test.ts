import { describe, expect, it } from 'vitest'
import {
  carryEffort,
  disabledReasonText,
  effortPresentation,
  effortShortLabel,
  matchPickerCommandArgument,
  modeChipLabel,
  modelChipLabel,
  nextCycledMode,
  pickerModeRows,
  pickerModelList,
  settingCaption
} from './native-chat-picker-rules'
import type { SessionOptionDescriptor } from './native-chat-session-options'

function select(
  id: string,
  currentValue: string | undefined,
  choices: [value: string, label?: string][],
  extra: Partial<SessionOptionDescriptor> = {}
): SessionOptionDescriptor {
  return {
    id,
    label: id,
    kind: {
      type: 'select',
      currentValue,
      choices: choices.map(([value, label]) => ({ value, label: label ?? value }))
    },
    valueSource: 'reported',
    transport: 'agent-session',
    settable: true,
    ...extra
  }
}

const CLAUDE_MODELS = [
  'Opus 5.5',
  'Fable 5.2',
  'Sonnet 5.5',
  'Haiku 5.5',
  'Fable 5.1',
  'Haiku 4.5',
  'Sonnet 5',
  'Opus 5',
  'Fable 5',
  'Opus 4.8',
  'Opus 4.7'
]

function modelSelect(current: string, labels = CLAUDE_MODELS) {
  return select(
    'model',
    current,
    labels.map((label): [string, string] => [label, label])
  )
}

const labelsOf = (choices: { label: string }[]) => choices.map((choice) => choice.label)

describe('pickerModelList', () => {
  it('shows the first model of each family and puts the rest under more', () => {
    const list = pickerModelList([modelSelect('Opus 5.5')])
    expect(labelsOf(list.top)).toEqual(['Opus 5.5', 'Fable 5.2', 'Sonnet 5.5', 'Haiku 5.5'])
    expect(list.more).toHaveLength(7)
    expect(list.current).toBe('Opus 5.5')
  })

  it('promotes a running older model into the top list without repeating it under more', () => {
    const list = pickerModelList([modelSelect('Opus 4.8')])
    expect(labelsOf(list.top)).toEqual([
      'Opus 5.5',
      'Fable 5.2',
      'Sonnet 5.5',
      'Haiku 5.5',
      'Opus 4.8'
    ])
    expect(labelsOf(list.more)).not.toContain('Opus 4.8')
    expect(list.more).toHaveLength(6)
  })

  it('lists every model up front when there are six or fewer', () => {
    const list = pickerModelList([modelSelect('Opus 5.5', CLAUDE_MODELS.slice(0, 6))])
    expect(list.top).toHaveLength(6)
    expect(list.more).toEqual([])
  })

  it('treats a label without digits as its own family', () => {
    const labels = ['Default', 'Auto', 'Fast', 'Opus 5', 'Opus 4', 'Sonnet 5', 'Sonnet 4']
    expect(labelsOf(pickerModelList([modelSelect('Default', labels)]).top)).toEqual([
      'Default',
      'Auto',
      'Fast',
      'Opus 5',
      'Sonnet 5'
    ])
  })

  it('returns empty lists when the snapshot has no model select', () => {
    expect(pickerModelList([])).toEqual({ top: [], more: [], current: null })
  })
})

describe('effort presentation and labels', () => {
  it('uses segments for two to five plain choices and rows otherwise', () => {
    const levels = (n: number) =>
      select(
        'effort',
        'a',
        Array.from({ length: n }, (_, i): [string] => [String.fromCharCode(97 + i)])
      )
    expect(effortPresentation(levels(2))).toBe('segmented')
    expect(effortPresentation(levels(5))).toBe('segmented')
    expect(effortPresentation(levels(1))).toBe('rows')
    expect(effortPresentation(levels(6))).toBe('rows')
    expect(effortPresentation({ ...levels(3), action: { type: 'agent-picker' } })).toBe('rows')
  })

  it('shortens known levels and keeps the label of any other', () => {
    expect(effortShortLabel({ value: 'medium', label: 'Medium' })).toBe('Med')
    expect(effortShortLabel({ value: 'xhigh', label: 'Extra high' })).toBe('XHigh')
    expect(effortShortLabel({ value: 'turbo', label: 'Turbo' })).toBe('Turbo')
  })
})

describe('carryEffort', () => {
  const snapshot = (currentEffort: string, offered: string[]) => [
    modelSelect('Sonnet 5.5'),
    select(
      'effort',
      currentEffort,
      offered.map((value): [string, string] => [value, value.toUpperCase()])
    )
  ]
  const high = { value: 'high', label: 'High' }

  it('keeps the prior effort when the new model offers it', () => {
    expect(carryEffort(high, snapshot('high', ['low', 'high', 'max']))).toEqual({
      write: null,
      notice: null
    })
    expect(carryEffort(high, snapshot('low', ['low', 'high', 'max']))).toEqual({
      write: 'high',
      notice: null
    })
  })

  it('steps down to the nearest lower level and says so', () => {
    expect(carryEffort({ value: 'max', label: 'Max' }, snapshot('low', ['low', 'medium']))).toEqual(
      { write: 'medium', notice: 'Effort is MEDIUM for Sonnet 5.5' }
    )
  })

  it('takes the lowest level when every offered level is above the prior', () => {
    expect(
      carryEffort({ value: 'low', label: 'Low' }, snapshot('high', ['medium', 'high']))
    ).toEqual({ write: 'medium', notice: 'Effort is MEDIUM for Sonnet 5.5' })
  })

  it('takes the lowest level for a prior value off the ladder', () => {
    expect(
      carryEffort({ value: 'turbo', label: 'Turbo' }, snapshot('high', ['medium', 'high']))
    ).toMatchObject({ write: 'medium' })
  })

  it('does nothing without a prior or an effort select', () => {
    expect(carryEffort(null, snapshot('high', ['high']))).toEqual({ write: null, notice: null })
    expect(carryEffort(high, [modelSelect('Opus 5.5')])).toEqual({ write: null, notice: null })
  })
})

describe('mode rows and cycling', () => {
  const claudeModes = select('permissionMode', 'ask', [
    ['full-access', 'Full access'],
    ['auto', 'Auto'],
    ['plan', 'Plan'],
    ['ask', 'Ask'],
    ['accept-edits', 'Accept edits'],
    ['custom', 'Custom']
  ])
  const at = (mode: string): SessionOptionDescriptor[] => [
    select('permissionMode', mode, [
      ['full-access'],
      ['auto'],
      ['plan'],
      ['ask'],
      ['accept-edits'],
      ['custom']
    ])
  ]

  it('orders modes plan, ask, accept-edits, auto, full-access, then unknown ones', () => {
    expect(pickerModeRows([claudeModes], true).map((row) => row.value)).toEqual([
      'plan',
      'ask',
      'accept-edits',
      'auto',
      'full-access',
      'custom'
    ])
  })

  it('leaves plan out when the host does not support it', () => {
    expect(pickerModeRows([claudeModes], false).map((row) => row.value)).not.toContain('plan')
  })

  it('maps icons, warning and checked state by value', () => {
    const byValue = Object.fromEntries(
      pickerModeRows([claudeModes], true).map((row) => [row.value, row])
    )
    expect(byValue.plan).toMatchObject({ iconName: 'ClipboardList', warning: false })
    expect(byValue.ask).toMatchObject({ iconName: 'Hand', checked: true })
    expect(byValue['full-access']).toMatchObject({ iconName: 'ShieldAlert', warning: true })
    expect(byValue.custom).toMatchObject({ iconName: 'Hand', warning: false })
  })

  it('offers Codex its three modes', () => {
    const codex = select('permissionMode', 'auto', [['ask'], ['auto'], ['full-access']])
    expect(pickerModeRows([codex], true).map((row) => row.value)).toEqual([
      'ask',
      'auto',
      'full-access'
    ])
    expect(nextCycledMode([codex], true)).toBe('ask')
  })

  it('cycles past full-access, wrapping and recovering from outside the cycle', () => {
    expect(nextCycledMode(at('ask'), true)).toBe('accept-edits')
    expect(nextCycledMode(at('auto'), true)).toBe('custom')
    expect(nextCycledMode(at('custom'), true)).toBe('plan')
    expect(nextCycledMode(at('full-access'), true)).toBe('plan')
    expect(nextCycledMode(at('plan'), false)).toBe('ask')
  })

  it('does not cycle a locked or too-short mode select', () => {
    expect(nextCycledMode([{ ...claudeModes, settable: false }], true)).toBeNull()
    expect(
      nextCycledMode([select('permissionMode', 'ask', [['ask'], ['full-access']])], true)
    ).toBeNull()
    expect(nextCycledMode([], true)).toBeNull()
  })

  it('labels the mode chip from the checked row', () => {
    expect(modeChipLabel([claudeModes])).toEqual({
      label: 'Ask',
      iconName: 'Hand',
      warning: false
    })
    expect(
      modeChipLabel([select('permissionMode', 'full-access', [['full-access', 'Full access']])])
    ).toMatchObject({ warning: true })
    expect(modeChipLabel([])).toBeNull()
  })

  it('keeps a generic mode chip when no mode row is checked', () => {
    const expected = { label: 'Mode', iconName: 'Hand', warning: false }
    expect(modeChipLabel([select('permissionMode', undefined, [['ask', 'Ask']])])).toEqual(expected)
    expect(modeChipLabel([select('permissionMode', 'gone', [['ask', 'Ask']])])).toEqual(expected)
  })
})

describe('modelChipLabel', () => {
  const effort = select('effort', 'xhigh', [['xhigh', 'Extra high']])
  const extra: SessionOptionDescriptor = {
    id: 'fast',
    label: 'Fast',
    kind: { type: 'boolean', currentValue: true },
    valueSource: 'reported',
    transport: 'agent-session',
    settable: true
  }

  it('joins the model and the short effort without ever mentioning extras', () => {
    expect(modelChipLabel([modelSelect('Opus 5.5'), effort, extra])).toBe('Opus 5.5 · XHigh')
  })

  it('falls back to whichever half exists, then Settings, then null', () => {
    expect(modelChipLabel([modelSelect('Opus 5.5')])).toBe('Opus 5.5')
    expect(modelChipLabel([effort])).toBe('XHigh')
    expect(modelChipLabel([extra])).toBe('Settings')
    expect(modelChipLabel([])).toBeNull()
  })

  it('shows Settings for an unreported model and for a command-only picker', () => {
    expect(modelChipLabel([select('model', undefined, [['m', 'Model M']])])).toBe('Settings')
    expect(
      modelChipLabel([select('model', undefined, [], { action: { type: 'agent-picker' } })])
    ).toBe('Settings')
    expect(modelChipLabel([select('model', undefined, [])])).toBeNull()
  })
})

describe('settingCaption', () => {
  const base = select('effort', 'high', [['high']])

  it('explains why a locked control is locked', () => {
    expect(
      settingCaption({ ...base, settable: false, disabledReason: 'set-when-session-starts' })
    ).toBe('Set when the session starts')
    expect(settingCaption({ ...base, settable: false })).toBe('Not available right now')
    expect(disabledReasonText('available-after-session-start')).toBe(
      'Available once the session starts'
    )
  })

  it('flags a terminal value that was sent but never read back', () => {
    expect(settingCaption({ ...base, valueSource: 'dispatched', transport: 'catalog' })).toBe(
      'Sent, not confirmed'
    )
    expect(settingCaption({ ...base, valueSource: 'dispatched' })).toBeNull()
  })

  it('flags an unreported value and stays quiet otherwise', () => {
    expect(settingCaption({ ...base, valueSource: 'unknown' })).toBe('Not reported')
    expect(settingCaption(base)).toBeNull()
  })
})

describe('matchPickerCommandArgument', () => {
  const snapshot = [
    modelSelect('Opus 5.5'),
    select('effort', 'high', [
      ['low', 'Low'],
      ['high', 'High'],
      ['max', 'Max']
    ]),
    select('permissionMode', 'ask', [
      ['ask', 'Ask'],
      ['plan', 'Plan']
    ])
  ]

  it('matches a value or label case-insensitively', () => {
    expect(matchPickerCommandArgument(snapshot, 'effort', 'MAX', false)).toEqual({ value: 'max' })
    expect(matchPickerCommandArgument(snapshot, 'model', 'fable 5.2', false)).toEqual({
      value: 'Fable 5.2'
    })
  })

  it('picks the family top-list model for a family name on /model only', () => {
    expect(matchPickerCommandArgument(snapshot, 'model', 'sonnet', false)).toEqual({
      value: 'Sonnet 5.5'
    })
    expect(matchPickerCommandArgument(snapshot, 'effort', 'sonnet', false)).toHaveProperty('error')
  })

  it('matches plan only when plan mode is available', () => {
    expect(matchPickerCommandArgument(snapshot, 'mode', 'plan', true)).toEqual({ value: 'plan' })
    expect(matchPickerCommandArgument(snapshot, 'mode', 'plan', false)).toEqual({
      error: "No mode called 'plan'"
    })
  })

  it('words a miss per command, naming the model for effort', () => {
    expect(matchPickerCommandArgument(snapshot, 'effort', 'ultra', false)).toEqual({
      error: "No effort called 'ultra' for Opus 5.5"
    })
    expect(matchPickerCommandArgument(snapshot, 'model', 'gpt', false)).toEqual({
      error: "No model called 'gpt'"
    })
  })
})
