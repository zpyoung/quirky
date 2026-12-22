import { useState } from 'react'
import { Check, ChevronRight } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import type { ComposerHarnessRow, ComposerHarnessSwitch } from './composer-types'
import { harnessRowSummary } from './harness-row-summary'
import {
  pluginAgentHidesModels,
  PluginAgentPickerDetails,
  PluginAgentTag
} from './PluginAgentPickerDetails'

const ROW_CLASS =
  'flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-transparent'

function HarnessRowButton({
  row,
  looking,
  onLook
}: {
  row: ComposerHarnessRow
  looking: boolean
  onLook: () => void
}): React.JSX.Element {
  const unavailable = row.unavailableReason !== null
  const summary = harnessRowSummary(row)
  const button = (
    <button
      type="button"
      role="radio"
      aria-checked={row.isCurrent}
      aria-disabled={unavailable}
      data-looking={looking ? 'true' : undefined}
      className={cn(ROW_CLASS, looking && !row.isCurrent && 'bg-accent text-accent-foreground')}
      onClick={() => {
        // A plugin agent that can't run is still looked at, to say what to do about it.
        if ((!unavailable || row.plugin) && !row.isCurrent) {
          onLook()
        }
      }}
    >
      <span className="shrink-0">{row.label}</span>
      {row.plugin ? <PluginAgentTag /> : null}
      {summary ? (
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{summary}</span>
      ) : (
        <span className="flex-1" />
      )}
      {row.isCurrent ? <Check className="size-3.5 shrink-0" aria-hidden /> : null}
      {!row.isCurrent && !unavailable ? (
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      ) : null}
    </button>
  )
  if (!unavailable) {
    return button
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {row.unavailableReason}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * The harness half of the settings chip: the harnesses the host can run with the current one
 * checked, and, for the one being looked at, the models a switch to it can start on. Picking a
 * model switches the chat; nothing here changes the current harness's own options.
 */
export function HarnessSection({
  harness,
  onSwitched
}: {
  harness: ComposerHarnessSwitch
  onSwitched: () => void
}): React.JSX.Element {
  const [lookingAt, setLookingAt] = useState<string | null>(null)
  const row = harness.harnesses.find(
    (candidate) => candidate.agent === lookingAt && !candidate.isCurrent
  )
  const hidesModels = row?.plugin ? pluginAgentHidesModels(row.plugin) : false
  const choices = row && !hidesModels ? harness.choicesFor(row.agent) : null
  return (
    <div data-option="harness">
      <p className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground">
        {harness.heading}
      </p>
      <div role="radiogroup" aria-label={harness.heading}>
        {harness.harnesses.map((candidate) => (
          <HarnessRowButton
            key={candidate.agent}
            row={candidate}
            looking={candidate.agent === row?.agent}
            onLook={() => {
              harness.prepare(candidate.agent)
              setLookingAt(candidate.agent)
            }}
          />
        ))}
      </div>
      {row?.plugin ? <PluginAgentPickerDetails agentName={row.label} plugin={row.plugin} /> : null}
      {row && choices ? (
        <div role="group" aria-label={harnessModelsLabel(row.label)} className="mt-1">
          <p className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground">
            {harnessModelsLabel(row.label)}
          </p>
          {choices.state === 'loading' ? (
            <p role="status" className="px-2 py-1 text-xs text-muted-foreground">
              {translate('components.chat.composer.harnessModelsLoading', 'Loading models…')}
            </p>
          ) : (
            choices.choices.map((choice, index) => (
              <div key={choice.id} className="flex items-center gap-1">
                <button
                  type="button"
                  aria-current={index === 0 ? 'true' : undefined}
                  className={ROW_CLASS}
                  onClick={() => {
                    harness.switchTo(row.agent, choice.options)
                    onSwitched()
                  }}
                >
                  <span className="min-w-0 flex-1 truncate">{choice.label}</span>
                  {choice.lastUsed ? (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {translate(
                        'components.chat.composer.harnessLastUsedHere',
                        'last used in this chat'
                      )}
                    </span>
                  ) : null}
                  {index === 0 ? <Check className="size-3.5 shrink-0" aria-hidden /> : null}
                </button>
                {harness.pickForMessage ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      harness.pickForMessage?.(row.agent, choice.options)
                      onSwitched()
                    }}
                  >
                    {translate('components.chat.composer.harnessForMessage', 'For next message')}
                  </Button>
                ) : null}
              </div>
            ))
          )}
        </div>
      ) : null}
      {row && row.unavailableReason === null ? (
        <p className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
          {harness.footerFor(row.agent)}
        </p>
      ) : null}
      <div role="separator" className="my-1 h-px bg-border" />
    </div>
  )
}

function harnessModelsLabel(label: string): string {
  return translate('components.chat.composer.harnessModels', '{{agent}} models', {
    agent: label
  })
}
