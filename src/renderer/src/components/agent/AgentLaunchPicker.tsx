import { useEffect, useState, type ReactNode } from 'react'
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
import { isPluginAgentId } from '../../../../shared/plugins/plugin-agent-id'
import { PI_BOLT_AGENT_ID, piBoltIsDefault } from '../../../../shared/plugins/pi-bolt-agent-id'
import { isTuiAgentEnabled } from '../../../../shared/tui-agent-selection'
import type { AgentSessionModelOption } from '../../../../shared/agent-session-wire'
import type { SessionOptionValue } from '../../../../shared/native-chat-session-options'
import type { TuiAgent } from '../../../../shared/tui-agent'
import type { StructuredAgentId } from '../../../../shared/agent-session-provider-handle'
import {
  launchModelState,
  launchPickerModels,
  launchSelectDescriptor,
  pickLaunchModel,
  searchLaunchModels
} from './agent-launch-picker-models'
import {
  LaunchPickerSummary,
  launchPickerAgentLabel,
  launchPickerEngineLabel
} from './AgentLaunchPickerParts'
import { useAgentLaunchPickerHost, useLaunchPickerCatalog } from './use-agent-launch-picker-host'
import { AgentLaunchPickerPane } from './AgentLaunchPickerPane'
import { isAgentPickerQueryTooLarge } from '@/lib/agent-picker-search'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { translate } from '@/i18n/i18n'

export type AgentLaunchPick = {
  agent: TuiAgent | null | 'chat' | 'custom'
  engine?: StructuredAgentId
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
  /** Also offer Pi-Bolt when this surface accepts named agents but not the generic Chat picker. */
  allowPiBolt?: boolean
  /** For a caller that stores a built-in agent id: plugin agents are not offered as engines. */
  builtInEnginesOnly?: boolean
  textTask?: boolean
  hideMode?: boolean
  /** For a caller that can't store the speed. */
  hideFast?: boolean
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

function agentOf(pick: AgentLaunchPick): StructuredAgentId | null {
  return pick.agent === 'chat' ? (pick.engine ?? null) : isTuiAgent(pick.agent) ? pick.agent : null
}

function warnStale(model: string, agentName: string): string {
  return `${model} isn’t listed by ${agentName} anymore. Runs still pass it; pick another model if they fail.`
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
  allowPiBolt = false,
  builtInEnginesOnly = false,
  textTask = false,
  hideMode = false,
  hideFast = false,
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
  const host = useAgentLaunchPickerHost(
    target,
    open,
    allowChat,
    agents,
    detectedAgents,
    builtInEnginesOnly,
    allowPiBolt
  )
  const [scope, setScope] = useState(host.scope)
  if (scope !== host.scope) {
    setScope(host.scope)
    setDraft({ agent: value.agent, ...(value.engine ? { engine: value.engine } : {}) })
    setQuery('')
    setNotice(null)
    setMore(false)
  }
  const piBoltDefault =
    host.engines.includes(PI_BOLT_AGENT_ID) && piBoltIsDefault(host.localSettings)
  const presetAgent = piBoltDefault
    ? null
    : defaultAgent === undefined
      ? host.settings?.defaultTuiAgent
      : defaultAgent
  const entries = [...host.visibleAgents].sort((a, b) => {
    const score = (agent: TuiAgent) =>
      agent === presetAgent ? 2 : host.detected?.has(agent) ? 1 : 0
    return score(b.id) - score(a.id)
  })
  const active = open ? draft : value
  const agent = agentOf(active)
  const tuiAgent = isTuiAgent(agent) ? agent : null
  const chat = active.agent === 'chat'
  const executionHostId = executionHostIdForStructuredTarget(host.runtimeTarget)
  const openAccounts = useAppStore((s) => s.openSettingsTarget)
  const openSettingsPage = useAppStore((s) => s.openSettingsPage)
  const usingOldHost = optionsDisabled || host.optionsDisabled || host.needsServerUpdate
  const unavailable = (id: TuiAgent): string | undefined => {
    if (!isTuiAgentEnabled(id, host.settings?.disabledTuiAgents)) {
      return 'Disabled'
    }
    if (host.detected !== null && !host.detected.has(id)) {
      return 'Not installed'
    }
    return undefined
  }
  const readCatalog =
    open &&
    !usingOldHost &&
    agent !== null &&
    (chat || (tuiAgent !== null && unavailable(tuiAgent) === undefined))
  const catalogs = useLaunchPickerCatalog(
    host.runtimeTarget,
    host.scope,
    host.worktree,
    agent,
    readCatalog
  )
  const catalog = agent ? catalogs.catalogOf(agent) : undefined
  const models = agent ? launchPickerModels(agent, usingOldHost ? undefined : catalog) : []
  const namedAgent = agent === PI_BOLT_AGENT_ID ? agent : tuiAgent
  const defaults =
    namedAgent && !fixedAgent ? host.settings?.agentLaunchDefaults?.[namedAgent] : undefined
  const cliArgs = tuiAgent
    ? (active.overrides?.agentArgs ??
      resolveTuiAgentLaunchArgs(tuiAgent, host.settings?.agentDefaultArgs))
    : ''
  const baseModelState = launchModelState(models, active.overrides, defaults, usingOldHost)
  const shadowed =
    tuiAgent && !chat
      ? describeOverriddenOptionIds(tuiAgent, {
          model: baseModelState.current?.id,
          agentArgs: cliArgs
        })
      : []
  const modelState = textTask || hideFast ? { ...baseModelState, fast: null } : baseModelState
  const defaultMode = chat
    ? agent && newChatPermissionModeForSettings(agent, host.localSettings, executionHostId)
    : tuiAgent && terminalLaunchPermissionMode(tuiAgent, cliArgs)
  const requestedMode = active.overrides?.optionValues?.permissionMode
  const modeChoices = agent
    ? launchPermissionChoices(
        agent,
        chat,
        modelState.current?.supportsAutoMode === true,
        executionHostId
      ).filter(({ value: choice }) => target?.kind !== 'runtime' || choice !== 'full-access')
    : []
  const mode = typeof requestedMode === 'string' ? requestedMode : defaultMode || undefined
  const permissionRows =
    hideMode || fixedAgent || textTask || usingOldHost
      ? []
      : pickerModeRows(
          [launchSelectDescriptor('permissionMode', 'Permission mode', modeChoices, mode, false)],
          !chat
        )
  const selectedModeRow = permissionRows.find((row) => row.checked)
  const selectedMode = selectedModeRow?.label
  const current = modelState.model.kind.currentValue
  const queryTooLarge = open && isAgentPickerQueryTooLarge(query)
  const rawSearch = queryTooLarge ? '' : query.trim().toLocaleLowerCase()
  const searching = open && !usingOldHost && rawSearch !== ''
  const pluginEngines = searching ? host.engines.filter(isPluginAgentId) : []
  const searchResults = searching
    ? searchLaunchModels(rawSearch, entries, pluginEngines, executionHostId, catalogs.catalogOf)
    : []
  // runs on every render because an agent can be listed while the query stays the same
  useEffect(() => {
    if (searching) {
      catalogs.loadSearch([
        ...entries.filter(({ id }) => !unavailable(id)).map(({ id }) => id),
        ...pluginEngines
      ])
    }
  })
  const signInRequired = catalog?.unavailable?.reason === 'notSignedIn'
  const status = tuiAgent && !chat && !fixedAgent ? unavailable(tuiAgent) : undefined
  const canCommit =
    !disabled &&
    !savingDefault &&
    !status &&
    !(chat && (!draft.engine || !host.engines.includes(draft.engine)))
  const canSaveDefault = Boolean(
    !fixedAgent &&
    (!chat || agent === PI_BOLT_AGENT_ID) &&
    !textTask &&
    namedAgent &&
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
      if (value.agent === null && !allowBlankTerminal) {
        const candidate = entries.find(({ id }) => !unavailable(id))?.id
        setDraft(
          piBoltDefault || (!candidate && host.engines.includes(PI_BOLT_AGENT_ID))
            ? { agent: 'chat', engine: PI_BOLT_AGENT_ID }
            : { agent: candidate ?? entries[0]?.id ?? null }
        )
      } else {
        setDraft(value)
      }
      resetBrowse()
    }
    setOpen(next)
  }
  const select = (next: AgentLaunchPick['agent'], engine?: StructuredAgentId) => {
    setDraft(
      next === draft.agent && engine === draft.engine
        ? draft
        : { agent: next, ...(engine ? { engine } : {}) }
    )
    resetBrowse()
  }
  const pickModel = (
    nextAgent: StructuredAgentId,
    model: AgentSessionModelOption,
    preserveChat = false
  ) => {
    const picked: AgentLaunchPick | null = preserveChat
      ? { agent: 'chat', engine: nextAgent }
      : isTuiAgent(nextAgent)
        ? { agent: nextAgent }
        : null
    if (!picked) {
      return
    }
    const sameAgent = nextAgent === agent
    const next = pickLaunchModel(sameAgent ? draft.overrides : undefined, model)
    setDraft({ ...picked, overrides: next.overrides })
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
      chat && (inheritChatDefaults || allowPiBolt) && !usingOldHost && !fixedAgent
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
            translate(
              'auto.components.agent.AgentLaunchPicker.dbc302fb02',
              'Could not set the default agent.'
            )
          )
        )
    }
  }
  const saveDefault = () => {
    if (!namedAgent || savingDefault) {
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
      .mutate({ type: 'model-default', agent: namedAgent, value: selection })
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
          translate(
            'auto.components.agent.AgentLaunchPicker.ca6c2acddb',
            'Could not save the default model.'
          )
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
      piBoltDefault={piBoltDefault}
      agent={agent}
      executionHostId={executionHostId}
      unavailable={unavailable}
      rawSearch={rawSearch}
      searchResults={searchResults}
      query={query}
      setQuery={setQuery}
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
    (isTuiAgent(triggerAgent) || triggerAgent === PI_BOLT_AGENT_ID) && !fixedAgent
      ? host.settings?.agentLaunchDefaults?.[triggerAgent]
      : undefined,
    usingOldHost
  )
  const label = clearSelection?.cleared
    ? 'Setup only'
    : fixedAgent
      ? triggerState.modelLabel
      : value.agent === null && !allowBlankTerminal
        ? 'Choose agent'
        : triggerAgent === PI_BOLT_AGENT_ID
          ? launchPickerEngineLabel(triggerAgent, executionHostId)
          : launchPickerAgentLabel(value.agent)
  const details = clearSelection?.cleared
    ? []
    : [
        !fixedAgent && triggerAgent
          ? value.agent === 'chat' && triggerAgent !== PI_BOLT_AGENT_ID
            ? `${launchPickerEngineLabel(triggerAgent, executionHostId)} · ${triggerState.modelLabel}`
            : triggerState.modelLabel
          : undefined,
        triggerState.effortLabel,
        triggerState.fast?.explicit ? 'Fast' : undefined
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
                    <LaunchPickerSummary
                      pick={value}
                      label={label}
                      details={details}
                      mode={
                        !open && selectedModeRow
                          ? { label: selectedModeRow.label, warning: selectedModeRow.warning }
                          : undefined
                      }
                      executionHostId={executionHostId}
                    />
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
            aria-label={translate(
              'auto.components.agent.AgentLaunchPicker.1a54135cdb',
              'Agent launch setup'
            )}
          >
            {pane}
          </PopoverContent>
        </Popover>
        {clearSelection && !clearSelection.cleared && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={translate(
              'auto.components.agent.AgentLaunchPicker.2b6b86c673',
              'Setup only'
            )}
            onClick={clearSelection.onClear}
          >
            <X />
          </Button>
        )}
      </div>
      {!open && triggerState.stale && triggerAgent && value.overrides?.model && !usingOldHost && (
        <p role="status" className="mt-1 text-xs text-status-warning-foreground">
          {warnStale(value.overrides.model, launchPickerEngineLabel(triggerAgent, executionHostId))}
        </p>
      )}
    </div>
  )
}
