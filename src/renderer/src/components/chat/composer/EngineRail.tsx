import { useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { AgentIcon } from '@/lib/agent-catalog'
import { AgentLetterIcon } from '@/lib/agent-icon-glyphs'
import { PluginAgentIcon } from '@/lib/plugin-agent-icon'
import { pluginAgentStatusSummary } from '@/lib/plugin-agent-status'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isPluginAgentId } from '../../../../../shared/plugins/plugin-agent-id'
import { isTuiAgent } from '../../../../../shared/tui-agent-config'
import type {
  ComposerEngineChoice,
  ComposerHarnessSwitch,
  ComposerPluginAgent
} from './composer-types'
import { pluginAgentHidesModels, PluginAgentPickerDetails } from './PluginAgentPickerDetails'

const AVAILABLE_ROW_CLASS =
  'relative flex h-11 w-full items-center justify-center rounded-md hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'

const UNAVAILABLE_ROW_CLASS =
  'flex w-full items-center gap-1.5 rounded-md px-1 py-1.5 text-left text-xs opacity-60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'

type EngineRow = {
  agent: string
  label: string
  isCurrent: boolean
  unavailable: boolean
  unavailableReason: string | null
  plugin?: ComposerPluginAgent | undefined
}

/** The engine's own mark where the repo has one (OMP, Claude, a plugin's icon), else its initial. */
function EngineLogo({
  row,
  host,
  size = 22
}: {
  row: EngineRow
  host: string | undefined
  size?: number
}): React.JSX.Element {
  if (row.plugin || isPluginAgentId(row.agent)) {
    return <PluginAgentIcon agent={row.agent} executionHostId={host} size={size} />
  }
  return isTuiAgent(row.agent) || row.agent === 'dsb' ? (
    <AgentIcon agent={row.agent} size={size} />
  ) : (
    <AgentLetterIcon letter={row.label.charAt(0).toUpperCase() || '?'} size={size} />
  )
}

function isSoftPlugin(row: ComposerHarnessSwitch['harnesses'][number]): boolean {
  const { plugin } = row
  return Boolean(
    plugin && !plugin.status && (plugin.models === 'loading' || plugin.models === 'signed-out')
  )
}

function harnessRows(harness: ComposerHarnessSwitch): EngineRow[] {
  return harness.harnesses.map((row) => ({
    agent: row.agent,
    label: row.label,
    isCurrent: row.isCurrent,
    unavailable:
      !isSoftPlugin(row) && (row.unavailableReason !== null || Boolean(row.plugin?.status)),
    unavailableReason: row.unavailableReason,
    plugin: row.plugin
  }))
}

function engineRows(choice: ComposerEngineChoice): EngineRow[] {
  return choice.engines.map((engine) => ({
    agent: String(engine.id),
    label: engine.label,
    isCurrent: engine.id === choice.current,
    unavailable: Boolean(engine.plugin?.status),
    unavailableReason: engine.plugin?.status
      ? pluginAgentStatusSummary(engine.plugin.status, engine.plugin.hostLabel)
      : null,
    plugin: engine.plugin
  }))
}

/**
 * The compact engine rail of the picker: available engines as logos alone in a narrow scrolling
 * column (a horizontal strip when the picker's container is narrow), full names on hover/focus.
 * Unavailable engines stay hidden under one collapsed "Unavailable" section; opening it shows
 * each reason (and plugin setup help) below its name. `selected` is the engine being browsed;
 * the running engine carries only a dot. The caller prepares a picked engine's catalog; this
 * rail reports picks via `onSelect`, including soft plugin agents (loading / signed out).
 */
export function EngineRail({
  harness,
  engineChoice,
  selected,
  onSelect
}: {
  harness?: ComposerHarnessSwitch
  engineChoice?: ComposerEngineChoice
  selected: string | undefined
  onSelect: (agent: string) => void
}): React.JSX.Element | null {
  const host = harness?.hostId ?? engineChoice?.hostId
  const [unavailableOpen, setUnavailableOpen] = useState(false)

  const heading =
    harness?.heading ??
    engineChoice?.heading ??
    translate('components.chat.composer.engine', 'Engine')
  const rows = harness ? harnessRows(harness) : engineChoice ? engineRows(engineChoice) : []
  if (rows.length === 0) {
    return null
  }
  const unavailableLabel = translate('components.chat.composer.enginesUnavailable', 'Unavailable')

  if (engineChoice && !harness && engineChoice.locked) {
    const current = rows.find((row) => row.isCurrent) ?? rows[0]
    return (
      <div
        data-option="harness"
        className="w-[100px] shrink-0 p-1 @max-[420px]:w-full"
        title={translate(
          'components.chat.composer.engineFixed',
          'The engine is set for this chat.'
        )}
      >
        <p className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground">{heading}</p>
        {current ? <p className="px-2 py-1 text-sm">{current.label}</p> : null}
      </div>
    )
  }

  const available = rows.filter((row) => !row.unavailable)
  const unavailable = rows.filter((row) => row.unavailable)
  const tabStop =
    available.find((row) => row.agent === selected)?.agent ??
    available.find((row) => row.isCurrent)?.agent ??
    available[0]?.agent ??
    unavailable[0]?.agent

  const activate = (row: EngineRow): void => {
    if (row.unavailable) {
      return
    }
    onSelect(row.agent)
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    const step =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? -1
          : event.key === 'Home'
            ? -2
            : event.key === 'End'
              ? 2
              : 0
    if (step === 0) {
      return
    }
    const radios = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    )
    const pressed =
      event.target instanceof HTMLElement ? event.target.closest('[role="radio"]') : null
    const at = pressed instanceof HTMLButtonElement ? radios.indexOf(pressed) : -1
    if (at === -1) {
      return
    }
    event.preventDefault()
    const nextIndex =
      step === -2 ? 0 : step === 2 ? radios.length - 1 : (at + step + radios.length) % radios.length
    const target = radios[nextIndex]
    target?.focus()
    const row = rows.find((candidate) => candidate.agent === target?.dataset.agent)
    if (row) {
      activate(row)
    }
  }

  const logoButton = (row: EngineRow, checked: boolean): React.JSX.Element => (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-label={row.label}
      data-agent={row.agent}
      data-current={row.isCurrent ? 'true' : undefined}
      data-selected={checked ? 'true' : undefined}
      tabIndex={row.agent === tabStop ? 0 : -1}
      className={cn(AVAILABLE_ROW_CLASS, checked && 'bg-accent text-accent-foreground')}
      onClick={() => activate(row)}
    >
      <EngineLogo row={row} host={host} />
      {row.isCurrent ? (
        <span
          className="absolute bottom-1 left-1/2 size-1.5 -translate-x-1/2 rounded-full bg-primary"
          aria-hidden
        />
      ) : null}
      {checked ? <Check className="absolute top-1 right-1 size-3.5" aria-hidden /> : null}
    </button>
  )

  return (
    <div
      data-option="harness"
      className={cn(
        'flex max-h-80 min-h-0 w-28 shrink-0 flex-col border-r border-border @max-[420px]:w-full @max-[420px]:border-r-0 @max-[420px]:border-b',
        unavailableOpen && 'w-60'
      )}
    >
      <p className="shrink-0 px-2 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground">
        {heading}
      </p>
      <div
        onKeyDown={onKeyDown}
        className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-1 overflow-x-hidden overflow-y-auto p-1 @max-[420px]:flex-row @max-[420px]:overflow-x-auto @max-[420px]:overflow-y-hidden"
      >
        {available.length > 0 ? (
          <div
            role="radiogroup"
            aria-label={heading}
            className="flex flex-col gap-1 @max-[420px]:flex-row"
          >
            {available.map((row) => {
              const checked = row.agent === selected
              const showDetails = Boolean(
                row.plugin && pluginAgentHidesModels(row.plugin) && checked
              )
              return (
                <div key={row.agent} className="shrink-0 @max-[420px]:w-[100px]">
                  <Tooltip>
                    <TooltipTrigger asChild>{logoButton(row, checked)}</TooltipTrigger>
                    <TooltipContent side="right" sideOffset={4}>
                      {row.label}
                    </TooltipContent>
                  </Tooltip>
                  {showDetails && row.plugin ? (
                    <PluginAgentPickerDetails agentName={row.label} plugin={row.plugin} />
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : null}
        {unavailable.length > 0 ? (
          <>
            <button
              type="button"
              aria-expanded={unavailableOpen}
              className="flex shrink-0 items-center justify-center gap-1 rounded-md px-1 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none @max-[420px]:w-[100px]"
              onClick={() => setUnavailableOpen((open) => !open)}
            >
              {unavailableLabel}
              <ChevronDown
                className={cn(
                  'size-3.5 shrink-0 transition-transform',
                  !unavailableOpen && '-rotate-90'
                )}
                aria-hidden
              />
            </button>
            {unavailableOpen ? (
              <div
                role="radiogroup"
                aria-label={unavailableLabel}
                className="flex flex-col gap-1 @max-[420px]:flex-row"
              >
                {unavailable.map((row) => (
                  <div key={row.agent} className="shrink-0 @max-[420px]:w-[100px]">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={row.agent === selected}
                      aria-label={row.label}
                      aria-disabled
                      data-agent={row.agent}
                      data-current={row.isCurrent ? 'true' : undefined}
                      tabIndex={row.agent === tabStop ? 0 : -1}
                      className={UNAVAILABLE_ROW_CLASS}
                      onClick={() => activate(row)}
                    >
                      <EngineLogo row={row} host={host} size={16} />
                      <span className="min-w-0 flex-1 truncate">{row.label}</span>
                    </button>
                    {row.plugin ? (
                      <PluginAgentPickerDetails agentName={row.label} plugin={row.plugin} />
                    ) : row.unavailableReason ? (
                      <p className="px-2 py-1 text-xs text-muted-foreground">
                        {row.unavailableReason}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  )
}
