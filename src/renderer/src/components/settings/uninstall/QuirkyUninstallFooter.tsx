import type React from 'react'
import { Loader2 } from 'lucide-react'
import type { QuirkyUninstallPlan } from '../../../../../shared/uninstall/quirky-uninstall-types'
import { joinSentences } from '../../../../../shared/sentence-joining'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { Button } from '../../ui/button'
import type { QuirkyUninstallModel } from './use-quirky-uninstall'

const HINT_CLASS = 'text-xs text-muted-foreground'

function NextStep({
  plan,
  finish
}: {
  plan: QuirkyUninstallPlan
  finish: QuirkyUninstallModel['finish']
}): React.JSX.Element {
  const canReveal = plan.installKind === 'mac-app' && plan.appPath !== null
  return (
    <div className="flex flex-col gap-2 pt-3 pb-3.5">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 text-[13px]">
          {plan.installKind === 'mac-app'
            ? translate(
                'settings.uninstall.next.macApp',
                'Quit Quirky, then drag it from Applications to the Trash.'
              )
            : translate('settings.uninstall.next.unknown', 'Quit Quirky, then delete the app.')}
        </div>
        <div className="flex shrink-0 gap-2">
          {canReveal ? (
            <Button variant="outline" size="sm" onClick={() => finish('reveal-app')}>
              {translate('auto.components.settings.CliSection.6f894ef9c2', 'Show in Finder')}
            </Button>
          ) : null}
          <Button size="sm" onClick={() => finish('quit')}>
            {translate('settings.uninstall.quit', 'Quit Quirky')}
          </Button>
        </div>
      </div>
      <p className={HINT_CLASS}>
        {translate(
          'settings.uninstall.agentStatusOff',
          "Agent status is off. Quirky won't add hooks again unless you turn it on in Settings → Agents."
        )}
      </p>
    </div>
  )
}

/** Before the run: what stays and the Uninstall button. After: how to delete the app on this machine. */
export function QuirkyUninstallFooter({
  model
}: {
  model: Pick<QuirkyUninstallModel, 'plan' | 'loadFailed' | 'phase' | 'start' | 'reload' | 'finish'>
}): React.JSX.Element {
  const { plan, phase } = model
  if (phase === 'done' && plan) {
    return <NextStep plan={plan} finish={model.finish} />
  }
  if (model.loadFailed) {
    return (
      <div className="flex items-center justify-between gap-3 pt-3 pb-3.5">
        <p className={HINT_CLASS}>
          {translate('settings.uninstall.loadFailed', 'Quirky could not check what it installed.')}
        </p>
        <Button variant="outline" size="sm" onClick={model.reload}>
          {translate('settings.uninstall.tryAgain', 'Try again')}
        </Button>
      </div>
    )
  }
  const running = phase === 'running'
  let hint = translate('settings.uninstall.keeps', 'Projects, worktrees and Quirky settings stay.')
  if (plan?.otherQuirkyBuildName) {
    hint = joinSentences([
      hint,
      translate(
        'settings.uninstall.keepsShared',
        '{{name}} is also installed, so hooks it shares stay too.',
        { name: plan.otherQuirkyBuildName }
      )
    ])
  }
  return (
    <div className="flex items-center justify-between gap-3 pt-3 pb-3.5">
      <p className={`${HINT_CLASS} min-w-0 flex-1`}>
        {running ? translate('settings.uninstall.removing', 'Removing…') : hint}
      </p>
      <Button
        variant="destructive"
        size="sm"
        disabled={!plan || running}
        onClick={model.start}
        className="shrink-0"
      >
        {/* both labels share one cell so the button keeps its width when they swap */}
        <span className="grid">
          <span
            aria-hidden={running}
            className={cn('col-start-1 row-start-1 text-center', running && 'invisible')}
          >
            {translate('settings.uninstall.button', 'Uninstall')}
          </span>
          <span
            aria-hidden={!running}
            className={cn(
              'col-start-1 row-start-1 flex items-center justify-center gap-1.5',
              !running && 'invisible'
            )}
          >
            <Loader2
              className={cn('size-3.5', running && 'animate-spin motion-reduce:animate-none')}
            />
            {translate('settings.uninstall.uninstalling', 'Uninstalling…')}
          </span>
        </span>
      </Button>
    </div>
  )
}
