import { useState, type ReactNode } from 'react'
import { ChevronsUpDown, CircleAlert, RefreshCw, Search, Star, Terminal, Zap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Toggle } from '@/components/ui/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentIcon, ChatProviderIcon, getAgentLabel } from '@/lib/agent-catalog'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { EffortControl } from '@/components/chat/composer/ModelChip'
import { ModeIcon, PermissionModeRows } from '@/components/chat/composer/ModeChip'
import {
  effortPresentation,
  type EffortChangeNotice,
  type PickerModeRow
} from '../../../../shared/native-chat-picker-rules'
import type { SessionOptionValue } from '../../../../shared/native-chat-session-options'
import type { AgentLaunchPick } from './AgentLaunchPicker'
import type { LaunchModelState } from './agent-launch-picker-models'

export function LaunchPickerIcon({ agent, engine }: Pick<AgentLaunchPick, 'agent' | 'engine'>) {
  return agent === 'chat' ? (
    <ChatProviderIcon engine={engine} />
  ) : agent === 'custom' || agent === null ? (
    <Terminal className="size-3.5" aria-hidden />
  ) : (
    <AgentIcon agent={agent} />
  )
}

export function LaunchPickerSummary({
  pick,
  details,
  label
}: {
  pick: AgentLaunchPick
  details: readonly (string | undefined)[]
  label: string
}) {
  return (
    <>
      <LaunchPickerIcon agent={pick.agent} engine={pick.engine} />
      <span className="shrink-0">{label}</span>
      <span className="@container flex min-w-0 flex-1 items-center gap-1 text-muted-foreground">
        {details[0] && (
          <span className="hidden min-w-0 truncate @min-[4.75rem]:inline">· {details[0]}</span>
        )}
        {details[1] && <span className="hidden shrink-0 @min-[9rem]:inline">· {details[1]}</span>}
        {details[2] && (
          <span className="hidden shrink-0 @min-[12.5rem]:inline">· {details[2]}</span>
        )}
      </span>
      <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
    </>
  )
}

export function AgentRailTile({
  label,
  selected,
  unavailable,
  disabled,
  isDefault,
  dimmed,
  onSelect,
  onSetDefault,
  children
}: {
  label: string
  selected: boolean
  unavailable?: string
  disabled?: boolean
  isDefault?: boolean
  dimmed?: boolean
  onSelect: () => void
  onSetDefault?: () => void
  children: ReactNode
}) {
  const defaultLabel = isDefault
    ? translate('agentLaunchPicker.defaultAgent', 'Default agent')
    : undefined
  const description =
    defaultLabel && unavailable ? `${defaultLabel} · ${unavailable}` : (defaultLabel ?? unavailable)
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      aria-description={description}
      aria-pressed={selected}
      aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : onSelect}
      data-current={selected || undefined}
      className={cn(
        'relative shrink-0',
        selected && 'bg-accent ring-1 ring-inset ring-ring',
        (dimmed || unavailable) && !selected && 'opacity-60'
      )}
    >
      {children}
      {isDefault && (
        <Star
          className="absolute -top-0.5 -right-0.5 size-2.5 fill-primary text-primary"
          aria-hidden
        />
      )}
      {unavailable && (
        <CircleAlert
          className="absolute -right-0.5 -bottom-0.5 size-3 rounded-full bg-popover text-status-warning-foreground"
          aria-hidden
        />
      )}
    </Button>
  )
  return (
    <ContextMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          {onSetDefault ? <ContextMenuTrigger asChild>{button}</ContextMenuTrigger> : button}
        </TooltipTrigger>
        <TooltipContent side="left">
          {description
            ? translate('agentLaunchPicker.agentStatus', '{{agent}}: {{status}}', {
                agent: label,
                status: description
              })
            : label}
        </TooltipContent>
      </Tooltip>
      {onSetDefault && (
        <ContextMenuContent>
          <ContextMenuItem disabled={isDefault} onSelect={onSetDefault}>
            <Star />
            {isDefault
              ? translate('agentLaunchPicker.currentDefault', 'Current default')
              : translate('agentLaunchPicker.setDefaultAgent', 'Set as default agent')}
          </ContextMenuItem>
        </ContextMenuContent>
      )}
    </ContextMenu>
  )
}

export function LaunchPickerSearch({
  query,
  onQueryChange,
  onEnter,
  onRefresh,
  refreshing,
  disabled
}: {
  query: string
  onQueryChange: (value: string) => void
  onEnter: () => void
  onRefresh: () => void
  refreshing: boolean
  disabled: boolean
}) {
  const searchLabel = translate('agentLaunchPicker.searchModels', 'Search models and agents')
  const refreshLabel = translate('agentLaunchPicker.refreshModels', 'Refresh models')
  return (
    <div className="relative mx-2 mb-1 flex items-center text-muted-foreground">
      <Search className="pointer-events-none absolute left-2 size-3.5" aria-hidden />
      <Input
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        disabled={disabled}
        aria-label={searchLabel}
        placeholder={searchLabel}
        className="h-8 pr-8 pl-7 text-xs"
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.stopPropagation()
            onEnter()
          } else if (event.key === 'ArrowDown') {
            const first = event.currentTarget
              .closest('[data-agent-launch-picker]')
              ?.querySelector<HTMLElement>('[data-launch-model-list] [role="radio"]:not(:disabled)')
            if (first) {
              event.preventDefault()
              first.focus()
            }
          }
        }}
      />
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={refreshLabel}
            className="absolute right-1"
            disabled={disabled || refreshing}
            onClick={onRefresh}
          >
            <RefreshCw className={cn('size-3.5', refreshing && 'motion-safe:animate-spin')} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{refreshLabel}</TooltipContent>
      </Tooltip>
    </div>
  )
}

export function LaunchEffortAndSpeed({
  state,
  notice,
  disabled,
  onOption
}: {
  state: LaunchModelState
  notice: EffortChangeNotice | null
  disabled: boolean
  onOption: (id: string, value: SessionOptionValue | undefined) => void
}) {
  const { effort, defaultEffort, fast } = state
  if (!effort.kind.choices.length && !fast) {
    return null
  }
  const fastLabel = translate('agentLaunchPicker.fast', 'Fast')
  const fastToggle = fast && (
    <Toggle
      size="sm"
      variant="outline"
      pressed={fast.on}
      disabled={disabled}
      onPressedChange={(pressed) => onOption(fast.id, pressed ? fast.onValue : fast.offValue)}
      aria-label={fastLabel}
      className="h-6 shrink-0 gap-1 self-end px-2 text-xs"
    >
      <Zap className="size-3.5" />
      {fastLabel}
    </Toggle>
  )
  return (
    <section className="border-t px-2 py-2">
      <div className="flex items-center justify-between gap-2 px-2 text-xs text-muted-foreground">
        <span>{translate('agentLaunchPicker.effort', 'Effort')}</span>
        {effort.kind.currentValue === undefined ? (
          <span>
            {defaultEffort
              ? translate('agentLaunchPicker.namedDefault', 'Default: {{name}}', {
                  name: defaultEffort.label
                })
              : translate('agentLaunchPicker.agentDecides', 'Agent decides')}
          </span>
        ) : (
          <Button
            type="button"
            size="xs"
            variant="link"
            disabled={disabled}
            className="h-auto p-0"
            onClick={() => onOption('effort', undefined)}
          >
            {translate('agentLaunchPicker.resetDefault', 'Reset to default')}
          </Button>
        )}
      </div>
      <div
        className={cn(
          'mt-1 flex',
          effortPresentation(effort) === 'rows' && effort.kind.choices.length > 0
            ? 'flex-col gap-1'
            : 'items-start'
        )}
      >
        <div className="min-w-0 flex-1">
          <EffortControl
            descriptor={effort}
            defaultValue={defaultEffort?.value}
            onPick={(value) => onOption('effort', value)}
          />
        </div>
        {fastToggle}
      </div>
      {notice && (
        <p role="status" className="px-2 pt-1 text-xs text-primary">
          {notice.model
            ? translate('agentLaunchPicker.changedEffort', 'Effort is {{effort}} for {{model}}', {
                effort: notice.effort,
                model: notice.model
              })
            : translate(
                'agentLaunchPicker.changedEffortCurrent',
                'Effort is {{effort}} for this model',
                {
                  effort: notice.effort
                }
              )}
        </p>
      )}
    </section>
  )
}

export function LaunchPermissionsMenu({
  rows,
  onPick
}: {
  rows: PickerModeRow[]
  onPick: (mode: string) => void
}) {
  const [open, setOpen] = useState(false)
  const selected = rows.find(({ checked }) => checked)
  if (!rows.length) {
    return null
  }
  const modeLabel = translate('components.chat.composer.modePopover', 'Permission mode')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={
            selected
              ? translate('components.chat.composer.modeChip', 'Permission mode: {{mode}}', {
                  mode: selected.label
                })
              : modeLabel
          }
          className={cn(selected?.warning && 'text-status-warning-foreground')}
        >
          {selected && <ModeIcon name={selected.iconName} />}
          {selected?.label ?? translate('agentLaunchPicker.mode', 'Mode')}
          <ChevronsUpDown className="size-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        className="w-48 bg-popover p-1 dark:bg-popover"
        aria-label={modeLabel}
      >
        <PermissionModeRows
          rows={rows}
          label={modeLabel}
          settable
          onPick={(mode) => {
            onPick(mode)
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

export function launchPickerAgentLabel(agent: AgentLaunchPick['agent']): string {
  switch (agent) {
    case 'chat':
      return translate('agentLaunchPicker.chat', 'Chat')
    case 'custom':
      return translate('agentLaunchPicker.customCommand', 'Custom command')
    case null:
      return translate('agentLaunchPicker.blankTerminal', 'Blank Terminal')
    default:
      return getAgentLabel(agent)
  }
}
