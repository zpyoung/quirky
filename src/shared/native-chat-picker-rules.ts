import {
  AGENT_CHAT_PERMISSION_MODE_ICON_NAMES,
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID
} from './agent-chat-permission-mode'
import {
  sessionOptionDispatchUnconfirmed,
  sessionOptionValueMarker,
  type SessionOptionDescriptor,
  type SessionOptionSelectChoice
} from './native-chat-session-options'

export const PICKER_PLAN_MODE_VALUE = 'plan'

export type PickerModeRow = {
  value: string
  label: string
  description?: string
  iconName: string
  warning: boolean
  checked: boolean
}

/** An effort the agent now runs that the user did not pick; `model` is null when the snapshot names none. */
export type EffortChangeNotice = { effort: string; model: string | null }

export type EffortCarry = { write: string | null; notice: EffortChangeNotice | null }

type PickerSnapshot = readonly SessionOptionDescriptor[]
type SelectKind = Extract<SessionOptionDescriptor['kind'], { type: 'select' }>
type PickerCommand = 'model' | 'effort' | 'mode'

const MAX_UNGROUPED_MODELS = 6
const MIN_SEGMENTS = 2
const MAX_SEGMENTS = 5
const EFFORT_LADDER: readonly string[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const EFFORT_SHORT_LABELS: Readonly<Record<string, string>> = {
  minimal: 'Min',
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max'
}
const MODE_ORDER: readonly string[] = ['plan', 'ask', 'accept-edits', 'auto', 'full-access']
const FULL_ACCESS_MODE_VALUE = 'full-access'
const PLAN_ICON_NAME = 'ClipboardList'
const UNKNOWN_MODE_ICON_NAME = 'Hand'
const MODE_ICON_NAMES: Readonly<Record<string, string>> = {
  ...AGENT_CHAT_PERMISSION_MODE_ICON_NAMES,
  [PICKER_PLAN_MODE_VALUE]: PLAN_ICON_NAME
}
const COMMAND_NOUNS: Readonly<Record<PickerCommand, string>> = {
  model: 'model',
  effort: 'effort',
  mode: 'mode'
}

function selectOf(snapshot: PickerSnapshot, id: string): { kind: SelectKind } | null {
  const descriptor = snapshot.find((entry) => entry.id === id)
  return descriptor?.kind.type === 'select' ? { kind: descriptor.kind } : null
}

function selectedLabel(snapshot: PickerSnapshot, id: string): string | null {
  const select = selectOf(snapshot, id)
  if (!select) {
    return null
  }
  const current = select.kind.currentValue
  return select.kind.choices.find((choice) => choice.value === current)?.label ?? null
}

function modelFamilyKey(choice: SessionOptionSelectChoice): string {
  const digit = choice.label.search(/\d/)
  return (digit === -1 ? choice.label : choice.label.slice(0, digit)).trim().toLowerCase()
}

/** The model select split into the list shown up front and the rest behind "More models".
 *  The top list holds each family's first model in the agent's order plus the running model. */
export function pickerModelList(snapshot: PickerSnapshot): {
  top: SessionOptionSelectChoice[]
  more: SessionOptionSelectChoice[]
  current: string | null
} {
  const select = selectOf(snapshot, 'model')
  if (!select) {
    return { top: [], more: [], current: null }
  }
  const { choices, currentValue } = select.kind
  const current = currentValue ?? null
  if (choices.length <= MAX_UNGROUPED_MODELS) {
    return { top: [...choices], more: [], current }
  }
  const seenFamilies = new Set<string>()
  const top: SessionOptionSelectChoice[] = []
  const rest: SessionOptionSelectChoice[] = []
  for (const choice of choices) {
    const family = modelFamilyKey(choice)
    if (seenFamilies.has(family)) {
      rest.push(choice)
    } else {
      seenFamilies.add(family)
      top.push(choice)
    }
  }
  const promoted = rest.find((choice) => choice.value === current)
  if (promoted) {
    top.push(promoted)
  }
  return { top, more: rest.filter((choice) => choice !== promoted), current }
}

/** Segmented control for a plain select of 2-5 choices; rows for anything else. */
export function effortPresentation(descriptor: SessionOptionDescriptor): 'segmented' | 'rows' {
  return descriptor.kind.type === 'select' &&
    descriptor.kind.choices.length >= MIN_SEGMENTS &&
    descriptor.kind.choices.length <= MAX_SEGMENTS &&
    descriptor.action === undefined
    ? 'segmented'
    : 'rows'
}

/** The compact segment label for an effort; a value outside the known ladder keeps its own label. */
export function effortShortLabel(
  choice: Pick<SessionOptionSelectChoice, 'value' | 'label'>
): string {
  return Object.getOwnPropertyDescriptor(EFFORT_SHORT_LABELS, choice.value)?.value ?? choice.label
}

function ladderRank(value: string): number {
  return EFFORT_LADDER.indexOf(value)
}

/** What to do with effort once the snapshot reports a newly picked model: keep the prior effort when
 *  offered, else step down to the nearest lower level, else take the lowest. `write` is the value to
 *  send (null when already current); `notice` explains a change the user did not ask for. */
export function carryEffort(
  prior: { value: string; label: string } | null,
  snapshot: PickerSnapshot
): EffortCarry {
  const select = selectOf(snapshot, 'effort')
  if (!prior || !select || select.kind.choices.length === 0) {
    return { write: null, notice: null }
  }
  const offered = select.kind.choices
  const offeredByRank = offered
    .filter((choice) => ladderRank(choice.value) !== -1)
    .sort((a, b) => ladderRank(a.value) - ladderRank(b.value))
  const lowest = offeredByRank[0] ?? offered[0]
  const priorRank = ladderRank(prior.value)
  const target =
    offered.find((choice) => choice.value === prior.value) ??
    (priorRank === -1
      ? lowest
      : (offeredByRank.findLast((choice) => ladderRank(choice.value) <= priorRank) ?? lowest))
  const write = target.value === select.kind.currentValue ? null : target.value
  const notice =
    target.value === prior.value
      ? null
      : { effort: target.label, model: selectedLabel(snapshot, 'model') ?? null }
  return { write, notice }
}

function modeIconName(value: string): string {
  return Object.getOwnPropertyDescriptor(MODE_ICON_NAMES, value)?.value ?? UNKNOWN_MODE_ICON_NAME
}

/** The permission-mode rows in picker order. Plan is listed only when the host supports it. */
export function pickerModeRows(
  snapshot: PickerSnapshot,
  planModeAvailable: boolean
): PickerModeRow[] {
  const select = selectOf(snapshot, AGENT_CHAT_PERMISSION_MODE_OPTION_ID)
  if (!select) {
    return []
  }
  const { choices, currentValue } = select.kind
  const offered = choices.filter(
    (choice) => planModeAvailable || choice.value !== PICKER_PLAN_MODE_VALUE
  )
  const rank = (value: string) => {
    const index = MODE_ORDER.indexOf(value)
    return index === -1 ? MODE_ORDER.length : index
  }
  return offered
    .map((choice, order) => ({ choice, order }))
    .sort((a, b) => rank(a.choice.value) - rank(b.choice.value) || a.order - b.order)
    .map(({ choice }) => ({
      value: choice.value,
      label: choice.label,
      ...(choice.description === undefined ? {} : { description: choice.description }),
      iconName: modeIconName(choice.value),
      warning: choice.value === FULL_ACCESS_MODE_VALUE,
      checked: choice.value === currentValue
    }))
}

/** The mode Shift+Tab moves to: the next row, never `full-access`, wrapping. Null when the mode
 *  cannot be changed or fewer than two modes are cyclable. */
export function nextCycledMode(
  snapshot: PickerSnapshot,
  planModeAvailable: boolean
): string | null {
  const descriptor = snapshot.find((entry) => entry.id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID)
  if (!descriptor || descriptor.kind.type !== 'select' || !descriptor.settable) {
    return null
  }
  const cycle = pickerModeRows(snapshot, planModeAvailable).filter(
    (row) => row.value !== FULL_ACCESS_MODE_VALUE
  )
  if (cycle.length < 2) {
    return null
  }
  const index = cycle.findIndex((row) => row.checked)
  return (index === -1 ? cycle[0] : cycle[(index + 1) % cycle.length]).value
}

function modelPopoverHasContent(snapshot: PickerSnapshot): boolean {
  return snapshot.some((descriptor) => {
    if (descriptor.action) {
      return true
    }
    if (descriptor.id === 'model' || descriptor.id === 'effort') {
      return descriptor.kind.type === 'select' && descriptor.kind.choices.length > 0
    }
    return descriptor.id !== AGENT_CHAT_PERMISSION_MODE_OPTION_ID
  })
}

/** The model chip text: model and short effort. Extras never appear; `Settings` stands in when
 *  only extras or command rows are left; null when the popover would be empty. */
export function modelChipLabel(snapshot: PickerSnapshot): string | null {
  const model = selectedLabel(snapshot, 'model')
  const effortSelect = selectOf(snapshot, 'effort')
  const effortChoice = effortSelect?.kind.choices.find(
    (choice) => choice.value === effortSelect.kind.currentValue
  )
  const effort = effortChoice ? effortShortLabel(effortChoice) : null
  if (model && effort) {
    return `${model} · ${effort}`
  }
  if (model ?? effort) {
    return model ?? effort
  }
  return modelPopoverHasContent(snapshot) ? 'Settings' : null
}

/** The mode chip's label and icon from the checked mode row, a generic label when none is checked;
 *  null only when there are no mode rows. */
export function modeChipLabel(
  snapshot: PickerSnapshot
): { label: string; iconName: string; warning: boolean } | null {
  const rows = pickerModeRows(snapshot, true)
  if (rows.length === 0) {
    return null
  }
  const checked = rows.find((row) => row.checked)
  return checked
    ? { label: checked.label, iconName: checked.iconName, warning: checked.warning }
    : { label: 'Mode', iconName: 'Hand', warning: false }
}

/** Why the line under a control is shown: it cannot be changed, or its value is unverified. */
export type SettingCaptionKind =
  | 'available-after-session-start'
  | 'set-when-session-starts'
  | 'not-available'
  | 'unconfirmed'
  | 'unreported'

/** The caption under a control that cannot be changed or whose value is unverified, as a kind each
 *  surface words in its own language; null when there is nothing to say. */
export function settingCaption(descriptor: SessionOptionDescriptor): SettingCaptionKind | null {
  if (!descriptor.settable) {
    return descriptor.disabledReason === 'available-after-session-start' ||
      descriptor.disabledReason === 'set-when-session-starts'
      ? descriptor.disabledReason
      : 'not-available'
  }
  if (sessionOptionDispatchUnconfirmed(descriptor)) {
    return 'unconfirmed'
  }
  return sessionOptionValueMarker(descriptor) === 'unreported' ? 'unreported' : null
}

/** English wording for surfaces without a translation catalog. */
export const SETTING_CAPTION_ENGLISH: Record<SettingCaptionKind, string> = {
  'available-after-session-start': 'Available once the session starts',
  'set-when-session-starts': 'Set when the session starts',
  'not-available': 'Not available right now',
  unconfirmed: 'Sent, not confirmed',
  unreported: 'Not reported'
}

/** English wording of an effort change, for surfaces without a translation catalog. */
export function effortChangeNoticeEnglish({ effort, model }: EffortChangeNotice): string {
  return `Effort is ${effort} for ${model ?? 'this model'}`
}

function commandChoices(
  snapshot: PickerSnapshot,
  command: PickerCommand,
  planModeAvailable: boolean
): readonly { value: string; label: string }[] {
  if (command === 'mode') {
    return pickerModeRows(snapshot, planModeAvailable)
  }
  return selectOf(snapshot, command)?.kind.choices ?? []
}

/** Resolves the argument of `/model`, `/effort` or `/mode` to a value the session offers, by value
 *  or label (case-insensitive), or for `/model` by family name. A miss carries the user-facing error. */
export function matchPickerCommandArgument(
  snapshot: PickerSnapshot,
  command: PickerCommand,
  argument: string,
  planModeAvailable: boolean
): { value: string } | { error: string } {
  const wanted = argument.trim().toLowerCase()
  const exact = commandChoices(snapshot, command, planModeAvailable).find(
    (choice) => choice.value.toLowerCase() === wanted || choice.label.toLowerCase() === wanted
  )
  if (exact) {
    return { value: exact.value }
  }
  if (command === 'model') {
    const family = pickerModelList(snapshot).top.find((choice) => modelFamilyKey(choice) === wanted)
    if (family) {
      return { value: family.value }
    }
  }
  const modelLabel = selectedLabel(snapshot, 'model')
  const suffix = command === 'effort' && modelLabel ? ` for ${modelLabel}` : ''
  return { error: `No ${COMMAND_NOUNS[command]} called '${argument}'${suffix}` }
}
