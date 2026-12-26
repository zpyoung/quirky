import { translate } from '@/i18n/i18n'
import { formatAgentTypeLabel } from '@/lib/agent-status'
import type { LoopNestedReport } from '../../../../shared/fork-loops/loop-budget-report'

/** Such as "Pipeline stage, Claude". */
export function nestedAgentText({ agent, startedAs }: LoopNestedReport['agents'][string]): string {
  const name = formatAgentTypeLabel(agent)
  switch (startedAs) {
    case 'pipeline-stage':
      return translate('fork.loops.adaptive.budget.nested.stage', 'Pipeline stage, {{agent}}', {
        agent: name
      })
    case 'chat':
      return translate('fork.loops.adaptive.budget.nested.chat', '{{agent}} chat', { agent: name })
    case 'terminal':
      return translate('fork.loops.adaptive.budget.nested.terminal', '{{agent}} in a terminal', {
        agent: name
      })
    default:
      // only a newer host has it
      return name
  }
}

/** What the allowance counts. A host that says nothing about started agents doesn't count them. */
export function LoopBudgetScope({
  nestedWork,
  saysUnverified = true
}: {
  nestedWork: LoopNestedReport | undefined
  saysUnverified?: boolean
}): React.JSX.Element {
  if (!nestedWork) {
    return (
      <p className="text-xs text-muted-foreground">
        {translate(
          'fork.loops.adaptive.budget.scope',
          "Counts the loop's own sessions, checks and model calls, not work an agent starts elsewhere, such as pipelines, other terminals or Codex subagents."
        )}
      </p>
    )
  }
  const { working, unverified } = nestedWork
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {working > 0 ? (
        <p role="status">
          {working === 1
            ? translate(
                'fork.loops.adaptive.budget.nested.working_one',
                '1 agent this loop started is still working. Its cost so far is a minimum.'
              )
            : translate(
                'fork.loops.adaptive.budget.nested.working_other',
                '{{count}} agents this loop started are still working. Their cost so far is a minimum.',
                { count: working }
              )}
        </p>
      ) : null}
      {saysUnverified && unverified > 0 ? (
        <p role="status" className="text-status-warning-foreground">
          {unverified === 1
            ? translate(
                'fork.loops.adaptive.budget.nested.unverified_one',
                "1 agent this loop started may still be running. Quirky couldn't check."
              )
            : translate(
                'fork.loops.adaptive.budget.nested.unverified_other',
                "{{count}} agents this loop started may still be running. Quirky couldn't check.",
                { count: unverified }
              )}
        </p>
      ) : null}
      <p>
        {translate(
          'fork.loops.adaptive.budget.nested.scope',
          "Also counts agents that this loop's agents start through Quirky, such as pipeline stages and Pi-Bolt chats. Doesn't count Codex or Pi subagents, or programs an agent starts itself. A time limit covers the loop's own turns only."
        )}
      </p>
    </div>
  )
}
