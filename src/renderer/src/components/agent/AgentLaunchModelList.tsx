import { ChevronDown, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PickerOptionRow, isTabStop, moveRadioFocus } from '@/components/chat/composer/ModelChip'
import { cn } from '@/lib/utils'
import { pickerModelList } from '../../../../shared/native-chat-picker-rules'
import type { AgentSessionModelOption } from '../../../../shared/agent-session-wire'
import type { SessionOptionSelectChoice } from '../../../../shared/native-chat-session-options'
import type { LaunchModelState } from './agent-launch-picker-models'
import { translate } from '@/i18n/i18n'

export function AgentLaunchModelList({
  state,
  models,
  explicitModel,
  textTask,
  fixedAgent,
  expanded,
  disabled,
  refreshing,
  onExpandedChange,
  onReset,
  onPick
}: {
  state: LaunchModelState
  models: readonly AgentSessionModelOption[]
  explicitModel?: string
  textTask: boolean
  fixedAgent: boolean
  expanded: boolean
  disabled: boolean
  refreshing: boolean
  onExpandedChange: (expanded: boolean) => void
  onReset: () => void
  onPick: (model: AgentSessionModelOption) => void
}) {
  const { top, more, current } = pickerModelList([state.model])
  const defaultModelLabel =
    textTask && state.defaultModel
      ? (models.find(({ id }) => id === state.defaultModel)?.label ?? state.defaultModel)
      : null
  const renderModel = (choice: SessionOptionSelectChoice, tabbable: boolean) => (
    <PickerOptionRow
      key={choice.value}
      label={choice.label}
      description={choice.description}
      checked={current === choice.value && (!textTask || explicitModel !== undefined)}
      tabbable={tabbable}
      disabled={disabled}
      detail={
        state.stale && choice.value === current
          ? 'No longer listed'
          : !textTask && choice.value === state.defaultModel
            ? 'Default'
            : undefined
      }
      warning={state.stale && choice.value === current}
      onSelect={() => {
        const model = models.find((row) => row.id === choice.value)
        if (model) {
          onPick(model)
        }
      }}
    />
  )
  return (
    <div
      data-launch-model-list
      className={cn('max-h-56 overflow-y-auto px-1 scrollbar-sleek', disabled && 'opacity-50')}
    >
      <div className="flex items-center justify-between gap-2 px-2 pt-1 text-xs text-muted-foreground">
        <span>{translate('auto.components.agent.AgentLaunchModelList.70b2c93bc3', 'Models')}</span>
        {refreshing && (
          <span role="status">
            {translate('auto.components.agent.AgentLaunchModelList.6e77eb4d46', 'Refreshing…')}
          </span>
        )}
      </div>
      <div
        role="radiogroup"
        aria-label={translate('auto.components.agent.AgentLaunchModelList.90df4e8d66', 'Model')}
        onKeyDown={moveRadioFocus}
      >
        {(textTask || !state.defaultModel || explicitModel !== undefined) && (
          <PickerOptionRow
            label={
              fixedAgent || (!textTask && !state.defaultModel)
                ? translate(
                    'auto.components.agent.AgentLaunchModelList.8d422137a5',
                    'Agent decides'
                  )
                : translate('auto.components.agent.AgentLaunchModelList.6a55176f84', 'Default')
            }
            detail={defaultModelLabel ? `${defaultModelLabel} from Settings` : undefined}
            checked={!explicitModel}
            tabbable={!explicitModel}
            disabled={disabled}
            onSelect={onReset}
          />
        )}
        {top.map((choice, index) =>
          renderModel(
            choice,
            current !== null &&
              (!textTask || explicitModel !== undefined) &&
              isTabStop(top, current, index)
          )
        )}
        {expanded && more.map((choice) => renderModel(choice, false))}
      </div>
      {more.length > 0 && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={disabled}
          className="w-full justify-start px-2 text-xs text-muted-foreground"
          onClick={() => onExpandedChange(!expanded)}
          aria-expanded={expanded}
        >
          {expanded ? <ChevronDown /> : <ChevronRight />}
          {expanded
            ? translate('auto.components.agent.AgentLaunchModelList.bc2d49c9cf', 'Fewer models')
            : translate(
                'auto.components.agent.AgentLaunchModelList.eddc2e1b7a',
                'More models ({{value0}})',
                { value0: more.length }
              )}
        </Button>
      )}
    </div>
  )
}
