import type React from 'react'
import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { QuirkyUninstallPlan } from '../../../../../shared/uninstall/quirky-uninstall-types'
import { cn } from '@/lib/utils'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { TooltipProvider } from '../../ui/tooltip'
import {
  countQuirkyUninstallPendingKept,
  countQuirkyUninstallProblems
} from './quirky-uninstall-plan-state'
import { QuirkyUninstallFooter } from './QuirkyUninstallFooter'
import { describeQuirkyUninstallHookTargets, QuirkyUninstallRows } from './QuirkyUninstallRows'
import { useQuirkyUninstall, type QuirkyUninstallModel } from './use-quirky-uninstall'

// parts are joined by Intl.ListFormat, so each one is a lowercase fragment
function describePlanParts(plan: QuirkyUninstallPlan): string {
  const locale = getIntlLocale()
  const parts: string[] = []
  const hookTargets = describeQuirkyUninstallHookTargets(plan)
  if (hookTargets) {
    parts.push(
      translate('settings.uninstall.summary.hooksIn', 'hooks in {{targets}}', {
        targets: hookTargets
      })
    )
  }
  if (plan.cliCommand) {
    parts.push(
      translate('settings.uninstall.summary.cliCommand', 'the {{name}} CLI', {
        name: plan.cliCommand.commandName
      })
    )
  }
  if (plan.backgroundService) {
    parts.push(translate('settings.uninstall.summary.service', 'the quirky serve server'))
  }
  // scripts are part of the hooks; name them only when no agent or host entry is left
  if (plan.hookScripts && !hookTargets) {
    parts.push(translate('settings.uninstall.summary.hookScripts', 'hook scripts'))
  }
  if (plan.terminalDaemon) {
    parts.push(translate('settings.uninstall.summary.terminalDaemon', 'the local terminal daemon'))
  }
  if (parts.length === 0) {
    return translate('settings.uninstall.summary.nothing', 'Nothing outside the app to remove.')
  }
  const list = new Intl.ListFormat(locale, { type: 'conjunction' }).format(parts)
  const sentence = `${list.charAt(0).toLocaleUpperCase(locale)}${list.slice(1)}`
  return `${sentence}.`
}

function describeSummary(
  model: Pick<QuirkyUninstallModel, 'plan' | 'loadFailed' | 'phase'>
): string {
  const { plan } = model
  if (!plan) {
    return model.loadFailed
      ? translate('settings.uninstall.loadFailed', 'Quirky could not check what it installed.')
      : translate('settings.uninstall.summary.loading', 'Checking what Quirky installed…')
  }
  if (model.phase !== 'done') {
    return describePlanParts(plan)
  }
  const problems = countQuirkyUninstallProblems(plan)
  if (problems === 0 && countQuirkyUninstallPendingKept(plan) > 0) {
    return translate(
      'settings.uninstall.summary.stillInUse',
      'Some Quirky files are still in use, so they stay for now.'
    )
  }
  return problems === 0
    ? translate('settings.uninstall.summary.done', 'Removed. Delete the app to finish.')
    : translate(
        'settings.uninstall.summary.problems',
        '{{count}} items need you before you delete the app.',
        { count: problems, defaultValue_one: '1 item needs you before you delete the app.' }
      )
}

/** The disclosure is the confirmation: expanding it lists every part before Uninstall is reachable. */
export function QuirkyUninstallPanel({
  model
}: {
  model: QuirkyUninstallModel
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  return (
    <TooltipProvider delayDuration={250}>
      <div className="rounded-md border border-border/60 bg-muted/20">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="flex min-h-11 w-full items-center gap-2 rounded-md px-3 py-[9px] text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
        >
          <span className="min-w-0 flex-1">
            <span className="inline-flex items-center gap-1.5">
              <span>{translate('settings.uninstall.title', 'Uninstall Quirky')}</span>
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  'size-3.5 shrink-0 text-muted-foreground transition-transform',
                  expanded && 'rotate-90'
                )}
              />
            </span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              {describeSummary(model)}
            </span>
          </span>
        </button>
        {/* stays mounted while collapsed so a filter or a run in progress is not lost */}
        <div hidden={!expanded} className="divide-y divide-border border-t border-border px-3">
          <QuirkyUninstallRows model={model} />
          <QuirkyUninstallFooter model={model} />
        </div>
      </div>
    </TooltipProvider>
  )
}

export function QuirkyUninstallSection(): React.JSX.Element {
  return <QuirkyUninstallPanel model={useQuirkyUninstall()} />
}
