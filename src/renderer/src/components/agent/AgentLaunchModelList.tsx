import { ChevronDown, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PickerOptionRow, isTabStop, moveRadioFocus } from '@/components/chat/composer/ModelChip'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { pickerModelList } from '../../../../shared/native-chat-picker-rules'
import type { AgentSessionModelOption } from '../../../../shared/agent-session-wire'
import type { SessionOptionSelectChoice } from '../../../../shared/native-chat-session-options'
import type { LaunchModelState } from './agent-launch-picker-models'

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
          ? translate('agentLaunchPicker.modelNoLongerListed', 'No longer listed')
          : !textTask && choice.value === state.defaultModel
            ? translate('agentLaunchPicker.default', 'Default')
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
        <span>{translate('agentLaunchPicker.models', 'Models')}</span>
        {refreshing && (
          <span role="status">{translate('agentLaunchPicker.refreshing', 'Refreshing…')}</span>
        )}
      </div>
      <div
        role="radiogroup"
        aria-label={translate('agentLaunchPicker.model', 'Model')}
        onKeyDown={moveRadioFocus}
      >
        {(textTask || !state.defaultModel || explicitModel !== undefined) && (
          <PickerOptionRow
            label={
              fixedAgent || (!textTask && !state.defaultModel)
                ? translate('agentLaunchPicker.agentDecides', 'Agent decides')
                : translate('agentLaunchPicker.default', 'Default')
            }
            detail={
              defaultModelLabel
                ? translate('agentLaunchPicker.modelFromSettings', '{{model}} from Settings', {
                    model: defaultModelLabel
                  })
                : undefined
            }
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
            ? translate('agentLaunchPicker.fewerModels', 'Fewer models')
            : translate('agentLaunchPicker.moreModels', 'More models ({{modelCount}})', {
                modelCount: more.length
              })}
        </Button>
      )}
    </div>
  )
}
