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
import { PluginAgentIcon } from '@/lib/plugin-agent-icon'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import { isPluginAgentId } from '../../../../shared/plugins/plugin-agent-id'
import { cn } from '@/lib/utils'
import { EffortControl } from '@/components/chat/composer/ModelChip'
import { ModeIcon, PermissionModeRows } from '@/components/chat/composer/ModeChip'
import {
  effortChangeNoticeEnglish,
  effortPresentation,
  type EffortChangeNotice,
  type PickerModeRow
} from '../../../../shared/native-chat-picker-rules'
import type { SessionOptionValue } from '../../../../shared/native-chat-session-options'
import type { StructuredAgentId } from '../../../../shared/agent-session-provider-handle'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import type { AgentLaunchPick } from './AgentLaunchPicker'
import type { LaunchModelState } from './agent-launch-picker-models'
import { translate } from '@/i18n/i18n'

export function LaunchPickerIcon({
  agent,
  engine,
  executionHostId
}: Pick<AgentLaunchPick, 'agent' | 'engine'> & { executionHostId?: string }) {
  if (agent === 'chat' && engine === PI_BOLT_AGENT_ID) {
    return <PluginAgentIcon agent={engine} executionHostId={executionHostId} />
  }
  return agent === 'chat' ? (
    <ChatProviderIcon engine={engine} executionHostId={executionHostId} />
  ) : agent === 'custom' || agent === null ? (
    <Terminal className="size-3.5" aria-hidden />
  ) : (
    <AgentIcon agent={agent} />
  )
}

export function LaunchPickerSummary({
  pick,
  details,
  label,
  mode,
  executionHostId
}: {
  pick: AgentLaunchPick
  details: readonly (string | undefined)[]
  label: string
  mode?: { label: string; warning: boolean }
  executionHostId: string
}) {
  return (
    <>
      <LaunchPickerIcon agent={pick.agent} engine={pick.engine} executionHostId={executionHostId} />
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
      {/* the mode never collapses: it is what decides whether the agent asks before acting */}
      {mode && (
        <span
          className={cn(
            'shrink-0',
            mode.warning ? 'text-status-warning-foreground' : 'text-muted-foreground'
          )}
        >
          {mode.label}
        </span>
      )}
      <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
    </>
  )
}

export function LaunchPickerSignIn({
  agent,
  executionHostId,
  hostLabel,
  refresh,
  openAccounts
}: {
  agent: StructuredAgentId
  executionHostId: string
  hostLabel: string
  refresh: (agent: string) => void
  openAccounts: () => void
}) {
  const plugin = isPluginAgentId(agent)
  return (
    <p className="flex items-center justify-between gap-2 px-3 py-1 text-xs text-status-warning-foreground">
      {plugin ? (
        translate(
          'components.chat.pluginAgent.signedOut',
          '{{agent}} has no signed-in provider. Sign in to {{agent}} in a terminal, then check again.',
          { agent: launchPickerEngineLabel(agent, executionHostId) }
        )
      ) : (
        <>
          {translate(
            'auto.components.agent.AgentLaunchPickerPane.82097ade86',
            'The agent needs a sign-in on '
          )}
          {hostLabel}.
        </>
      )}
      <Button
        type="button"
        variant="link"
        size="xs"
        onClick={plugin ? () => refresh(agent) : openAccounts}
      >
        {plugin
          ? translate('components.chat.pluginAgent.checkAgain', 'Check again')
          : translate(
              'auto.components.agent.AgentLaunchPickerPane.d86f7e51c8',
              'Accounts settings'
            )}
      </Button>
    </p>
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
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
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
          aria-label={translate(
            'auto.components.agent.AgentLaunchPickerParts.80a4964f0c',
            'Default agent'
          )}
        />
      )}
      {unavailable && (
        <CircleAlert
          className="absolute -right-0.5 -bottom-0.5 size-3 rounded-full bg-popover text-status-warning-foreground"
          aria-label={unavailable}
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
          {unavailable ? `${label}: ${unavailable}` : label}
        </TooltipContent>
      </Tooltip>
      {onSetDefault && (
        <ContextMenuContent>
          <ContextMenuItem disabled={isDefault} onSelect={onSetDefault}>
            <Star />
            {isDefault
              ? translate(
                  'auto.components.agent.AgentLaunchPickerParts.242b973884',
                  'Current default'
                )
              : translate(
                  'auto.components.agent.AgentLaunchPickerParts.34249aac54',
                  'Set as default agent'
                )}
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
  return (
    <div className="relative mx-2 mb-1 flex items-center text-muted-foreground">
      <Search className="pointer-events-none absolute left-2 size-3.5" aria-hidden />
      <Input
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        disabled={disabled}
        aria-label={translate(
          'auto.components.agent.AgentLaunchPickerParts.600da1ca13',
          'Search models and agents'
        )}
        placeholder={translate(
          'auto.components.agent.AgentLaunchPickerParts.600da1ca13',
          'Search models and agents'
        )}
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
            aria-label={translate(
              'auto.components.agent.AgentLaunchPickerParts.0064ab0da9',
              'Refresh models'
            )}
            className="absolute right-1"
            disabled={disabled || refreshing}
            onClick={onRefresh}
          >
            <RefreshCw className={cn('size-3.5', refreshing && 'motion-safe:animate-spin')} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {translate('auto.components.agent.AgentLaunchPickerParts.0064ab0da9', 'Refresh models')}
        </TooltipContent>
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
  const fastToggle = fast && (
    <Toggle
      size="sm"
      variant="outline"
      pressed={fast.on}
      disabled={disabled}
      onPressedChange={(pressed) => onOption(fast.id, pressed ? fast.onValue : fast.offValue)}
      aria-label={translate('auto.components.agent.AgentLaunchPickerParts.06e131d7bf', 'Fast')}
      className="h-6 shrink-0 gap-1 self-end px-2 text-xs"
    >
      <Zap className="size-3.5" />
      {translate('auto.components.agent.AgentLaunchPickerParts.06e131d7bf', 'Fast')}
    </Toggle>
  )
  return (
    <section className="border-t px-2 py-2">
      <div className="flex items-center justify-between gap-2 px-2 text-xs text-muted-foreground">
        <span>
          {translate('auto.components.agent.AgentLaunchPickerParts.69e298a9df', 'Effort')}
        </span>
        {effort.kind.currentValue === undefined ? (
          <span>
            {defaultEffort
              ? translate(
                  'auto.components.agent.AgentLaunchPickerParts.375a34db85',
                  'Default: {{value0}}',
                  { value0: defaultEffort.label }
                )
              : translate(
                  'auto.components.agent.AgentLaunchPickerParts.bc79b00a3f',
                  'Agent decides'
                )}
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
            {translate(
              'auto.components.agent.AgentLaunchPickerParts.54d5af0cd5',
              'Reset to default'
            )}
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
          {effortChangeNoticeEnglish(notice)}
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
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={
            selected
              ? translate(
                  'auto.components.agent.AgentLaunchPickerParts.f31399bf6f',
                  'Permission mode: {{value0}}',
                  { value0: selected.label }
                )
              : translate(
                  'auto.components.agent.AgentLaunchPickerParts.bef0876115',
                  'Permission mode'
                )
          }
          className={cn(selected?.warning && 'text-status-warning-foreground')}
        >
          {selected && <ModeIcon name={selected.iconName} />}
          {selected?.label ??
            translate('auto.components.agent.AgentLaunchPickerParts.d85da395b6', 'Mode')}
          <ChevronsUpDown className="size-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        className="w-48 bg-popover p-1 dark:bg-popover"
        aria-label={translate(
          'auto.components.agent.AgentLaunchPickerParts.bef0876115',
          'Permission mode'
        )}
      >
        <PermissionModeRows
          rows={rows}
          label={translate(
            'auto.components.agent.AgentLaunchPickerParts.bef0876115',
            'Permission mode'
          )}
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
  if (agent === 'chat') {
    return 'Chat'
  }
  if (agent === 'custom') {
    return 'Custom command'
  }
  return agent === null ? 'Blank Terminal' : getAgentLabel(agent)
}

/** An agent's name; a plugin's agent is named as `executionHostId` lists it. */
export function launchPickerEngineLabel(agent: StructuredAgentId, executionHostId: string): string {
  return isTuiAgent(agent)
    ? launchPickerAgentLabel(agent)
    : structuredAgentLabel(agent, executionHostId)
}
