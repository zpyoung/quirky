import { useId, type Dispatch, type SetStateAction } from 'react'
import AgentLaunchPicker from '@/components/agent/AgentLaunchPicker'
import { useAppStore } from '@/store'
import { terminalQuickCommandHostSupportsLaunchOptions } from '@/lib/terminal-quick-command-host-prompt-limit'
import { parseExecutionHostId, type ExecutionHostId } from '../../../../shared/execution-host'
import type { TerminalQuickCommand } from '../../../../shared/terminal-quick-command-types'
import type { TuiAgent } from '../../../../shared/tui-agent'
import {
  isTerminalAgentQuickCommand,
  supportsTerminalAgentQuickCommand
} from '../../../../shared/terminal-quick-commands'
import {
  formatKilobytes,
  type TerminalQuickCommandBodySize
} from '../../../../shared/terminal-quick-command-prompt-limit'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { getTerminalQuickCommandAgentOptions } from './terminal-quick-command-agent-options'
import { TerminalQuickCommandAppendEnterSwitch } from './TerminalQuickCommandAppendEnterSwitch'

const eligibleAgentsCache = new Map<
  'agents',
  ReturnType<typeof getTerminalQuickCommandAgentOptions>
>()

function getEligibleAgents(): ReturnType<typeof getTerminalQuickCommandAgentOptions> {
  let agents = eligibleAgentsCache.get('agents')
  if (!agents) {
    agents = getTerminalQuickCommandAgentOptions().filter((entry) =>
      supportsTerminalAgentQuickCommand(entry.id)
    )
    eligibleAgentsCache.set('agents', agents)
  }
  return agents
}
// Why: long pastes are the common way to hit the cap, so the count appears before Save disables.
const BODY_LENGTH_COUNTER_THRESHOLD = 0.8

type TerminalQuickCommandContentSectionProps = {
  disabled: boolean
  draft: TerminalQuickCommand
  isAgentAction: boolean
  selectedAgent: TuiAgent
  bodySize: TerminalQuickCommandBodySize
  hostId: ExecutionHostId
  worktreeId?: string
  setDraft: Dispatch<SetStateAction<TerminalQuickCommand>>
  toggleAppendEnter: () => void
}

function getBodyLengthLabel(bodySize: TerminalQuickCommandBodySize): string {
  if (bodySize.unit === 'bytes') {
    return translate(
      'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.size_count',
      '{{value0}} / {{value1}}',
      { value0: formatKilobytes(bodySize.used), value1: formatKilobytes(bodySize.max) }
    )
  }
  return translate(
    'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.length_count',
    '{{value0}} / {{value1}} characters',
    { value0: bodySize.used.toLocaleString(), value1: bodySize.max.toLocaleString() }
  )
}

function getBodyRefusalLabel(belowCurrentPromptCap: boolean): string {
  return belowCurrentPromptCap
    ? translate(
        'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.prompt_over_host_limit',
        'Too long for this host. Update Quirky on the host to save longer prompts.'
      )
    : translate(
        'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.length_over_limit',
        'Too long to save.'
      )
}

export function TerminalQuickCommandContentSection({
  disabled,
  draft,
  isAgentAction,
  selectedAgent,
  bodySize,
  hostId,
  worktreeId,
  setDraft,
  toggleAppendEnter
}: TerminalQuickCommandContentSectionProps): React.JSX.Element {
  const supportsLaunchOptions = useAppStore((state) =>
    terminalQuickCommandHostSupportsLaunchOptions(state, hostId)
  )
  const disabledAgents = useAppStore((state) => state.settings?.disabledTuiAgents)
  const host = parseExecutionHostId(hostId)
  const hostLabel = useAppStore((state) =>
    host?.kind === 'runtime'
      ? state.runtimeEnvironments?.find((entry) => entry.id === host.environmentId)?.name
      : undefined
  )
  const target =
    host?.kind === 'runtime'
      ? { kind: 'runtime' as const, environmentId: host.environmentId, worktreeId }
      : host?.kind === 'ssh'
        ? { kind: 'ssh' as const, connectionId: host.targetId }
        : { kind: 'local' as const, worktreeId }
  const agentFieldId = useId()
  const bodyTooLong = bodySize.used > bodySize.max
  const showBodyLength = bodySize.used >= bodySize.max * BODY_LENGTH_COUNTER_THRESHOLD
  const lengthId = useId()
  const refusalId = useId()
  const describedBy =
    [showBodyLength ? lengthId : null, bodyTooLong ? refusalId : null].filter(Boolean).join(' ') ||
    undefined
  const commandText = isTerminalAgentQuickCommand(draft) ? draft.prompt : draft.command
  // Why: the frame header is a plain span, so the textarea carries the accessible name itself.
  const commandFieldLabel = isAgentAction
    ? translate(
        'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.dc921c17ee',
        'Prompt'
      )
    : translate(
        'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.command_label',
        'Command'
      )

  return (
    <div className="space-y-3">
      {/* Why: action changes add/remove agent-only fields; animating rows here
          keeps the fixed dialog from snapping between content heights. */}
      <div
        className={cn(
          'grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out',
          isAgentAction ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
        )}
        aria-hidden={!isAgentAction}
      >
        <div className="min-h-0">
          <div
            className={cn(
              'space-y-2 px-1 pt-1 pb-1 transition-[opacity,transform] duration-150 ease-out',
              isAgentAction
                ? 'translate-y-0 opacity-100 delay-200'
                : '-translate-y-1 opacity-0 delay-0'
            )}
          >
            <Label htmlFor={agentFieldId}>
              {translate(
                'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.0adba8fa0c',
                'Agent'
              )}
            </Label>
            <AgentLaunchPicker
              id={agentFieldId}
              agents={
                disabledAgents?.length
                  ? getEligibleAgents().filter(
                      (entry) => !disabledAgents.includes(entry.id) || entry.id === selectedAgent
                    )
                  : getEligibleAgents()
              }
              target={target}
              value={{
                agent: selectedAgent,
                overrides: isTerminalAgentQuickCommand(draft) ? draft.launchOverrides : undefined
              }}
              onValueChange={({ agent, overrides }) => {
                if (supportsTerminalAgentQuickCommand(agent)) {
                  setDraft((current) =>
                    isTerminalAgentQuickCommand(current)
                      ? {
                          ...current,
                          agent,
                          launchOverrides: supportsLaunchOptions
                            ? overrides
                            : current.agent === agent
                              ? current.launchOverrides
                              : undefined
                        }
                      : current
                  )
                }
              }}
              optionsDisabled={!supportsLaunchOptions}
              disabledReason={
                !supportsLaunchOptions
                  ? translate(
                      'components.terminalQuickCommands.launchOptionsHostUpdate',
                      'Update Quirky on {{host}} to pick models and effort here.',
                      {
                        host:
                          hostLabel ??
                          translate('components.terminalQuickCommands.thisHost', 'this host')
                      }
                    )
                  : undefined
              }
              disabled={disabled || !isAgentAction}
              triggerClassName="h-9 w-full min-w-0"
            />
          </div>
        </div>
      </div>

      {/* Why: the textarea drops its own ring, so the frame carries the focus state. */}
      <div
        className={cn(
          'overflow-hidden rounded-md border border-border bg-[var(--editor-surface)] transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50',
          bodyTooLong &&
            'border-destructive ring-destructive/20 focus-within:border-destructive focus-within:ring-destructive/20 dark:ring-destructive/40 dark:focus-within:ring-destructive/40'
        )}
      >
        <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/70 px-3 py-2">
          <span className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
            {commandFieldLabel}
          </span>
          {isAgentAction ? (
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {translate(
                'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.agent_toolbar_hint',
                'Supports /goal, skills, paths'
              )}
            </span>
          ) : null}
        </div>

        <textarea
          value={commandText}
          aria-label={commandFieldLabel}
          aria-invalid={bodyTooLong || undefined}
          aria-describedby={describedBy}
          onChange={(event) => {
            const text = event.target.value
            setDraft((current) =>
              isTerminalAgentQuickCommand(current)
                ? { ...current, prompt: text }
                : { ...current, command: text }
            )
          }}
          placeholder={
            isAgentAction
              ? translate(
                  'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.577a342c7d',
                  'Ask the agent to investigate this workspace'
                )
              : translate(
                  'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.79af0c0841',
                  'npm run dev'
                )
          }
          spellCheck={isAgentAction}
          rows={14}
          className={cn(
            'min-h-[21rem] w-full resize-y border-0 bg-transparent px-3.5 py-3 text-sm outline-none focus-visible:ring-0',
            !isAgentAction && 'font-mono text-[13px]'
          )}
        />

        <div className="flex items-center justify-between gap-3 border-t border-border bg-muted/50 px-3 py-2">
          {!isTerminalAgentQuickCommand(draft) ? (
            <TerminalQuickCommandAppendEnterSwitch
              appendEnter={draft.appendEnter}
              onToggle={toggleAppendEnter}
              compact
            />
          ) : (
            <span className="text-[11px] text-muted-foreground">
              {translate(
                'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.agent_footer_hint',
                'Multi-line prompts are fine — keep them focused.'
              )}
            </span>
          )}
          {showBodyLength ? (
            <span className="flex shrink-0 items-center gap-2 text-[11px]">
              {/* Why static text in the alert: a live count would re-announce on every keystroke. */}
              {bodyTooLong ? (
                <span id={refusalId} role="alert" className="text-destructive">
                  {getBodyRefusalLabel(bodySize.olderHostCap)}
                </span>
              ) : null}
              <span
                id={lengthId}
                className={cn(
                  'tabular-nums',
                  bodyTooLong ? 'text-destructive' : 'text-muted-foreground'
                )}
              >
                {getBodyLengthLabel(bodySize)}
              </span>
            </span>
          ) : (
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {translate(
                'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.resize_hint',
                'Drag corner to resize'
              )}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
