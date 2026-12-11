import { useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { AgentCatalogEntry } from '@/lib/agent-catalog'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { useAgentDetectionTargetForWorktree } from '@/hooks/useAgentDetectionTarget'
import { translate } from '@/i18n/i18n'
import {
  describeOverriddenOptionIds,
  inheritAgentLaunchOptions,
  normalizeAgentLaunchOverrides,
  type AgentLaunchOverrides
} from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import {
  normalizeAgentLaunchDefault,
  setAgentPickerOption
} from '../../../../shared/agent-launch-picker-defaults'
import {
  launchPermissionChoices,
  terminalLaunchPermissionMode
} from '../../../../shared/agent-launch-picker-permissions'
import { newChatPermissionModeForSettings } from '../../../../shared/agent-chat-permission-mode'
import {
  pickerModeRows,
  type EffortChangeNotice
} from '../../../../shared/native-chat-picker-rules'
import { resolveTuiAgentLaunchArgs } from '../../../../shared/tui-agent-launch-defaults'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { isTuiAgentEnabled } from '../../../../shared/tui-agent-selection'
import type { AgentSessionModelOption } from '../../../../shared/agent-session-wire'
import type { SessionOptionValue } from '../../../../shared/native-chat-session-options'
import type { TuiAgent } from '../../../../shared/tui-agent'
import {
  launchModelState,
  launchPickerModels,
  launchSelectDescriptor,
  pickLaunchModel,
  type LaunchPickerUnavailable
} from './agent-launch-picker-models'
import { LaunchPickerSummary, launchPickerAgentLabel } from './AgentLaunchPickerParts'
import { useAgentLaunchPickerHost, useLaunchPickerCatalog } from './use-agent-launch-picker-host'
import { AgentLaunchPickerPane } from './AgentLaunchPickerPane'
import { isAgentPickerQueryTooLarge, searchAgentPickerEntries } from '@/lib/agent-picker-search'

export type AgentLaunchPick = {
  agent: TuiAgent | null | 'chat' | 'custom'
  engine?: TuiAgent
  overrides?: AgentLaunchOverrides
}

type DefaultAgent = TuiAgent | 'blank' | null

type AgentLaunchPickerProps = {
  value: AgentLaunchPick
  onValueChange: (pick: AgentLaunchPick) => void
  agents?: readonly AgentCatalogEntry[]
  detectedAgents?: readonly TuiAgent[]
  target?: AgentDetectionTarget | null
  worktreeId?: string | null
  defaultAgent?: DefaultAgent
  onSetDefault?: (agent: DefaultAgent) => void
  onOpenManageAgents?: () => void
  allowBlankTerminal?: boolean
  allowChat?: boolean
  textTask?: boolean
  hideMode?: boolean
  fixedAgent?: boolean
  /** The parent menu already owns the popover. */
  embedded?: boolean
  disabled?: boolean
  optionsDisabled?: boolean
  disabledReason?: string
  triggerClassName?: string
  triggerIcon?: ReactNode
  portalContainer?: HTMLElement | null
  inheritChatDefaults?: boolean
  id?: string
  ariaLabel?: string
  onTriggerEnter?: () => void
  clearSelection?: { cleared: boolean; onClear: () => void }
}

function agentOf(pick: AgentLaunchPick): TuiAgent | null {
  return pick.agent === 'chat' ? (pick.engine ?? null) : isTuiAgent(pick.agent) ? pick.agent : null
}

function launchPermissionLabel(value: string, label: string): string {
  switch (value) {
    case 'plan':
      return translate('agentLaunchPicker.permissionPlan', 'Plan')
    case 'ask':
      return translate('agentLaunchPicker.permissionAsk', 'Ask')
    case 'accept-edits':
      return translate('agentLaunchPicker.permissionAcceptEdits', 'Accept edits')
    case 'auto':
      return translate('agentLaunchPicker.permissionAuto', 'Auto')
    case 'full-access':
      return translate('agentLaunchPicker.permissionFullAccess', 'Full access')
    default:
      return label
  }
}

function warnStale(model: string, agent: TuiAgent): string {
  return translate(
    'agentLaunchPicker.stale',
    '{{model}} isn’t listed by {{agent}} anymore. Runs still pass it; pick another model if they fail.',
    { model, agent: launchPickerAgentLabel(agent) }
  )
}

export default function AgentLaunchPicker({
  value,
  onValueChange,
  agents,
  detectedAgents,
  target: requestedTarget,
  worktreeId,
  defaultAgent,
  onSetDefault,
  onOpenManageAgents,
  allowBlankTerminal = false,
  allowChat = false,
  textTask = false,
  hideMode = false,
  fixedAgent = false,
  embedded = false,
  disabled = false,
  optionsDisabled = false,
  disabledReason,
  triggerClassName,
  triggerIcon,
  portalContainer,
  inheritChatDefaults = false,
  id,
  ariaLabel,
  onTriggerEnter,
  clearSelection
}: AgentLaunchPickerProps): React.JSX.Element | null {
  const [open, setOpen] = useState(embedded)
  const [draft, setDraft] = useState(value)
  const [query, setQuery] = useState('')
  const [more, setMore] = useState(false)
  if (open && disabled && !embedded) {
    setOpen(false)
  }
  const [notice, setNotice] = useState<EffortChangeNotice | null>(null)
  const [savingDefault, setSavingDefault] = useState(false)
  const workspaceTarget = useAgentDetectionTargetForWorktree(worktreeId ?? null)
  const target = requestedTarget === undefined ? workspaceTarget : requestedTarget
  const host = useAgentLaunchPickerHost(target, open, allowChat, agents, detectedAgents)
  const [scope, setScope] = useState(host.scope)
  if (scope !== host.scope) {
    setScope(host.scope)
    setDraft({ agent: value.agent, ...(value.engine ? { engine: value.engine } : {}) })
    setQuery('')
    setNotice(null)
    setMore(false)
  }
  const presetAgent = defaultAgent === undefined ? host.settings?.defaultTuiAgent : defaultAgent
  const entries = [...host.visibleAgents].sort((a, b) => {
    const score = (agent: TuiAgent) =>
      agent === presetAgent ? 2 : host.detected?.has(agent) ? 1 : 0
    return score(b.id) - score(a.id)
  })
  const active = open ? draft : value
  const agent = agentOf(active)
  const chat = active.agent === 'chat'
  const openAccounts = useAppStore((s) => s.openSettingsTarget)
  const openSettingsPage = useAppStore((s) => s.openSettingsPage)
  const usingOldHost = optionsDisabled || host.optionsDisabled || host.needsServerUpdate
  const unavailable = (id: TuiAgent): LaunchPickerUnavailable | undefined => {
    if (!isTuiAgentEnabled(id, host.settings?.disabledTuiAgents)) {
      return 'disabled'
    }
    if (host.detected !== null && !host.detected.has(id)) {
      return 'not-installed'
    }
    return undefined
  }
  const readCatalog =
    open && !usingOldHost && agent !== null && (chat || unavailable(agent) === undefined)
  const catalogs = useLaunchPickerCatalog(
    host.runtimeTarget,
    host.scope,
    host.worktree,
    agent,
    readCatalog
  )
  const catalog = agent ? catalogs.catalogOf(agent) : undefined
  const models = agent ? launchPickerModels(agent, usingOldHost ? undefined : catalog) : []
  const defaults = agent && !fixedAgent ? host.settings?.agentLaunchDefaults?.[agent] : undefined
  const cliArgs = agent
    ? (active.overrides?.agentArgs ??
      resolveTuiAgentLaunchArgs(agent, host.settings?.agentDefaultArgs))
    : ''
  const baseModelState = launchModelState(models, active.overrides, defaults, usingOldHost)
  const shadowed =
    agent && !chat
      ? describeOverriddenOptionIds(agent, {
          model: baseModelState.current?.id,
          agentArgs: cliArgs
        })
      : []
  const modelState = textTask ? { ...baseModelState, fast: null } : baseModelState
  const defaultMode =
    agent &&
    (chat
      ? newChatPermissionModeForSettings(agent, host.localSettings)
      : terminalLaunchPermissionMode(agent, cliArgs))
  const requestedMode = active.overrides?.optionValues?.permissionMode
  const modeChoices = agent
    ? launchPermissionChoices(agent, chat, modelState.current?.supportsAutoMode === true).filter(
        ({ value: choice }) => target?.kind !== 'runtime' || choice !== 'full-access'
      )
    : []
  const mode = typeof requestedMode === 'string' ? requestedMode : defaultMode || undefined
  const permissionRows =
    hideMode || fixedAgent || textTask || usingOldHost
      ? []
      : pickerModeRows(
          [
            launchSelectDescriptor(
              'permissionMode',
              translate('components.chat.composer.modePopover', 'Permission mode'),
              modeChoices.map(({ value, label }) => ({
                value,
                label: launchPermissionLabel(value, label)
              })),
              mode,
              false
            )
          ],
          !chat
        )
  const selectedMode = permissionRows.find((row) => row.checked)?.label
  const current = modelState.model.kind.currentValue
  const queryTooLarge = open && isAgentPickerQueryTooLarge(query)
  const rawSearch = queryTooLarge ? '' : query.trim().toLocaleLowerCase()
  const matchedAgents = rawSearch
    ? new Set(searchAgentPickerEntries(entries, query).map(({ id }) => id))
    : null
  const searchResults =
    !rawSearch || usingOldHost
      ? []
      : entries.flatMap((entry) => {
          const agentMatch = matchedAgents?.has(entry.id) === true
          const matches = launchPickerModels(entry.id, catalogs.catalogOf(entry.id)).filter(
            (model) =>
              agentMatch || `${model.id} ${model.label}`.toLocaleLowerCase().includes(rawSearch)
          )
          return matches.length > 0 || agentMatch ? [{ entry, matches }] : []
        })
  const signInRequired = catalog?.unavailable?.reason === 'notSignedIn'
  const status = agent && !chat && !fixedAgent ? unavailable(agent) : undefined
  const canCommit =
    !disabled &&
    !savingDefault &&
    !status &&
    !(chat && (!draft.engine || !host.engines.includes(draft.engine)))
  const canSaveDefault = Boolean(
    !fixedAgent &&
    !chat &&
    !textTask &&
    agent &&
    active.overrides &&
    (active.overrides.model ||
      active.overrides.optionValues?.effort !== undefined ||
      modelState.fast?.explicit) &&
    !usingOldHost &&
    !status
  )
  const manage = onOpenManageAgents ?? host.managedAgentSettings
  const resetBrowse = () => {
    setQuery('')
    setMore(false)
    setNotice(null)
  }
  const changeOpen = (next: boolean) => {
    if (next) {
      const candidate =
        value.agent === null && !allowBlankTerminal
          ? (entries.find(({ id }) => !unavailable(id))?.id ?? entries[0]?.id)
          : undefined
      setDraft(candidate ? { agent: candidate } : value)
      resetBrowse()
    }
    setOpen(next)
  }
  const select = (next: AgentLaunchPick['agent'], engine?: TuiAgent) => {
    setDraft(
      next === draft.agent && engine === draft.engine
        ? draft
        : { agent: next, ...(engine ? { engine } : {}) }
    )
    resetBrowse()
  }
  const pickModel = (nextAgent: TuiAgent, model: AgentSessionModelOption, preserveChat = false) => {
    const sameAgent = nextAgent === agent
    const next = pickLaunchModel(sameAgent ? draft.overrides : undefined, model)
    setDraft({
      agent: preserveChat ? 'chat' : nextAgent,
      ...(preserveChat ? { engine: nextAgent } : {}),
      overrides: next.overrides
    })
    setQuery('')
    setNotice(next.notice)
    if (!sameAgent) {
      setMore(false)
    }
  }
  const selectOption = (optionId: string, nextValue: SessionOptionValue | undefined) => {
    const base =
      optionId !== 'permissionMode' && !draft.overrides?.model && modelState.current
        ? { ...draft.overrides, model: modelState.current.id }
        : draft.overrides
    setDraft({ ...draft, overrides: setAgentPickerOption(base, optionId, nextValue) })
    if (optionId === 'effort') {
      setNotice(null)
    }
  }
  const finish = () => {
    if (!canCommit) {
      return
    }
    const overrides = normalizeAgentLaunchOverrides(
      chat && inheritChatDefaults && !usingOldHost
        ? inheritAgentLaunchOptions(draft.overrides, defaults)
        : draft.overrides
    )
    changeOpen(false)
    onValueChange({
      agent: draft.agent,
      ...(draft.engine ? { engine: draft.engine } : {}),
      ...(overrides ? { overrides } : {})
    })
  }
  const setDefaultAgent = (next: DefaultAgent) => {
    if (onSetDefault) {
      onSetDefault(next)
    } else {
      void host
        .mutate({ type: 'default', agent: next })
        .catch(() =>
          toast.error(
            translate('agentLaunchPicker.setDefaultFailed', 'Could not set the default agent.')
          )
        )
    }
  }
  const saveDefault = () => {
    if (!agent || savingDefault) {
      return
    }
    const selection = normalizeAgentLaunchDefault({
      ...draft.overrides,
      model: modelState.current?.id ?? draft.overrides?.model
    })
    if (!selection) {
      return
    }
    setSavingDefault(true)
    void host
      .mutate({ type: 'model-default', agent, value: selection })
      .then(() => {
        const kept = normalizeAgentLaunchOverrides({
          agentArgs: draft.overrides?.agentArgs,
          optionValues: { permissionMode: requestedMode }
        })
        setDraft((currentDraft) =>
          currentDraft === draft ? { ...draft, overrides: kept } : currentDraft
        )
        setNotice(null)
      })
      .catch(() =>
        toast.error(
          translate('agentLaunchPicker.saveDefaultFailed', 'Could not save the default model.')
        )
      )
      .finally(() => setSavingDefault(false))
  }
  const resetModel = () => {
    setDraft({
      ...draft,
      overrides: normalizeAgentLaunchOverrides({
        agentArgs: draft.overrides?.agentArgs,
        optionValues: { permissionMode: requestedMode }
      })
    })
    setNotice(null)
  }
  const pane = open ? (
    <AgentLaunchPickerPane
      fixedAgent={fixedAgent}
      allowChat={allowChat}
      allowBlankTerminal={allowBlankTerminal}
      textTask={textTask}
      chat={chat}
      host={host}
      catalogs={catalogs}
      target={target}
      entries={entries}
      draft={draft}
      presetAgent={presetAgent}
      agent={agent}
      unavailable={unavailable}
      rawSearch={rawSearch}
      searchResults={searchResults}
      query={query}
      setQuery={(next) => {
        setQuery(next)
        if (!usingOldHost && !rawSearch && !isAgentPickerQueryTooLarge(next) && next.trim()) {
          catalogs.loadSearch(entries.filter(({ id }) => !unavailable(id)).map(({ id }) => id))
        }
      }}
      status={status}
      disabledReason={disabledReason}
      usingOldHost={usingOldHost}
      changeOpen={changeOpen}
      signInRequired={signInRequired}
      openAccounts={openAccounts}
      openSettingsPage={openSettingsPage}
      modelState={modelState}
      models={models}
      current={current}
      more={more}
      setMore={setMore}
      shadowed={shadowed}
      notice={notice}
      permissionRows={permissionRows}
      canSaveDefault={canSaveDefault}
      savingDefault={savingDefault}
      canCommit={canCommit}
      resetModel={resetModel}
      finish={finish}
      saveDefault={saveDefault}
      manage={manage}
      select={select}
      setDefaultAgent={setDefaultAgent}
      pickModel={pickModel}
      selectOption={selectOption}
    />
  ) : null
  if (embedded) {
    return pane
  }
  const triggerAgent = agentOf(value)
  const triggerModels = triggerAgent
    ? launchPickerModels(triggerAgent, usingOldHost ? undefined : catalogs.catalogOf(triggerAgent))
    : []
  const triggerState = launchModelState(
    triggerModels,
    value.overrides,
    triggerAgent && !fixedAgent ? host.settings?.agentLaunchDefaults?.[triggerAgent] : undefined,
    usingOldHost
  )
  const label = clearSelection?.cleared
    ? translate('agentLaunchPicker.setupOnly', 'Setup only')
    : fixedAgent
      ? triggerState.modelLabel
      : value.agent === null && !allowBlankTerminal
        ? translate('agentLaunchPicker.chooseAgent', 'Choose agent')
        : launchPickerAgentLabel(value.agent)
  const details = clearSelection?.cleared
    ? []
    : [
        !fixedAgent && triggerAgent
          ? value.agent === 'chat'
            ? `${launchPickerAgentLabel(triggerAgent)} · ${triggerState.modelLabel}`
            : triggerState.modelLabel
          : undefined,
        triggerState.effortLabel,
        triggerState.fast?.explicit ? translate('agentLaunchPicker.fast', 'Fast') : undefined
      ]
  const fullLabel = [label, ...details, ...(!open && selectedMode ? [selectedMode] : [])]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1">
        <Popover open={open} onOpenChange={changeOpen}>
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>
                <Button
                  id={id}
                  type="button"
                  variant="outline"
                  size={triggerIcon ? 'icon-xs' : 'sm'}
                  disabled={disabled}
                  aria-label={ariaLabel ?? fullLabel}
                  data-agent-launch-picker-trigger
                  className={cn(
                    !triggerIcon && 'w-full min-w-0 justify-start gap-1.5 text-xs',
                    triggerClassName
                  )}
                  onKeyDown={(event) => {
                    if (
                      !open &&
                      event.key === 'Enter' &&
                      !event.nativeEvent.isComposing &&
                      onTriggerEnter
                    ) {
                      event.preventDefault()
                      event.stopPropagation()
                      onTriggerEnter()
                    }
                  }}
                >
                  {triggerIcon ?? (
                    <LaunchPickerSummary pick={value} label={label} details={details} />
                  )}
                </Button>
              </PopoverTrigger>
            </TooltipTrigger>
            <TooltipContent>
              {disabledReason ?? (triggerIcon ? ariaLabel : fullLabel)}
            </TooltipContent>
          </Tooltip>
          <PopoverContent
            align="start"
            collisionPadding={8}
            wheelScroll
            className="w-[26rem] max-w-[var(--radix-popover-content-available-width)] border-border bg-popover shadow-floating dark:border-border dark:bg-popover dark:shadow-floating"
            portalContainer={portalContainer}
            aria-label={translate('agentLaunchPicker.setup', 'Agent launch setup')}
          >
            {pane}
          </PopoverContent>
        </Popover>
        {clearSelection && !clearSelection.cleared && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={translate('agentLaunchPicker.setupOnly', 'Setup only')}
            onClick={clearSelection.onClear}
          >
            <X />
          </Button>
        )}
      </div>
      {!open && triggerState.stale && triggerAgent && value.overrides?.model && !usingOldHost && (
        <p role="status" className="mt-1 text-xs text-status-warning-foreground">
          {warnStale(value.overrides.model, triggerAgent)}
        </p>
      )}
    </div>
  )
}
