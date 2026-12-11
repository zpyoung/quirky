import { translate } from '@/i18n/i18n'
import type {
  AgentSessionModelCatalogResult,
  AgentSessionModelOption
} from '../../../../shared/agent-session-wire'
import { getAgentSessionOptionLaunchCatalog } from '../../../../shared/agent-session-option-launch'
import type {
  AgentLaunchOptionSelection,
  AgentLaunchOverrides
} from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type {
  SessionOptionDescriptor,
  SessionOptionSelectChoice
} from '../../../../shared/native-chat-session-options'
import { carryEffort } from '../../../../shared/native-chat-picker-rules'
import type { TuiAgent } from '../../../../shared/tui-agent'

const NO_MODELS: AgentSessionModelOption[] = []
const seeds = new Map<TuiAgent, AgentSessionModelOption[]>()

export type LaunchPickerUnavailable = 'disabled' | 'not-installed'

export function launchPickerUnavailableLabel(
  reason: LaunchPickerUnavailable | undefined
): string | undefined {
  if (reason === 'disabled') {
    return translate('agentLaunchPicker.disabled', 'Disabled')
  }
  return reason === 'not-installed'
    ? translate('agentLaunchPicker.notInstalled', 'Not installed')
    : undefined
}

export function launchPickerModels(
  agent: TuiAgent,
  catalog?: AgentSessionModelCatalogResult
): readonly AgentSessionModelOption[] {
  if (catalog && catalog.origin !== 'unknown' && catalog.models.length) {
    return catalog.models
  }
  const cached = seeds.get(agent)
  if (cached) {
    return cached
  }
  const source = getAgentSessionOptionLaunchCatalog(agent)
  if (!source) {
    return NO_MODELS
  }
  const models = source.models.map((model) => {
    const effort = model.options.find((option) => option.id === 'effort')?.kind
    return {
      id: model.id,
      label: model.label,
      description: model.description,
      isDefault: model.isDefault === true,
      efforts: effort?.type === 'select' ? effort.choices : [],
      supportsFastMode: model.options.some((option) => option.id === 'fastMode'),
      supportsAutoMode: model.supportsAutoMode
    }
  })
  seeds.set(agent, models)
  return models
}

type LaunchOptionDescriptor = SessionOptionDescriptor & {
  kind: Extract<SessionOptionDescriptor['kind'], { type: 'select' }>
}

export type LaunchModelState = {
  model: LaunchOptionDescriptor
  effort: LaunchOptionDescriptor
  current: AgentSessionModelOption | undefined
  defaultModel: string | undefined
  defaultEffort: SessionOptionSelectChoice | undefined
  modelLabel: string
  effortLabel: string | undefined
  stale: boolean
  fast: null | {
    id: string
    on: boolean
    explicit: boolean
    onValue: string | boolean
    offValue: string | boolean
  }
}

export function launchSelectDescriptor(
  id: string,
  label: string,
  choices: SessionOptionSelectChoice[],
  currentValue: string | undefined,
  disabled: boolean
): LaunchOptionDescriptor {
  return {
    id,
    label,
    kind: { type: 'select' as const, choices, currentValue },
    transport: 'catalog',
    valueSource: 'default',
    settable: !disabled
  } satisfies SessionOptionDescriptor
}

export function launchModelState(
  models: readonly AgentSessionModelOption[],
  overrides: AgentLaunchOverrides | undefined,
  defaults: AgentLaunchOptionSelection | undefined,
  disabled: boolean
): LaunchModelState {
  const defaultModel = defaults?.model
  const effective = overrides?.model ?? defaultModel
  const current = models.find((model) => model.id === effective)
  const choices = models.map(({ id, label, description }) => ({ value: id, label, description }))
  if (effective && !current) {
    choices.push({ value: effective, label: effective, description: undefined })
  }
  const pickedEffort = overrides?.optionValues?.effort
  const configured = effective === defaultModel ? defaults?.optionValues?.effort : undefined
  const effort = launchSelectDescriptor(
    'effort',
    translate('agentLaunchPicker.effort', 'Effort'),
    current?.efforts ?? [],
    typeof pickedEffort === 'string' ? pickedEffort : undefined,
    disabled
  )
  const defaultEffort = effort.kind.choices.find(({ value }) => value === configured)
  const fastTier = current?.serviceTiers?.find(({ value }) => value.toLowerCase() === 'fast')?.value
  const speedId = fastTier ? 'serviceTier' : current?.supportsFastMode ? 'fastMode' : null
  const fastValue = fastTier ?? true
  const speedOverride = speedId ? overrides?.optionValues?.[speedId] : undefined
  const defaultSpeed =
    speedId && effective === defaultModel ? defaults?.optionValues?.[speedId] : undefined
  return {
    model: launchSelectDescriptor(
      'model',
      translate('agentLaunchPicker.model', 'Model'),
      choices,
      effective,
      disabled
    ),
    effort,
    current,
    defaultModel,
    defaultEffort,
    modelLabel:
      current?.label ?? effective ?? translate('agentLaunchPicker.agentDecides', 'Agent decides'),
    effortLabel:
      effort.kind.choices.find(({ value }) => value === pickedEffort)?.label ??
      (typeof pickedEffort === 'string' ? pickedEffort : undefined),
    stale: !!effective && !current,
    fast: speedId
      ? {
          id: speedId,
          on: (speedOverride ?? defaultSpeed) === fastValue,
          explicit: speedOverride === fastValue,
          onValue: fastValue,
          offValue: fastTier ? 'default' : false
        }
      : null
  }
}

export function pickLaunchModel(
  previous: AgentLaunchOverrides | undefined,
  nextModel: AgentSessionModelOption
) {
  const prior = previous?.optionValues?.effort
  const options = { ...previous?.optionValues }
  const effort = carryEffort(typeof prior === 'string' ? { value: prior, label: prior } : null, [
    launchSelectDescriptor(
      'model',
      'Model',
      [{ value: nextModel.id, label: nextModel.label }],
      nextModel.id,
      false
    ),
    launchSelectDescriptor('effort', 'Effort', nextModel.efforts, undefined, false)
  ])
  if (effort.write === null) {
    delete options.effort
  } else {
    options.effort = effort.write
  }
  if (previous?.model !== nextModel.id) {
    delete options.fastMode
    delete options.serviceTier
  }
  return {
    overrides: { ...previous, model: nextModel.id, optionValues: options },
    notice: effort.notice
  }
}
