import { useEffect, useId, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import {
  allowedRoutes,
  type LocalModuleActivationAction,
  type LocalModuleActivationGroup,
  type LocalModuleActivationPlan as ActivationPlan,
  type LocalModuleConsent,
  type LocalModuleStateRisk,
  type LocalModuleWindowEntry
} from '../../../../shared/local-modules/activation-plan'
import type { LocalModulesApi, LocalModuleStatus } from '../../../../shared/local-modules/control'
import { Button } from '../ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible'
import { LocalModulePaths } from './LocalModuleBindingRow'

const ROUTE_ACTIONS: readonly LocalModuleActivationAction[] = [
  'remount',
  'reload-windows',
  'isolated-build',
  'replace-service'
]

function actionHeading(action: LocalModuleActivationAction): string {
  switch (action) {
    case 'refresh':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.refresh',
        'Refresh in place'
      )
    case 'remount':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.remount',
        'Remount affected views'
      )
    case 'replace-service':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.replaceService',
        'Replace service'
      )
    case 'reload-windows':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.reloadWindows',
        'Reload affected windows'
      )
    case 'isolated-build':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.isolatedBuild',
        'Open isolated build'
      )
    case 'blocked':
      return translate('auto.components.settings.LocalModuleActivationPlan.blocked', 'Blocked')
  }
}

function routeLabel(route: LocalModuleActivationAction): string {
  switch (route) {
    case 'remount':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.applyWithReset',
        'Apply with reset'
      )
    case 'reload-windows':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.reloadWindows',
        'Reload affected windows'
      )
    case 'isolated-build':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.isolatedBuild',
        'Open isolated build'
      )
    default:
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.replaceService',
        'Replace service'
      )
  }
}

function riskLabel(risk: LocalModuleStateRisk): string {
  switch (risk) {
    case 'component-state':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.riskComponent',
        'Open view state'
      )
    case 'unsaved-draft':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.riskDraft',
        'Unsaved drafts'
      )
    case 'editor-model':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.riskEditor',
        'Open editor contents'
      )
    case 'store':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.riskStore',
        'In-memory app state'
      )
    case 'persisted-data':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.riskPersisted',
        'Saved data'
      )
    case 'terminal':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.riskTerminal',
        'Running terminals'
      )
    case 'agent-session':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.riskAgent',
        'Running agent sessions'
      )
    case 'browser-contents':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.riskBrowser',
        'Open browser pages'
      )
    case 'worker-request':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.riskWorker',
        'Requests in progress'
      )
    case 'window-document':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.riskWindow',
        'Whole window contents'
      )
  }
}

function consentLabel(consent: LocalModuleConsent): string {
  switch (consent) {
    case 'source-trust':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.consentTrust',
        'Trust this source'
      )
    case 'reset-state':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.consentReset',
        'Allow affected state to reset'
      )
    case 'reload-windows':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.consentReload',
        'Allow windows to reload'
      )
    case 'privileged-code':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.consentPrivileged',
        'Run local code with app privileges'
      )
  }
}

function windowEntryLabel(entry: LocalModuleWindowEntry): string {
  switch (entry) {
    case 'index':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.entryIndex',
        'Main window'
      )
    case 'popout':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.entryPopout',
        'Pop-out windows'
      )
    case 'space':
      return translate(
        'auto.components.settings.LocalModuleActivationPlan.entrySpace',
        'Space windows'
      )
  }
}

function FactList({
  title,
  items
}: {
  title: string
  items: readonly string[]
}): React.JSX.Element | null {
  if (items.length === 0) {
    return null
  }
  return (
    <p className="text-xs text-muted-foreground">
      <span className="font-medium text-foreground">{title}</span> {items.join(', ')}
    </p>
  )
}

function otherChains(group: LocalModuleActivationGroup): string[][] {
  const shortest = group.chain.join('\n')
  return group.chains.filter((candidate) => candidate.join('\n') !== shortest)
}

function PlanGroup({ group }: { group: LocalModuleActivationGroup }): React.JSX.Element {
  const others = otherChains(group)
  return (
    <li className="space-y-1.5 px-3 py-2">
      <p className="text-xs font-medium break-words select-text">
        {actionHeading(group.action)}
        {': '}
        {group.reason}
      </p>
      <LocalModulePaths
        title={translate('auto.components.settings.LocalModuleActivationPlan.modules', 'Modules')}
        paths={group.moduleIds}
      />
      {group.chain.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium">
            {translate(
              'auto.components.settings.LocalModuleActivationPlan.chain',
              'Shortest chain'
            )}
          </p>
          <code className="block text-xs break-all text-muted-foreground select-text">
            {group.chain.join(' → ')}
          </code>
        </div>
      )}
      {others.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button type="button" size="xs" variant="ghost" className="group -ml-2">
              <ChevronRight className="size-3 motion-safe:transition-transform group-data-[state=open]:rotate-90" />
              {translate(
                'auto.components.settings.LocalModuleActivationPlan.otherChains',
                'Other chains ({{count}})',
                { count: others.length }
              )}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-1 pt-1">
            {others.map((other) => (
              <code
                key={other.join('\n')}
                className="block text-xs break-all text-muted-foreground select-text"
              >
                {other.join(' → ')}
              </code>
            ))}
          </CollapsibleContent>
        </Collapsible>
      )}
      <FactList
        title={translate(
          'auto.components.settings.LocalModuleActivationPlan.windows',
          'Affected windows:'
        )}
        items={group.windows.map(windowEntryLabel)}
      />
      <FactList
        title={translate(
          'auto.components.settings.LocalModuleActivationPlan.services',
          'Services:'
        )}
        items={group.services}
      />
      <FactList
        title={translate(
          'auto.components.settings.LocalModuleActivationPlan.stateAtRisk',
          'State that may be lost:'
        )}
        items={group.stateAtRisk.map(riskLabel)}
      />
      <FactList
        title={translate(
          'auto.components.settings.LocalModuleActivationPlan.owners',
          'Source bindings:'
        )}
        items={group.owners}
      />
    </li>
  )
}

/**
 * Shows what applying a staged local-module change will disturb and offers only the routes the
 * plan proves safe. Choosing a route requests it; the desktop host still asks for any consent.
 */
export function LocalModuleActivationPlan({
  plan,
  command,
  disabled = false,
  onStatus
}: {
  plan: ActivationPlan
  command: LocalModulesApi['command']
  disabled?: boolean
  onStatus?: (status: LocalModuleStatus) => void
}): React.JSX.Element | null {
  const headingId = useId()
  const mounted = useRef(true)
  const [dismissedId, setDismissedId] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState<{ message: string; blockers: string[] } | null>(null)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  if (dismissedId === plan.id) {
    return null
  }
  // an unreferenced staged change has no group to apply, and allowedRoutes treats empty groups as all-safe
  const routes =
    plan.groups.length === 0
      ? []
      : allowedRoutes(plan).filter((route) => ROUTE_ACTIONS.includes(route))

  async function apply(route: LocalModuleActivationAction): Promise<void> {
    if (pending) {
      return
    }
    setPending(true)
    setProblem(null)
    try {
      const result = await command({ action: 'apply', planId: plan.id, route })
      if (!mounted.current) {
        return
      }
      onStatus?.(result.status)
      if (result.status.error || result.blockers?.length) {
        setProblem({ message: result.status.error ?? '', blockers: result.blockers ?? [] })
      }
    } catch (cause) {
      if (mounted.current) {
        setProblem({
          message: translate(
            'auto.components.settings.LocalModuleActivationPlan.applyFailed',
            'The apply request failed: {{reason}}',
            {
              reason:
                readIpcErrorDetail(cause) ??
                translate(
                  'auto.components.settings.LocalModulesPane.noErrorDetails',
                  'The host returned no error details.'
                )
            }
          ),
          blockers: []
        })
      }
    } finally {
      if (mounted.current) {
        setPending(false)
      }
    }
  }

  return (
    <section
      aria-labelledby={headingId}
      data-local-module-plan={plan.id}
      className="space-y-2 rounded-lg border border-border/60 px-3 py-2"
    >
      <h6 id={headingId} className="text-xs font-semibold">
        {actionHeading(plan.action)}
      </h6>
      {plan.groups.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'auto.components.settings.LocalModuleActivationPlan.unreferenced',
            'Nothing that is in use imports this change, so there is nothing to apply.'
          )}
        </p>
      ) : (
        <ul className="divide-y divide-border/60 rounded-md border border-border/60">
          {plan.groups.map((group) => (
            <PlanGroup key={group.moduleIds.join('\n')} group={group} />
          ))}
        </ul>
      )}
      <FactList
        title={translate(
          'auto.components.settings.LocalModuleActivationPlan.consent',
          'Needs your approval:'
        )}
        items={plan.consent.map(consentLabel)}
      />
      {problem && (
        <div role="alert" className="space-y-1">
          {problem.message && (
            <p className="text-xs break-words whitespace-pre-wrap text-destructive select-text">
              {problem.message}
            </p>
          )}
          <LocalModulePaths
            title={translate(
              'auto.components.settings.LocalModuleActivationPlan.blockers',
              'Blocked by'
            )}
            paths={problem.blockers}
          />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={pending}
          onClick={() => setDismissedId(plan.id)}
        >
          {translate(
            'auto.components.settings.LocalModuleActivationPlan.keepCurrent',
            'Keep current'
          )}
        </Button>
        {routes.map((route) => (
          <Button
            key={route}
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled || pending}
            onClick={() => void apply(route)}
          >
            {routeLabel(route)}
          </Button>
        ))}
      </div>
    </section>
  )
}
