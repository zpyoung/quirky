import { ChevronRight } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type {
  LocalModuleBindingStatus,
  LocalModuleDiagnostic,
  LocalModulesApi,
  LocalModuleStatus,
  LocalModuleTiming,
  LocalModuleWindowStatus
} from '../../../../shared/local-modules/control'
import { Button } from '../ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible'
import { LocalModuleActivationPlan } from './LocalModuleActivationPlan'
import { SettingsBadge } from './SettingsFormControls'

export function LocalModulePaths({
  title,
  paths
}: {
  title: string
  paths: readonly string[] | undefined
}): React.JSX.Element | null {
  if (!paths?.length) {
    return null
  }
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium">{title}</p>
      <ul className="scrollbar-sleek max-h-40 space-y-1 overflow-y-auto text-xs text-muted-foreground">
        {paths.map((path) => (
          <li key={path} className="break-all">
            <code className="select-text">{path}</code>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function LocalModuleDiagnostics({
  diagnostics
}: {
  diagnostics: readonly LocalModuleDiagnostic[] | undefined
}): React.JSX.Element | null {
  if (!diagnostics?.length) {
    return null
  }
  return (
    <ul className="space-y-2 text-xs break-words text-destructive">
      {diagnostics.map(({ message, moduleId, importChain }, index) => (
        <li key={`${index}:${message}`}>
          {moduleId && <code className="block break-all select-text">{moduleId}</code>}
          <p className="whitespace-pre-wrap select-text">{message}</p>
          {!!importChain?.length && (
            <code className="block break-all select-text">{importChain.join(' → ')}</code>
          )}
        </li>
      ))}
    </ul>
  )
}

function LocalModuleTimings({
  timing
}: {
  timing: LocalModuleTiming | undefined
}): React.JSX.Element | null {
  if (!timing) {
    return null
  }
  const { compileMs, deliveryMs, commitMs } = timing
  if (compileMs === undefined && deliveryMs === undefined && commitMs === undefined) {
    return null
  }
  return (
    <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
      {compileMs !== undefined && (
        <span>
          {translate(
            'auto.components.settings.LocalModulesPane.compileTime',
            'Compile: {{ms}} ms',
            {
              ms: Math.round(compileMs * 10) / 10
            }
          )}
        </span>
      )}
      {deliveryMs !== undefined && (
        <span>
          {translate(
            'auto.components.settings.LocalModulesPane.deliveryTime',
            'Delivery: {{ms}} ms',
            { ms: Math.round(deliveryMs * 10) / 10 }
          )}
        </span>
      )}
      {commitMs !== undefined && (
        <span>
          {translate('auto.components.settings.LocalModulesPane.commitTime', 'Commit: {{ms}} ms', {
            ms: Math.round(commitMs * 10) / 10
          })}
        </span>
      )}
    </p>
  )
}

function bindingStateLabel(state: LocalModuleBindingStatus['state']): string {
  switch (state) {
    case 'building':
      return translate('auto.components.settings.LocalModulesPane.building', 'Building')
    case 'active':
      return translate('auto.components.settings.LocalModulesPane.inGraph', 'In graph')
    case 'paused':
      return translate('auto.components.settings.LocalModulesPane.paused', 'Paused')
    case 'error':
      return translate('auto.components.settings.LocalModulesPane.bindingError', 'Error')
  }
}

function LocalModuleRevisions({
  activeRevision,
  pendingRevision,
  applied = false
}: {
  activeRevision: number | undefined
  pendingRevision: number | undefined
  applied?: boolean
}): React.JSX.Element | null {
  if (activeRevision === undefined && pendingRevision === undefined) {
    return null
  }
  return (
    <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
      {activeRevision !== undefined && (
        <span>
          {applied
            ? translate(
                'auto.components.settings.LocalModulesPane.appliedRevision',
                'Applied revision: {{revision}}',
                { revision: activeRevision }
              )
            : translate(
                'auto.components.settings.LocalModulesPane.activeRevision',
                'Active revision: {{revision}}',
                { revision: activeRevision }
              )}
        </span>
      )}
      {pendingRevision !== undefined && (
        <span>
          {translate(
            'auto.components.settings.LocalModulesPane.pendingRevision',
            'Pending revision: {{revision}}',
            { revision: pendingRevision }
          )}
        </span>
      )}
    </p>
  )
}

function LocalModuleRevisionStates({
  revisions
}: {
  revisions: LocalModuleBindingStatus['revisions']
}): React.JSX.Element | null {
  if (!revisions) {
    return null
  }
  const { desired, staged, active, lastGood } = revisions
  const present = [
    desired !== undefined &&
      translate(
        'auto.components.settings.LocalModulesPane.desiredRevision',
        'Desired: {{revision}}',
        { revision: desired }
      ),
    staged !== undefined &&
      translate(
        'auto.components.settings.LocalModulesPane.stagedRevision',
        'Staged: {{revision}}',
        { revision: staged }
      ),
    active !== undefined &&
      translate(
        'auto.components.settings.LocalModulesPane.currentRevision',
        'Active: {{revision}}',
        { revision: active }
      ),
    lastGood !== undefined &&
      translate(
        'auto.components.settings.LocalModulesPane.lastGoodRevision',
        'Last good: {{revision}}',
        { revision: lastGood }
      )
  ].filter((label) => label !== false)
  if (present.length === 0) {
    return null
  }
  return (
    <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
      {present.map((label) => (
        <span key={label}>{label}</span>
      ))}
    </p>
  )
}

export function LocalModuleBindingRow({
  binding,
  disabled,
  command,
  onStatus,
  onReplace,
  onAction
}: {
  binding: LocalModuleBindingStatus
  disabled: boolean
  command: LocalModulesApi['command']
  onStatus?: (status: LocalModuleStatus) => void
  onReplace: (binding: LocalModuleBindingStatus) => void
  onAction: (action: 'rollback' | 'resume' | 'detach', id: string) => void
}): React.JSX.Element {
  const {
    id,
    root,
    selection,
    moduleIds,
    impactedModuleIds,
    state,
    activeRevision,
    pendingRevision,
    revisions,
    plan
  } = binding
  return (
    <article data-local-module-binding={id} className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h5 className="text-sm font-medium break-all">
            <code className="select-text">{selection}</code>
          </h5>
          <p className="text-xs break-all text-muted-foreground">
            <code className="select-text">{root}</code>
          </p>
          <p className="text-xs break-all text-muted-foreground">
            {translate('auto.components.settings.LocalModulesPane.bindingId', 'Binding:')}{' '}
            <code className="select-text">{id}</code>
          </p>
        </div>
        <SettingsBadge tone={state === 'error' ? 'neutral' : 'muted'}>
          {bindingStateLabel(state)}
        </SettingsBadge>
      </div>
      <LocalModuleRevisions activeRevision={activeRevision} pendingRevision={pendingRevision} />
      <LocalModuleRevisionStates revisions={revisions} />
      <LocalModuleTimings timing={binding.timing} />
      <LocalModuleDiagnostics diagnostics={binding.diagnostics} />
      {plan && (
        <LocalModuleActivationPlan
          plan={plan}
          command={command}
          disabled={disabled}
          onStatus={onStatus}
        />
      )}
      {(moduleIds.length > 0 || !!impactedModuleIds?.length) && (
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button type="button" size="xs" variant="ghost" className="group -ml-2">
              <ChevronRight className="size-3 motion-safe:transition-transform group-data-[state=open]:rotate-90" />
              {translate(
                'auto.components.settings.LocalModulesPane.bindingModules',
                'Modules and affected importers'
              )}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-2 pt-2">
            <LocalModulePaths
              title={translate(
                'auto.components.settings.LocalModulesPane.selectedModules',
                'Selected modules'
              )}
              paths={moduleIds}
            />
            <LocalModulePaths
              title={translate(
                'auto.components.settings.LocalModulesPane.affectedImporters',
                'Affected importers'
              )}
              paths={impactedModuleIds}
            />
          </CollapsibleContent>
        </Collapsible>
      )}
      <div className="flex flex-wrap gap-2">
        {state === 'paused' ? (
          <Button
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={() => onAction('resume', id)}
          >
            {translate('auto.components.settings.LocalModulesPane.resume', 'Resume')}
          </Button>
        ) : activeRevision !== undefined ? (
          <Button
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={() => onAction('rollback', id)}
          >
            {translate('auto.components.settings.LocalModulesPane.rollBack', 'Roll back')}
          </Button>
        ) : null}
        <Button size="xs" variant="outline" disabled={disabled} onClick={() => onReplace(binding)}>
          {translate('auto.components.settings.LocalModulesPane.replaceSource', 'Replace source')}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={disabled}
          onClick={() => onAction('detach', id)}
        >
          {translate('auto.components.settings.LocalModulesPane.detach', 'Detach')}
        </Button>
      </div>
    </article>
  )
}

function windowLabel({ id, entry }: LocalModuleWindowStatus): string {
  switch (entry) {
    case 'index':
      return translate(
        'auto.components.settings.LocalModulesPane.mainWindow',
        'Main window {{id}}',
        { id }
      )
    case 'popout':
      return translate('auto.components.settings.LocalModulesPane.popoutWindow', 'Pop-out {{id}}', {
        id
      })
    case 'space':
      return translate(
        'auto.components.settings.LocalModulesPane.spaceWindow',
        'Space window {{id}}',
        { id }
      )
    default:
      return translate('auto.components.settings.LocalModulesPane.window', 'Window {{id}}', { id })
  }
}

export function LocalModuleWindows({
  windows,
  revision
}: {
  windows: readonly LocalModuleWindowStatus[]
  revision: number
}): React.JSX.Element {
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium">
        {translate('auto.components.settings.LocalModulesPane.windows', 'Desktop windows')}
      </h4>
      {windows.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'auto.components.settings.LocalModulesPane.noWindows',
            'No windows are reporting a revision yet.'
          )}
        </p>
      ) : (
        <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
          {windows.map((record) => {
            const { id, activeRevision, pendingRevision, error, timing } = record
            const state = error
              ? translate('auto.components.settings.LocalModulesPane.applyError', 'Apply error')
              : activeRevision === undefined
                ? translate(
                    'auto.components.settings.LocalModulesPane.noAcknowledgement',
                    'Not acknowledged'
                  )
                : activeRevision === revision
                  ? translate('auto.components.settings.LocalModulesPane.currentWindow', 'Current')
                  : translate(
                      'auto.components.settings.LocalModulesPane.laggingWindow',
                      'Behind current revision'
                    )
            return (
              <li key={id} className="space-y-1 px-4 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium">{windowLabel(record)}</span>
                  <SettingsBadge tone="muted">{state}</SettingsBadge>
                </div>
                <LocalModuleRevisions
                  activeRevision={activeRevision}
                  pendingRevision={pendingRevision}
                  applied
                />
                <LocalModuleTimings timing={timing} />
                {error && (
                  <p className="text-xs break-words whitespace-pre-wrap text-destructive select-text">
                    {error}
                  </p>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
