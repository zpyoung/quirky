import { translate } from '@/i18n/i18n'
import { useCallback, useRef, useState, useSyncExternalStore } from 'react'
import { Check, ChevronDown, Terminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import {
  effortPresentation,
  effortShortLabel,
  modelChipLabel,
  pickerModelList,
  settingCaption
} from '../../../../../shared/native-chat-picker-rules'
import type { SessionOptionDescriptor } from '../../../../../shared/native-chat-session-options'
import type {
  ComposerEngineChoice,
  ComposerHarnessSwitch,
  ComposerSettings
} from './composer-types'
import { HarnessSection } from './HarnessSection'
import { pluginAgentModelsSummary } from './harness-row-summary'
import { PluginAgentPickerDetails, PluginAgentTag } from './PluginAgentPickerDetails'
import { pluginAgentStatusSummary } from '@/lib/plugin-agent-status'
import { settingCaptionText } from './picker-caption-text'
import { modelPopoverControls, selectedChoice } from './settings-options'

const ROW_CLASS =
  'flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50'

/** Moves focus between the radio rows of the section the key was pressed in. */
export function moveRadioFocus(event: React.KeyboardEvent<HTMLElement>): void {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (step === 0) {
    return
  }
  const radios = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not(:disabled)')
  )
  const at = event.target instanceof HTMLElement ? radios.indexOf(event.target) : -1
  if (at === -1) {
    return
  }
  event.preventDefault()
  radios[(at + step + radios.length) % radios.length]?.focus()
}

/** Roving tab stop: the checked row, or the first row when nothing is checked. */
export function isTabStop(
  choices: readonly { value: string }[],
  current: string | null | undefined,
  index: number
): boolean {
  return (
    choices[index]?.value === current || (index === 0 && !choices.some((c) => c.value === current))
  )
}

/** Focuses the checked row of `[data-option=name]` (or its first), when a command asked for it. */
export function focusPickerControl(root: HTMLElement | null, name: string | null): boolean {
  if (name === null) {
    return false
  }
  const section = root?.querySelector(`[data-option="${name}"]`)
  const target =
    section?.querySelector<HTMLElement>('[aria-checked="true"]') ??
    section?.querySelector<HTMLElement>('[role="radio"]')
  target?.focus()
  return target !== undefined && target !== null
}

/** One choice of a picker list; a description shows as a tooltip so the row stays one line. */
export function PickerOptionRow({
  label,
  description,
  checked,
  tabbable,
  disabled,
  icon,
  warning = false,
  defaulted = false,
  detail,
  badge,
  unavailable = false,
  onSelect
}: {
  label: string
  description?: string | undefined
  checked: boolean
  tabbable: boolean
  disabled: boolean
  icon?: React.ReactNode
  warning?: boolean
  defaulted?: boolean
  detail?: string
  badge?: React.ReactNode
  /** Reads as off but still takes a click, which says why. */
  unavailable?: boolean
  onSelect: () => void
}): React.JSX.Element {
  const row = (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      tabIndex={tabbable ? 0 : -1}
      disabled={disabled}
      aria-disabled={unavailable || undefined}
      className={cn(
        ROW_CLASS,
        unavailable && 'opacity-50',
        warning && 'text-status-warning hover:text-status-warning',
        defaulted && 'outline outline-dashed -outline-offset-2 outline-ring'
      )}
      onClick={onSelect}
    >
      {icon}
      {badge ? (
        <span className={cn('flex min-w-0 items-center gap-2', detail ? 'shrink-0' : 'flex-1')}>
          <span className="max-w-32 truncate">{label}</span>
          {badge}
        </span>
      ) : (
        <span className="min-w-0 flex-1 truncate">{label}</span>
      )}
      {detail && (
        <span
          className={cn(
            'text-xs text-muted-foreground',
            badge ? 'min-w-0 flex-1 truncate text-right' : 'shrink-0'
          )}
        >
          {detail}
        </span>
      )}
      {checked ? <Check className="size-3.5 shrink-0" aria-hidden /> : null}
    </button>
  )
  if (!description) {
    return row
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{row}</TooltipTrigger>
      <TooltipContent side="right">{description}</TooltipContent>
    </Tooltip>
  )
}

/** The line under a control that cannot change or whose value is unverified. */
export function PickerCaption({
  descriptor
}: {
  descriptor: SessionOptionDescriptor
}): React.JSX.Element | null {
  const caption = settingCaption(descriptor)
  return caption ? (
    <p className="px-2 pt-0.5 pb-1 text-xs text-muted-foreground">{settingCaptionText(caption)}</p>
  ) : null
}

function SectionHeading({ children }: { children: string }): React.JSX.Element {
  return <p className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground">{children}</p>
}

function engineLabel(choice: ComposerEngineChoice): string {
  return (
    choice.engines.find((engine) => engine.id === choice.current)?.label ??
    translate('components.chat.composer.engineNone', 'No engine')
  )
}

/** Which engine runs the chat: a choice until the first send, then shown and fixed. */
export function EngineSection({ choice }: { choice: ComposerEngineChoice }): React.JSX.Element {
  const heading = choice.heading ?? translate('components.chat.composer.engine', 'Engine')
  const [lookingAt, setLookingAt] = useState<string | null>(null)
  if (choice.locked) {
    return (
      <div
        data-option="engine"
        title={translate(
          'components.chat.composer.engineFixed',
          'The engine is set for this chat.'
        )}
      >
        <SectionHeading>{heading}</SectionHeading>
        <p className="px-2 py-1 text-sm">{engineLabel(choice)}</p>
      </div>
    )
  }
  const choices = choice.engines.map((engine) => ({ value: engine.id }))
  const shown = choice.engines.find((engine) => engine.id === (lookingAt ?? choice.current))
  return (
    <div data-option="engine" className="pb-1" onKeyDown={moveRadioFocus}>
      <SectionHeading>{heading}</SectionHeading>
      <div role="radiogroup" aria-label={heading}>
        {choice.engines.map((engine, index) => {
          const { plugin } = engine
          const summary = plugin?.status
            ? pluginAgentStatusSummary(plugin.status, plugin.hostLabel)
            : plugin
              ? pluginAgentModelsSummary(plugin.models)
              : null
          return (
            <PickerOptionRow
              key={engine.id}
              label={engine.label}
              checked={engine.id === choice.current}
              tabbable={isTabStop(choices, choice.current, index)}
              disabled={false}
              {...(plugin ? { badge: <PluginAgentTag /> } : {})}
              {...(summary ? { detail: summary } : {})}
              unavailable={Boolean(plugin?.status)}
              onSelect={() => {
                setLookingAt(engine.id)
                choice.prepare?.(engine.id)
                if (!plugin?.status) {
                  choice.onPick(engine.id)
                }
              }}
            />
          )
        })}
      </div>
      {shown?.plugin ? (
        <PluginAgentPickerDetails agentName={shown.label} plugin={shown.plugin} />
      ) : null}
    </div>
  )
}

/**
 * The engine and model pick and the options that belong to them, opened from the toolbar chip.
 * Where `harness` is given the chat's engine can be switched mid-chat, and it stands in for the
 * read-only engine of `engineChoice`.
 */
export function ModelChip({
  settings,
  engineChoice,
  harness,
  open,
  onOpenChange,
  focusControl,
  notice,
  onPickModel,
  onPickEffort
}: {
  settings: ComposerSettings
  /** Chat only: lists the engine ahead of the model, pickable until the first send. */
  engineChoice?: ComposerEngineChoice
  /** Chat only: the engines a started chat can switch to; takes the engine section's place. */
  harness?: ComposerHarnessSwitch
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The control a `/model`, `/effort` or `/switch` command wants focused on open. */
  focusControl: 'model' | 'effort' | 'harness' | null
  notice: string | null
  onPickModel: (value: string) => void
  onPickEffort: (value: string) => void
}): React.JSX.Element | null {
  const { surface } = settings
  const subscribe = useCallback(
    (onChange: () => void) => surface.subscribe(() => onChange()),
    [surface]
  )
  const snapshot = useSyncExternalStore(subscribe, () => surface.getSnapshot())
  const content = useRef<HTMLDivElement>(null)
  const [showMore, setShowMore] = useState(false)

  const modelLabel = modelChipLabel(snapshot)
  if (modelLabel === null && !engineChoice && !harness) {
    return null
  }
  const currentEngine =
    harness?.harnesses.find((row) => row.isCurrent)?.label ??
    (engineChoice ? engineLabel(engineChoice) : null)
  const withEngine = (text: string | null): string =>
    [currentEngine, text].filter((part): part is string => part !== null && part !== '').join(' · ')
  const { model, effort, extras, actions } = modelPopoverControls(snapshot)
  const models = pickerModelList(snapshot)
  const fullSummary = [model, effort]
    .map((descriptor) => (descriptor ? selectedChoice(descriptor)?.label : undefined))
    .filter((part): part is string => part !== undefined)
    .join(' · ')
  const label = withEngine(modelLabel)
  const fullLabel = withEngine(fullSummary || modelLabel)
  const name = translate('components.chat.composer.modelChip', 'Model and effort: {{summary}}', {
    summary: fullLabel
  })
  const modelSettable = model?.settable === true

  const modelRows = (choices: typeof models.top, rovingStop: boolean) =>
    choices.map((choice, index) => (
      <PickerOptionRow
        key={choice.value}
        label={choice.label}
        description={choice.description}
        checked={choice.value === models.current}
        tabbable={rovingStop && isTabStop(choices, models.current, index)}
        disabled={!modelSettable}
        onSelect={() => onPickModel(choice.value)}
      />
    ))

  return (
    <TooltipProvider delayDuration={400}>
      <Popover open={open} onOpenChange={onOpenChange}>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label={name}
                className="max-w-56 min-w-0 shrink"
              >
                <span className="truncate">{label}</span>
                <ChevronDown />
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="top">{fullLabel}</TooltipContent>
        </Tooltip>
        <PopoverContent
          ref={content}
          align="start"
          side="top"
          collisionPadding={8}
          wheelScroll
          onOpenAutoFocus={(event) => {
            if (focusPickerControl(content.current, focusControl)) {
              event.preventDefault()
            }
          }}
          className="w-64"
          aria-label={translate('components.chat.composer.modelPopover', 'Model and effort')}
        >
          <div className="scrollbar-sleek flex max-h-96 flex-col overflow-y-auto p-1.5">
            {harness ? (
              <HarnessSection harness={harness} onSwitched={() => onOpenChange(false)} />
            ) : engineChoice ? (
              <EngineSection choice={engineChoice} />
            ) : null}
            {model ? (
              <div data-option="model" onKeyDown={moveRadioFocus}>
                <SectionHeading>{model.label}</SectionHeading>
                <div role="radiogroup" aria-label={model.label}>
                  {modelRows(models.top, true)}
                </div>
                {models.more.length > 0 ? (
                  <Collapsible open={showMore} onOpenChange={setShowMore}>
                    <CollapsibleTrigger variant="row">
                      <span>
                        {showMore
                          ? translate('components.chat.composer.fewerModels', 'Fewer models')
                          : translate(
                              'components.chat.composer.moreModels',
                              'More models ({{count}})',
                              {
                                count: models.more.length
                              }
                            )}
                      </span>
                      <ChevronDown
                        className={cn('size-3.5 transition-transform', showMore && 'rotate-180')}
                        aria-hidden
                      />
                    </CollapsibleTrigger>
                    <CollapsibleContent
                      role="radiogroup"
                      aria-label={translate('components.chat.composer.olderModels', 'Older models')}
                    >
                      {modelRows(models.more, false)}
                    </CollapsibleContent>
                  </Collapsible>
                ) : null}
                <PickerCaption descriptor={model} />
              </div>
            ) : null}
            {effort ? (
              <div data-option="effort" className="pt-1">
                <SectionHeading>{effort.label}</SectionHeading>
                <EffortControl descriptor={effort} onPick={onPickEffort} />
                <PickerCaption descriptor={effort} />
              </div>
            ) : null}
            {notice ? (
              <p
                role="status"
                className="mx-2 mt-1.5 rounded-md bg-accent px-2 py-1 text-xs text-accent-foreground"
              >
                {notice}
              </p>
            ) : null}
            {extras.map((descriptor) => (
              <ExtraOption
                key={descriptor.id}
                descriptor={descriptor}
                onPick={(value) => void settings.setOption(descriptor.id, value)}
              />
            ))}
            {actions.length > 0 ? (
              <div className="mt-1 flex flex-col border-t border-border pt-1">
                {actions.map((descriptor) => (
                  <button
                    key={descriptor.id}
                    type="button"
                    disabled={!descriptor.settable}
                    className={ROW_CLASS}
                    onClick={() => void surface.invokeAction(descriptor.id)}
                  >
                    <Terminal className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{descriptor.label}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
    </TooltipProvider>
  )
}

export function EffortControl({
  descriptor,
  onPick,
  defaultValue
}: {
  descriptor: SessionOptionDescriptor
  onPick: (value: string) => void
  defaultValue?: string
}): React.JSX.Element | null {
  if (descriptor.kind.type !== 'select') {
    return null
  }
  const { choices, currentValue } = descriptor.kind
  if (effortPresentation(descriptor) === 'rows') {
    return (
      <div role="radiogroup" aria-label={descriptor.label} onKeyDown={moveRadioFocus}>
        {choices.map((choice, index) => (
          <PickerOptionRow
            key={choice.value}
            label={choice.label}
            description={choice.description}
            checked={choice.value === currentValue}
            defaulted={currentValue === undefined && choice.value === defaultValue}
            tabbable={isTabStop(choices, currentValue, index)}
            disabled={!descriptor.settable}
            onSelect={() => onPick(choice.value)}
          />
        ))}
      </div>
    )
  }
  return (
    <div className="px-2">
      <ToggleGroup
        type="single"
        variant="segmented"
        size="xs"
        role="radiogroup"
        aria-label={descriptor.label}
        value={currentValue ?? ''}
        disabled={!descriptor.settable}
        className="w-full"
        onValueChange={(value) => {
          if (value) {
            onPick(value)
          }
        }}
      >
        {choices.map((choice) => (
          <Tooltip key={choice.value}>
            <TooltipTrigger asChild>
              <ToggleGroupItem
                value={choice.value}
                aria-label={choice.label}
                className={cn(
                  'flex-1',
                  currentValue === undefined &&
                    choice.value === defaultValue &&
                    'outline outline-dashed -outline-offset-4 outline-ring'
                )}
              >
                {effortShortLabel(choice)}
              </ToggleGroupItem>
            </TooltipTrigger>
            <TooltipContent side="top">{choice.description ?? choice.label}</TooltipContent>
          </Tooltip>
        ))}
      </ToggleGroup>
    </div>
  )
}

function ExtraOption({
  descriptor,
  onPick
}: {
  descriptor: SessionOptionDescriptor
  onPick: (value: string | boolean) => void
}): React.JSX.Element | null {
  if (descriptor.kind.type === 'boolean') {
    return (
      <div data-option={descriptor.id}>
        <div className="flex items-center gap-2 px-2 py-1.5 text-sm">
          <span className="flex-1">{descriptor.label}</span>
          <Switch
            aria-label={descriptor.label}
            checked={descriptor.kind.currentValue}
            disabled={!descriptor.settable}
            onCheckedChange={onPick}
          />
        </div>
        <PickerCaption descriptor={descriptor} />
      </div>
    )
  }
  const { choices, currentValue } = descriptor.kind
  return (
    <div data-option={descriptor.id} onKeyDown={moveRadioFocus}>
      <SectionHeading>{descriptor.label}</SectionHeading>
      <div role="radiogroup" aria-label={descriptor.label}>
        {choices.map((choice, index) => (
          <PickerOptionRow
            key={choice.value}
            label={choice.label}
            description={choice.description}
            checked={choice.value === currentValue}
            tabbable={isTabStop(choices, currentValue, index)}
            disabled={!descriptor.settable}
            onSelect={() => onPick(choice.value)}
          />
        ))}
      </div>
      <PickerCaption descriptor={descriptor} />
    </div>
  )
}
