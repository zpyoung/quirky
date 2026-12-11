import type React from 'react'
import { Folder, Server, Terminal } from 'lucide-react'
import type {
  QuirkyUninstallAgentEntry,
  QuirkyUninstallPath,
  QuirkyUninstallPlan,
  QuirkyUninstallSimpleEntry,
  QuirkyUninstallStep
} from '../../../../../shared/uninstall/quirky-uninstall-types'
import { isTuiAgent } from '../../../../../shared/tui-agent-config'
import { AgentIcon, getAgentLabel } from '@/lib/agent-catalog'
import { cn } from '@/lib/utils'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { Button } from '../../ui/button'
import { isQuirkyUninstallProblem } from './quirky-uninstall-plan-state'
import { getQuirkyUninstallSlotKind } from './QuirkyUninstallStatus'
import {
  ExpandableRow,
  isStepBusy,
  PATH_CLASS,
  RowSlot,
  SimpleRow,
  SUB_ROW_CLASS,
  SubRowSlot,
  useAutoExpand,
  type RowsModel
} from './QuirkyUninstallRowLayout'
import { QuirkyUninstallHostSubRows } from './QuirkyUninstallHostRows'
import { quirkyUninstallRetryKey } from './use-quirky-uninstall'

/** "8 agents and 1 SSH host": what the hooks row covers, or null when only scripts are left. */
export function describeQuirkyUninstallHookTargets(plan: QuirkyUninstallPlan): string | null {
  const targets: string[] = []
  if (plan.agents.length > 0) {
    targets.push(
      translate('settings.uninstall.hookTargets.agents', '{{count}} agents', {
        count: plan.agents.length,
        defaultValue_one: '1 agent'
      })
    )
  }
  if (plan.hosts.length > 0) {
    targets.push(
      translate('settings.uninstall.hookTargets.sshHosts', '{{count}} SSH hosts', {
        count: plan.hosts.length,
        defaultValue_one: '1 SSH host'
      })
    )
  }
  return targets.length === 0
    ? null
    : new Intl.ListFormat(getIntlLocale(), { type: 'conjunction' }).format(targets)
}

// the scripts are what the agents' hook entries run, and a host's step only turns its hooks off
const HOOK_STEPS: readonly QuirkyUninstallStep[] = ['agent-hooks', 'hook-scripts', 'ssh-hosts']
const VISIBLE_AGENT_LOGOS = 7

function RetryButton({ onClick }: { onClick: () => void }): React.JSX.Element {
  return (
    <Button variant="outline" size="xs" onClick={onClick}>
      {translate('settings.uninstall.retry', 'Retry')}
    </Button>
  )
}

function HookRows({ model }: { model: RowsModel }): React.JSX.Element | null {
  const agents = model.plan?.agents ?? []
  const scripts = model.plan?.hookScripts ?? null
  const hosts = model.plan?.hosts ?? []
  const [expanded, toggle] = useAutoExpand(
    agents.some((entry) => isQuirkyUninstallProblem(entry.state)) ||
      (scripts !== null && isQuirkyUninstallProblem(scripts.state)) ||
      hosts.some((entry) => isQuirkyUninstallProblem(entry.state))
  )
  if (!model.plan || (agents.length === 0 && !scripts && hosts.length === 0)) {
    return null
  }
  const targets = describeQuirkyUninstallHookTargets(model.plan)
  const hidden = agents.length - VISIBLE_AGENT_LOGOS
  return (
    <>
      <ExpandableRow
        expanded={expanded}
        onToggle={toggle}
        label={
          <>
            <span>
              {targets
                ? translate('settings.uninstall.rows.hooksIn', 'Hooks in {{targets}}', { targets })
                : translate('settings.uninstall.rows.hookScripts', 'Hook scripts')}
            </span>
            <span className="flex items-center gap-1">
              {agents.slice(0, VISIBLE_AGENT_LOGOS).map((entry) => (
                <AgentIcon
                  key={entry.agent}
                  agent={isTuiAgent(entry.agent) ? entry.agent : null}
                  size={14}
                />
              ))}
              {hidden > 0 ? <span className="text-xs text-muted-foreground">+{hidden}</span> : null}
            </span>
          </>
        }
        slot={<RowSlot model={model} step={HOOK_STEPS} meta={null} />}
      />
      {expanded ? (
        <div className="pl-6">
          {agents.map((entry) => (
            <AgentSubRow key={entry.agent} model={model} entry={entry} />
          ))}
          {scripts ? <HookScriptsSubRow model={model} entry={scripts} /> : null}
          <QuirkyUninstallHostSubRows model={model} />
        </div>
      ) : null}
    </>
  )
}

function HookPath({ entry }: { entry: QuirkyUninstallPath }): React.JSX.Element {
  if (!entry.quirkyData) {
    return <span className="block">{entry.path}</span>
  }
  const place =
    entry.quirkyData.kind === 'codex-account'
      ? translate('settings.uninstall.path.codexAccount', 'Quirky-managed Codex account')
      : translate('settings.uninstall.path.appData', 'Quirky app data')
  return (
    <span className="block" title={entry.path}>
      <span className="font-sans">{place}</span> · {entry.quirkyData.relative}
    </span>
  )
}

function AgentSubRow({
  model,
  entry
}: {
  model: RowsModel
  entry: QuirkyUninstallAgentEntry
}): React.JSX.Element {
  const agent = isTuiAgent(entry.agent) ? entry.agent : null
  const running =
    (model.runningStep === 'agent-hooks' && entry.state === 'present') ||
    model.retrying.has(quirkyUninstallRetryKey('agent-hooks', entry.agent))
  const kind = getQuirkyUninstallSlotKind([entry.state], running)
  return (
    <div className={SUB_ROW_CLASS}>
      <AgentIcon agent={agent} size={14} />
      <span className="min-w-0 break-words">{agent ? getAgentLabel(agent) : entry.agent}</span>
      <span className={PATH_CLASS}>
        {entry.paths.map((path) => (
          <HookPath key={path.path} entry={path} />
        ))}
      </span>
      <SubRowSlot
        kind={model.phase === 'idle' ? 'blank' : kind}
        detail={entry.detail}
        action={
          model.phase === 'done' && entry.state === 'error' ? (
            <RetryButton
              onClick={() => model.retry({ step: 'agent-hooks', only: [entry.agent] })}
            />
          ) : null
        }
      />
    </div>
  )
}

function HookScriptsSubRow({
  model,
  entry
}: {
  model: RowsModel
  entry: QuirkyUninstallSimpleEntry
}): React.JSX.Element {
  const kind = getQuirkyUninstallSlotKind([entry.state], isStepBusy(model, 'hook-scripts'))
  return (
    <div className={SUB_ROW_CLASS}>
      <Folder className="size-3.5 text-muted-foreground" />
      <span className="min-w-0 break-words">
        {translate('settings.uninstall.rows.hookScripts', 'Hook scripts')}
      </span>
      <span className={PATH_CLASS}>{entry.location}</span>
      <SubRowSlot
        kind={model.phase === 'idle' ? 'blank' : kind}
        detail={entry.detail}
        action={
          model.phase === 'done' && entry.state === 'error' ? (
            <RetryButton onClick={() => model.retry({ step: 'hook-scripts' })} />
          ) : null
        }
      />
    </div>
  )
}

function SimpleStepRow({
  model,
  step,
  entry,
  icon,
  label,
  mono
}: {
  model: RowsModel
  step: QuirkyUninstallStep
  entry: QuirkyUninstallSimpleEntry | null
  icon: React.ReactNode
  label: React.ReactNode
  mono: boolean
}): React.JSX.Element | null {
  if (!entry) {
    return null
  }
  const retryable =
    entry.state === 'error' || (step === 'terminal-daemon' && entry.state === 'needs-user')
  const showRetry = model.phase === 'done' && retryable && !isStepBusy(model, step)
  return (
    <SimpleRow
      icon={icon}
      label={label}
      slot={
        <span className="flex items-center gap-2 justify-self-end">
          {showRetry ? <RetryButton onClick={() => model.retry({ step })} /> : null}
          <RowSlot
            model={model}
            step={step}
            detail={entry.detail}
            meta={<span className={cn('break-all', mono && 'font-mono')}>{entry.location}</span>}
          />
        </span>
      }
    />
  )
}

/** One row per part of the plan, in run order. */
export function QuirkyUninstallRows({ model }: { model: RowsModel }): React.JSX.Element | null {
  const plan = model.plan
  if (!plan) {
    return null
  }
  return (
    <>
      <HookRows model={model} />
      <SimpleStepRow
        model={model}
        step="cli-command"
        entry={plan.cliCommand}
        icon={<Terminal className="size-3.5" />}
        label={
          plan.cliCommand ? (
            <>
              <code className="font-mono text-xs">{plan.cliCommand.commandName}</code>{' '}
              {translate('settings.uninstall.rows.cliCommandSuffix', 'CLI on your PATH')}
            </>
          ) : null
        }
        mono
      />
      <SimpleStepRow
        model={model}
        step="background-service"
        entry={plan.backgroundService}
        icon={<Server className="size-3.5" />}
        label={
          <>
            <code className="font-mono text-xs">
              {translate(
                'auto.components.settings.uninstall.QuirkyUninstallRows.d2d9bd90ba',
                'quirky serve'
              )}
            </code>{' '}
            {translate('settings.uninstall.rows.serviceSuffix', 'server')}
          </>
        }
        mono={false}
      />
      <SimpleStepRow
        model={model}
        step="terminal-daemon"
        entry={plan.terminalDaemon ?? null}
        icon={<Terminal className="size-3.5" />}
        label={translate('settings.uninstall.rows.terminalDaemon', 'Local terminal daemon')}
        mono={false}
      />
    </>
  )
}
