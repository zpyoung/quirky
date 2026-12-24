import { useRef, useState } from 'react'
import { AlertTriangle, Check, Loader2 } from 'lucide-react'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import { translate } from '@/i18n/i18n'
import { pluginConsentErrorMessage } from './plugin-error-presentation'
import { Button } from '../ui/button'
import { PluginVmRecipeConsentPreview } from './PluginVmRecipeConsentPreview'
import { PluginKeybindingConsentPreview } from './PluginKeybindingConsentPreview'
import { PluginConsentProvenance } from './PluginConsentProvenance'
import { pluginCapabilityDescription } from './plugin-capability-presentation'
import { PluginServiceEnvList, type PluginHostService } from './PluginServiceEnvList'
import { diffPluginConsent, type PluginConsentDiff } from './plugin-consent-diff'
import { cn } from '@/lib/utils'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'

type PluginConsentDialogProps = {
  plugin: PluginHostListEntry | null
  onDecision: (
    pluginKey: string,
    reviewedFingerprint: string,
    decision: 'approve' | 'keep-disabled'
  ) => Promise<void>
}

function trustTier(plugin: PluginHostListEntry): string {
  if (plugin.hasWorker) {
    return translate(
      'auto.components.settings.PluginConsentDialog.workerTrust',
      'Background worker — runs its own process'
    )
  }
  if (hasInstructionalContent(plugin)) {
    return translate(
      'auto.components.settings.PluginConsentDialog.instructionalTrust',
      'Instructional content — runs later under user or agent authority'
    )
  }
  if (plugin.panels.length === 0 && plugin.capabilities.length === 0) {
    return translate(
      'auto.components.settings.PluginConsentDialog.declarativeTrust',
      'Declarative content — no plugin code'
    )
  }
  return translate(
    'auto.components.settings.PluginConsentDialog.panelTrust',
    'Panel or host-integrated content — no worker process'
  )
}

function hasInstructionalContent(plugin: PluginHostListEntry): boolean {
  return (
    (plugin.vmRecipes?.length ?? 0) > 0 ||
    plugin.commands.some((command) => command.keybindings.length > 0)
  )
}

/** Short one-word trust label for the header chip; the single warning below
 *  carries the full explanation. */
function trustTierShort(plugin: PluginHostListEntry): string {
  if (plugin.hasWorker) {
    return translate('auto.components.settings.PluginConsentDialog.trustShortWorker', 'Worker')
  }
  if (hasInstructionalContent(plugin)) {
    return translate(
      'auto.components.settings.PluginConsentDialog.trustShortInstructional',
      'Instructional'
    )
  }
  if (plugin.panels.length > 0 || plugin.capabilities.length > 0) {
    return translate('auto.components.settings.PluginConsentDialog.trustShortPanel', 'Panel')
  }
  return translate(
    'auto.components.settings.PluginConsentDialog.trustShortDeclarative',
    'Declarative'
  )
}

function consentTitle(plugin: PluginHostListEntry): string {
  if (!plugin.hasWorker && plugin.capabilities.length === 0 && !hasInstructionalContent(plugin)) {
    return translate('auto.components.settings.PluginConsentDialog.reviewTitle', 'Review plugin')
  }
  if (!hasInstructionalContent(plugin)) {
    return translate('auto.components.settings.PluginConsentDialog.title', 'Review permissions')
  }
  if (plugin.hasWorker || plugin.capabilities.length > 0) {
    return translate(
      'auto.components.settings.PluginConsentDialog.mixedTitle',
      'Review access and content'
    )
  }
  return translate(
    'auto.components.settings.PluginConsentDialog.instructionalTitle',
    'Review plugin content'
  )
}

type ConsentRow = { key: string; isNew: boolean; node: React.ReactNode }

function serviceCommandLine(service: PluginHostService): string {
  return service.resolvedCommand
    ? [service.resolvedCommand, ...service.args].join(' ')
    : [service.command, ...service.args].join(' ')
}

function consentRows(plugin: PluginHostListEntry, diff: PluginConsentDiff | null): ConsentRow[] {
  const services = plugin.services ?? []
  const rows: ConsentRow[] = plugin.capabilities.map((capability) => ({
    key: capability.kind,
    isNew:
      diff !== null &&
      (diff.newCapabilityKinds.has(capability.kind) ||
        (capability.kind === 'service' && diff.changedServiceIds.size > 0)),
    node: (
      <div className="flex items-start gap-2 text-sm leading-6">
        <Check className="mt-1 size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0">
          {pluginCapabilityDescription(capability.kind, capability.description, plugin.pluginApi)}{' '}
          <span className="font-mono text-[11px] text-muted-foreground">({capability.kind})</span>
          {capability.kind === 'service'
            ? services.map((service) => (
                <span
                  key={service.id}
                  className="mt-0.5 block break-all font-mono text-[11px] text-muted-foreground"
                >
                  {serviceCommandLine(service)}
                </span>
              ))
            : null}
        </span>
      </div>
    )
  }))
  const withEnv = services.filter((service) => service.env.length > 0)
  if (withEnv.length > 0) {
    rows.push({
      key: 'service-env',
      isNew: diff !== null && diff.newEnvPatterns.size > 0,
      node: (
        <div className="flex items-start gap-2 text-sm leading-6">
          <Check className="mt-1 size-3.5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 space-y-1">
            <span>
              {translate(
                'auto.components.settings.PluginConsentDialog.serviceEnv',
                'Receive these environment variables'
              )}
            </span>
            {withEnv.map((service) => (
              <div key={service.id}>
                {withEnv.length > 1 ? (
                  <p className="font-mono text-[11px] text-muted-foreground">{service.id}</p>
                ) : null}
                <PluginServiceEnvList
                  env={service.env}
                  variant="matched"
                  highlightPatterns={diff?.newEnvPatterns.get(service.id)}
                />
              </div>
            ))}
          </div>
        </div>
      )
    })
  }
  return rows
}

function ConsentRowGroup({
  label,
  rows,
  emphasized
}: {
  label: string
  rows: ConsentRow[]
  emphasized?: boolean
}): React.JSX.Element {
  return (
    <div className="space-y-2">
      <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
        {label}
      </p>
      <div className="space-y-2">
        {rows.map((row) => (
          <div
            key={row.key}
            className={cn(emphasized && 'rounded-md border border-border bg-muted/50 p-2')}
          >
            {row.node}
          </div>
        ))}
      </div>
    </div>
  )
}

function ConsentRows({ plugin }: { plugin: PluginHostListEntry }): React.JSX.Element | null {
  const diff = plugin.needsReconsent ? diffPluginConsent(plugin) : null
  const rows = consentRows(plugin, diff)
  if (rows.length === 0) {
    return null
  }
  const newRows = rows.filter((row) => row.isNew)
  if (!diff || newRows.length === 0) {
    return (
      <ConsentRowGroup
        label={translate(
          'auto.components.settings.PluginConsentDialog.capabilities',
          'This plugin can'
        )}
        rows={rows}
      />
    )
  }
  const allowedRows = rows.filter((row) => !row.isNew)
  return (
    <>
      <ConsentRowGroup
        label={translate('auto.components.settings.PluginConsentDialog.newRows', 'New')}
        rows={newRows}
        emphasized
      />
      {allowedRows.length > 0 ? (
        <ConsentRowGroup
          label={translate(
            'auto.components.settings.PluginConsentDialog.allowedRows',
            'Already allowed'
          )}
          rows={allowedRows}
        />
      ) : null}
    </>
  )
}

export function PluginConsentDialog({
  plugin: currentPlugin,
  onDecision
}: PluginConsentDialogProps): React.JSX.Element {
  // Why: a same-key update must not replace the trust boundary while the user is reviewing it.
  const plugin = useRef(currentPlugin).current
  const keepDisabledRef = useRef<HTMLButtonElement>(null)
  const [busyDecision, setBusyDecision] = useState<'approve' | 'keep-disabled' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const decide = async (decision: 'approve' | 'keep-disabled'): Promise<void> => {
    if (!plugin?.consentFingerprint || busyDecision) {
      return
    }
    setBusyDecision(decision)
    setError(null)
    try {
      // Why: consent is conditional on the exact trust boundary rendered by this dialog.
      await onDecision(plugin.pluginKey, plugin.consentFingerprint, decision)
    } catch (cause) {
      console.warn('[plugins] consent update failed:', cause)
      setError(pluginConsentErrorMessage(cause))
    } finally {
      setBusyDecision(null)
    }
  }

  return (
    <Dialog
      open={Boolean(plugin)}
      onOpenChange={(open) => {
        if (!open) {
          void decide('keep-disabled')
        }
      }}
    >
      <DialogContent
        surface="security"
        scrollable
        className="sm:max-w-xl"
        onOpenAutoFocus={(event) => {
          // Why: dismissal is the safety-preserving path, so it receives initial focus.
          event.preventDefault()
          keepDisabledRef.current?.focus()
        }}
      >
        {plugin ? (
          <>
            <DialogHeader>
              <DialogTitle>{consentTitle(plugin)}</DialogTitle>
              <DialogDescription>
                {translate(
                  'auto.components.settings.PluginConsentDialog.subtitle',
                  '{{value0}} v{{value1}} · {{value2}}',
                  { value0: plugin.name, value1: plugin.version, value2: plugin.publisher }
                )}
              </DialogDescription>
            </DialogHeader>
            {plugin.needsReconsent ? (
              <p className="border-l-2 border-foreground/25 py-0.5 pl-3 text-sm leading-6">
                {translate(
                  'auto.components.settings.PluginConsentDialog.reconsent',
                  'Permissions, the worker trust tier, or instructional content changed since you last reviewed this plugin. Review it again before it can run.'
                )}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <PluginConsentProvenance
                official={plugin.official}
                publisher={plugin.publisher}
                source={plugin.source}
              />
              <span
                className="inline-flex items-center rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
                title={trustTier(plugin)}
              >
                {trustTierShort(plugin)}
              </span>
            </div>
            {plugin.needsReconsent && !plugin.consentSnapshot ? (
              <p className="text-sm leading-6 text-muted-foreground">
                {translate(
                  'components.needsYou.pluginConsent.previousPermissionsUnavailable',
                  'Your earlier approval did not save a permission list, so Quirky cannot identify which permissions changed. All permissions requested by this update are listed below.'
                )}
              </p>
            ) : null}
            <ConsentRows plugin={plugin} />
            <div className="flex items-start gap-2 rounded-md border border-border bg-muted/50 px-3.5 py-3 text-sm leading-6">
              <AlertTriangle className="mt-1 size-4 shrink-0" />
              <span>
                {plugin.hasWorker
                  ? translate(
                      'auto.components.settings.PluginConsentDialog.warning',
                      "These permissions limit how the plugin uses Quirky's API. Its worker still runs as a normal process on your computer with full access to your files, network, and other processes."
                    )
                  : hasInstructionalContent(plugin)
                    ? translate(
                        'auto.components.settings.PluginConsentDialog.instructionalWarning',
                        'This plugin has no worker process. Its instructional content can still cause actions when you or an agent use it. Review the instructions and commands below before enabling it.'
                      )
                    : plugin.capabilities.length > 0 || plugin.panels.length > 0
                      ? translate(
                          'auto.components.settings.PluginConsentDialog.panelWarning',
                          "These permissions limit how the plugin uses Quirky's API. This plugin has no background worker."
                        )
                      : translate(
                          'auto.components.settings.PluginConsentDialog.declarativeWarning',
                          "This plugin contributes validated content only. It does not run a background worker or receive access to Quirky's API."
                        )}
              </span>
            </div>
            {plugin.isDev ? (
              <p className="text-sm text-muted-foreground">
                {plugin.developmentFolder ? (
                  <code className="mb-1 block break-all text-xs">{plugin.developmentFolder}</code>
                ) : null}
                {translate(
                  'auto.components.settings.PluginConsentDialog.development',
                  'Approval allows future builds from this folder. Anyone who can write to it can change the code that runs.'
                )}
              </p>
            ) : null}
            {plugin.tracking ? (
              <div className="space-y-1 break-all text-sm">
                <p>
                  {translate(
                    'auto.components.settings.PluginConsentDialog.tracking',
                    'Approval allows updates from this Git branch signed by this Ed25519 key. Verify the key with the publisher.'
                  )}
                </p>
                <code className="block text-xs">
                  {plugin.tracking.url}#{plugin.tracking.branch}
                  <br />
                  {plugin.tracking.publicKey}
                  <br />
                  {plugin.tracking.commit}
                </code>
              </div>
            ) : null}
            {plugin.projectId ? (
              <p className="break-all text-sm">
                {translate(
                  'auto.components.settings.PluginConsentDialog.project',
                  'Project {{project}}',
                  { project: plugin.projectScopes?.join(', ') ?? plugin.projectId }
                )}
              </p>
            ) : null}
            <PluginKeybindingConsentPreview commands={plugin.commands} />
            <PluginVmRecipeConsentPreview recipes={plugin.vmRecipes ?? []} />
            {error ? <p className="text-xs text-destructive">{error}</p> : null}
            <DialogFooter>
              <Button
                ref={keepDisabledRef}
                variant="ghost"
                size="sm"
                disabled={Boolean(busyDecision)}
                onClick={() => void decide('keep-disabled')}
              >
                {busyDecision === 'keep-disabled' ? <Loader2 className="animate-spin" /> : null}
                {translate(
                  'auto.components.settings.PluginConsentDialog.keepDisabled',
                  'Keep Disabled'
                )}
              </Button>
              <Button
                size="sm"
                disabled={Boolean(busyDecision)}
                onClick={() => void decide('approve')}
              >
                {busyDecision === 'approve' ? <Loader2 className="animate-spin" /> : null}
                {translate('auto.components.settings.PluginConsentDialog.enable', 'Enable plugin')}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
