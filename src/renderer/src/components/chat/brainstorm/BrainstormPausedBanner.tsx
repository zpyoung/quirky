import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { chatProviderAgents, useHostStructuredAgentsVersion } from '@/lib/chat-provider-agents'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import type { AgentJournalBrainstormStateItem } from '../../../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import { useRequiredBrainstormEnv } from './brainstorm-env'
import { brainstormStageLabel } from './brainstorm-stage-labels'
import { useChatAppearanceScopeProps } from '../chat-appearance-style'

function pausedReason(
  paused: NonNullable<AgentJournalBrainstormStateItem['paused']>,
  agentLabel: string
): string {
  if (paused.reason === 'usage-limit') {
    const resets = paused.resetsAt ? new Date(paused.resetsAt) : null
    return resets && !Number.isNaN(resets.getTime())
      ? translate(
          'components.chat.brainstorm.pausedUsageLimitResets',
          'Paused: {{agent}} hit its usage limit (resets {{time}}).',
          {
            agent: agentLabel,
            time: resets.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
          }
        )
      : translate(
          'components.chat.brainstorm.pausedUsageLimit',
          'Paused: {{agent}} hit its usage limit.',
          { agent: agentLabel }
        )
  }
  return paused.reason === 'exited'
    ? translate('components.chat.brainstorm.pausedExited', 'Paused: {{agent}} stopped.', {
        agent: agentLabel
      })
    : translate(
        'components.chat.brainstorm.pausedStartFailed',
        'Paused: {{agent}} did not start.',
        {
          agent: agentLabel
        }
      )
}

/** The brainstorm stopped because its agent did; the record is kept, and resuming picks up at the open step. */
export function BrainstormPausedBanner({
  paused
}: {
  paused: NonNullable<AgentJournalBrainstormStateItem['paused']>
}): React.JSX.Element {
  const { actions, agent, agentLabel, state, target } = useRequiredBrainstormEnv()
  const [busy, setBusy] = useState(false)
  const scope = useChatAppearanceScopeProps()
  useHostStructuredAgentsVersion()
  const statuses = useAppStore((store) => store.runtimeStatusByEnvironmentId)
  const others = chatProviderAgents(executionHostIdForStructuredTarget(target), statuses).filter(
    (each) => each !== agent
  )
  const resume = (to?: string): void => {
    setBusy(true)
    void actions.resume(to).finally(() => setBusy(false))
  }
  return (
    <div
      role="alert"
      data-brainstorm-paused=""
      className="flex flex-col gap-2 rounded-lg border border-status-warning-border bg-status-warning-background px-3 py-2.5 text-status-warning-foreground"
    >
      <p className="text-sm font-semibold">{pausedReason(paused, agentLabel)}</p>
      {state ? (
        <p className="text-xs">
          {translate(
            'components.chat.brainstorm.pausedSaved',
            'Your {{decisions}} decisions, {{threads}} threads and any half-written answer are saved.',
            { decisions: state.decisions.length, threads: state.threads.length }
          )}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" disabled={busy} onClick={() => resume()}>
          {translate('components.chat.brainstorm.resume', 'Resume')}
        </Button>
        {others.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="outline" disabled={busy}>
                {translate('components.chat.brainstorm.resumeOther', 'Resume with another agent')}
                <ChevronDown aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" {...scope}>
              {others.map((each) => (
                <DropdownMenuItem key={each} onSelect={() => resume(each)}>
                  <span className="flex flex-col">
                    <span>
                      {getAgentCatalog().find((entry) => entry.id === each)?.label ?? each}
                    </span>
                    {state ? (
                      <span className="text-xs text-muted-foreground">
                        {translate(
                          'components.chat.brainstorm.resumeFromStage',
                          'Picks up from the {{stage}} step',
                          { stage: brainstormStageLabel(state.stage).toLowerCase() }
                        )}
                      </span>
                    ) : null}
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </div>
  )
}
