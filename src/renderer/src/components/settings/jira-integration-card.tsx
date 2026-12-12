import { UnsealedCredentialNotice } from './UnsealedCredentialNotice'
import { useState } from 'react'
import { JiraConnectDialog } from '@/components/jira-connect-dialog'
import { JiraIcon } from '@/components/icons/JiraIcon'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  getProviderRuntimeContextKey,
  hasRemoteProviderRuntime
} from '@/lib/provider-runtime-context'
import { useAppStore } from '@/store'
import { IntegrationCardDetails, IntegrationCardShell } from './integration-card-shell'
import { useIntegrationSubordinateRowClass } from './integration-card-presentation'
import { useProviderAccountScope } from './use-provider-host-scope'
import { defaultScopeHost } from '@/lib/default-creation-host'
import { ProviderHostScopeControl } from './ProviderHostScopeControl'
import { JIRA_INTEGRATION_SECTION_ID } from './task-provider-integration-section-ids'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import {
  jiraDisconnect,
  jiraStatusForTarget,
  jiraTestConnectionForTarget
} from '@/runtime/runtime-jira-client'
import { toast } from 'sonner'
import {
  isDefaultIntegrationHost,
  useIntegrationHostConnection
} from './use-integration-host-connection'
import { TaskTrackerAccountRow, type TrackerAccountVerification } from './task-tracker-account-row'

export function JiraIntegrationCard({
  target
}: {
  target?: RuntimeClientTarget
}): React.JSX.Element {
  const defaultStatus = useAppStore((s) => s.jiraStatus)
  const jiraStatusChecked = useAppStore((s) => s.jiraStatusChecked)
  const jiraStatusContextKey = useAppStore((s) => s.jiraStatusContextKey)
  const checkJiraConnection = useAppStore((s) => s.checkJiraConnection)
  const disconnectJira = useAppStore((s) => s.disconnectJira)
  const testJiraConnection = useAppStore((s) => s.testJiraConnection)
  const settings = useAppStore((s) => s.settings)
  const mountedRef = useMountedRef()

  const [dialogOpen, setDialogOpen] = useState(false)
  const [testingSiteId, setTestingSiteId] = useState<string | null>(null)
  const [testResultBySite, setTestResultBySite] = useState<
    Record<string, TrackerAccountVerification>
  >({})

  const contextMatches = jiraStatusContextKey === getProviderRuntimeContextKey(settings)
  const scoped = useIntegrationHostConnection(target, jiraStatusForTarget)
  const jiraStatus = target ? scoped.status : contextMatches ? defaultStatus : null
  const checking = target ? scoped.loading : !contextMatches || !jiraStatusChecked
  const unavailable = Boolean(target && scoped.failed)
  const connected = jiraStatus?.connected === true
  const sites = jiraStatus?.sites ?? []
  const siteCount = sites.length || (connected ? 1 : 0)
  const defaultTarget = defaultScopeHost(settings)
  const accountScope = useProviderAccountScope(target ?? defaultTarget, Boolean(target))
  const credentialCopy = (
    target ? target.kind === 'environment' : hasRemoteProviderRuntime(settings)
  )
    ? translate(
        'auto.components.settings.task.tracker.integration.cards.2d60ec7921',
        'Connect a Jira Cloud site with an API token, or a self-hosted Jira with a personal access token or username and password. Credentials are sent to the selected remote runtime and stored there with runtime-supported encryption.'
      )
    : translate(
        'auto.components.settings.task.tracker.integration.cards.977e360b71',
        'Connect a Jira Cloud site with an API token, or a self-hosted Jira with a personal access token or username and password. Credentials are stored locally and encrypted when local runtime storage supports it.'
      )
  const accountScopeRowClass = useIntegrationSubordinateRowClass('text-xs')

  const recheck = () => (target ? scoped.refresh() : void checkJiraConnection())
  const refreshAfterMutation = (): void => {
    if (target) {
      if (mountedRef.current) {
        scoped.refresh()
      }
      if (isDefaultIntegrationHost(target, defaultTarget)) {
        void checkJiraConnection()
      }
    }
  }

  const handleDisconnect = async (siteId?: string): Promise<void> => {
    if (target) {
      try {
        await jiraDisconnect(target, siteId)
        refreshAfterMutation()
      } catch {
        if (mountedRef.current) {
          toast.error(
            translate(
              'auto.components.settings.jira.integration.card.disconnectFailed',
              'Could not disconnect Jira. Try again.'
            )
          )
        }
        return
      }
    } else {
      await disconnectJira(siteId)
    }
    if (mountedRef.current) {
      setTestResultBySite({})
    }
  }

  const handleTest = async (siteId: string): Promise<void> => {
    setTestingSiteId(siteId)
    setTestResultBySite((prev) => {
      const next = { ...prev }
      delete next[siteId]
      return next
    })
    let result: { ok: boolean; error?: string }
    try {
      result = await (target
        ? jiraTestConnectionForTarget(target, siteId)
        : testJiraConnection(siteId))
    } catch {
      result = { ok: false }
    }
    if (!mountedRef.current) {
      return
    }
    setTestResultBySite((prev) => ({
      ...prev,
      [siteId]: result.ok ? { state: 'ok' } : { state: 'error', error: result.error }
    }))
    setTestingSiteId(null)
  }

  return (
    <IntegrationCardShell
      settingsSectionId={JIRA_INTEGRATION_SECTION_ID}
      icon={<JiraIcon className="size-5" />}
      name="Jira"
      description={
        connected
          ? translate(
              siteCount === 1
                ? 'auto.components.settings.task.tracker.integration.cards.connectedSiteSingular'
                : 'auto.components.settings.task.tracker.integration.cards.connectedSitePlural',
              siteCount === 1 ? '{{count}} site connected' : '{{count}} sites connected',
              { count: siteCount }
            )
          : checking
            ? translate(
                'auto.components.settings.task.tracker.integration.cards.a1093a06c7',
                'Checking Jira access before showing setup actions.'
              )
            : translate(
                'auto.components.settings.task.tracker.integration.cards.7ca5ffffdb',
                'Browse, create, and start work from Jira Cloud issues.'
              )
      }
      checking={checking}
      statusTone={connected ? 'connected' : 'attention'}
      statusLabel={
        connected
          ? translate('auto.components.settings.jira.integration.card.statusConnected', 'Connected')
          : unavailable
            ? translate(
                'auto.components.settings.providerAccountScope.statusUnavailable',
                'Unavailable'
              )
            : translate(
                'auto.components.settings.jira.integration.card.statusNotConnected',
                'Not connected'
              )
      }
      actions={
        !checking && !unavailable ? (
          <Button
            variant={connected ? 'outline' : 'default'}
            size="sm"
            onClick={() => setDialogOpen(true)}
          >
            {connected
              ? translate(
                  'auto.components.settings.task.tracker.integration.cards.60996beda6',
                  'Add Jira site'
                )
              : translate(
                  'auto.components.settings.task.tracker.integration.cards.e2ff968276',
                  'Connect Jira'
                )}
          </Button>
        ) : null
      }
    >
      <IntegrationCardDetails>
        <UnsealedCredentialNotice
          protection={jiraStatus?.credentialProtection ?? null}
          credentialName={translate(
            'auto.components.settings.jira.integration.card.jiraTokenName',
            'Your Jira API token'
          )}
        />
        <ProviderHostScopeControl
          labelPrefix={translate(
            'auto.components.settings.task.tracker.integration.cards.account_scope_prefix',
            'Account scope'
          )}
          scope={accountScope}
          showSettingsShortcut={!target}
          className={accountScopeRowClass}
        />
        {connected && sites.length > 0 ? (
          <div className="space-y-2">
            {sites.map((site) => (
              <TaskTrackerAccountRow
                key={site.id}
                name={site.displayName}
                subtitle={`${site.siteUrl}${site.email ? ` · ${site.email}` : ''}`}
                verification={testResultBySite[site.id]}
                testing={testingSiteId === site.id}
                onTest={() => void handleTest(site.id)}
                onDisconnect={() => void handleDisconnect(site.id)}
              />
            ))}
            <p className="text-[11px] text-muted-foreground/70">
              {translate(
                'auto.components.settings.task.tracker.integration.cards.8c20e76308',
                'Each connected Jira site has one token stored by the active runtime.'
              )}
            </p>
          </div>
        ) : connected ? (
          <>
            <p className="text-xs text-muted-foreground">
              {translate(
                'auto.components.settings.task.tracker.integration.cards.8b2408a8e5',
                'Jira is connected for this runtime. Re-check if the connected site list looks stale.'
              )}
            </p>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={recheck}>
                {translate(
                  'auto.components.settings.task.tracker.integration.cards.c90f2ef419',
                  'Re-check'
                )}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void handleDisconnect()}>
                {translate(
                  'auto.components.settings.task.tracker.integration.cards.disconnect_all',
                  'Disconnect'
                )}
              </Button>
            </div>
          </>
        ) : !checking ? (
          <>
            <p className="text-xs text-muted-foreground">
              {unavailable
                ? translate(
                    'auto.components.settings.providerAccountScope.statusLookupFailed',
                    'Could not check this host. Try again.'
                  )
                : credentialCopy}
            </p>
            <Button variant="ghost" size="sm" onClick={recheck}>
              {translate(
                'auto.components.settings.task.tracker.integration.cards.c90f2ef419',
                'Re-check'
              )}
            </Button>
          </>
        ) : null}
      </IntegrationCardDetails>

      <JiraConnectDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        target={target}
        targetSupportsScopedTokens={jiraStatus?.supportsScopedTokens}
        onConnected={() => {
          setTestResultBySite({})
          refreshAfterMutation()
        }}
        overlayClassName="z-[110]"
        contentClassName="z-[120]"
      />
    </IntegrationCardShell>
  )
}
