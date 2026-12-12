import { UnsealedCredentialNotice } from './UnsealedCredentialNotice'
import { useState } from 'react'
import { LinearIcon } from '@/components/icons/LinearIcon'
import { LinearApiKeyDialog } from '@/components/linear-api-key-dialog'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { getProviderRuntimeContextKey } from '@/lib/provider-runtime-context'
import { useAppStore } from '@/store'
import { IntegrationCardDetails, IntegrationCardShell } from './integration-card-shell'
import { useIntegrationSubordinateRowClass } from './integration-card-presentation'
import { LinearAgentSkillInstallCta } from './linear-agent-skill-install-cta'
import type { ProviderHostScope } from './provider-account-scope'
import { useProviderAccountScope } from './use-provider-host-scope'
import { defaultScopeHost } from '@/lib/default-creation-host'
import { ProviderHostScopeControl } from './ProviderHostScopeControl'
import { LINEAR_INTEGRATION_SECTION_ID } from './task-provider-integration-section-ids'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import {
  linearDisconnectWorkspace,
  linearStatusForTarget,
  linearTestConnectionForTarget
} from '@/runtime/runtime-linear-client'
import { toast } from 'sonner'
import {
  isDefaultIntegrationHost,
  useIntegrationHostConnection
} from './use-integration-host-connection'
import { TaskTrackerAccountRow, type TrackerAccountVerification } from './task-tracker-account-row'

export function LinearIntegrationCard({
  target
}: {
  target?: RuntimeClientTarget
}): React.JSX.Element {
  const defaultStatus = useAppStore((s) => s.linearStatus)
  const linearStatusChecked = useAppStore((s) => s.linearStatusChecked)
  const linearStatusContextKey = useAppStore((s) => s.linearStatusContextKey)
  const disconnectLinear = useAppStore((s) => s.disconnectLinear)
  const disconnectLinearWorkspace = useAppStore((s) => s.disconnectLinearWorkspace)
  const checkLinearConnection = useAppStore((s) => s.checkLinearConnection)
  const testLinearConnection = useAppStore((s) => s.testLinearConnection)
  const settings = useAppStore((s) => s.settings)
  const mountedRef = useMountedRef()

  const [dialogOpen, setDialogOpen] = useState(false)
  const [testingWorkspaceId, setTestingWorkspaceId] = useState<string | null>(null)
  const [testResultByWorkspace, setTestResultByWorkspace] = useState<
    Record<string, TrackerAccountVerification>
  >({})

  const contextMatches = linearStatusContextKey === getProviderRuntimeContextKey(settings)
  const scoped = useIntegrationHostConnection(target, linearStatusForTarget)
  const linearStatus = target ? scoped.status : contextMatches ? defaultStatus : null
  const checking = target ? scoped.loading : !contextMatches || !linearStatusChecked
  const unavailable = Boolean(target && scoped.failed)
  const connected = linearStatus?.connected === true
  const workspaces = linearStatus?.workspaces ?? []
  const defaultTarget = defaultScopeHost(settings)
  const accountScope = useProviderAccountScope(target ?? defaultTarget, Boolean(target))

  const recheck = () => (target ? scoped.refresh() : void checkLinearConnection(true))
  const refreshAfterMutation = (): void => {
    if (target) {
      if (mountedRef.current) {
        scoped.refresh()
      }
      if (isDefaultIntegrationHost(target, defaultTarget)) {
        void checkLinearConnection(true)
      }
    }
  }

  const handleDisconnect = async (workspaceId?: string): Promise<void> => {
    if (target) {
      try {
        await linearDisconnectWorkspace(target, workspaceId)
        refreshAfterMutation()
      } catch {
        if (mountedRef.current) {
          toast.error(
            translate(
              'auto.components.settings.task.tracker.integration.cards.disconnectFailed',
              'Could not disconnect Linear. Try again.'
            )
          )
        }
        return
      }
    } else {
      await (workspaceId ? disconnectLinearWorkspace(workspaceId) : disconnectLinear())
    }
    if (mountedRef.current) {
      setTestResultByWorkspace({})
    }
  }

  // Why: explicit user-triggered verification. This is the only settings path
  // that decrypts a stored Linear key, avoiding surprise keychain prompts.
  const handleTest = async (workspaceId: string): Promise<void> => {
    setTestingWorkspaceId(workspaceId)
    setTestResultByWorkspace((prev) => {
      const next = { ...prev }
      delete next[workspaceId]
      return next
    })
    let result: { ok: boolean; error?: string }
    try {
      result = await (target
        ? linearTestConnectionForTarget(target, workspaceId)
        : testLinearConnection(workspaceId))
    } catch {
      result = { ok: false }
    }
    if (!mountedRef.current) {
      return
    }
    setTestResultByWorkspace((prev) => ({
      ...prev,
      [workspaceId]: result.ok ? { state: 'ok' } : { state: 'error', error: result.error }
    }))
    setTestingWorkspaceId(null)
  }

  return (
    <IntegrationCardShell
      settingsSectionId={LINEAR_INTEGRATION_SECTION_ID}
      icon={<LinearIcon className="size-5" />}
      name="Linear"
      description={
        connected
          ? translate(
              workspaces.length === 1
                ? 'auto.components.settings.task.tracker.integration.cards.connectedWorkspaceSingular'
                : 'auto.components.settings.task.tracker.integration.cards.connectedWorkspacePlural',
              workspaces.length === 1
                ? '{{count}} workspace connected'
                : '{{count}} workspaces connected',
              { count: workspaces.length }
            )
          : checking
            ? translate(
                'auto.components.settings.task.tracker.integration.cards.fe9231215b',
                'Checking Linear access before showing setup actions.'
              )
            : translate(
                'auto.components.settings.task.tracker.integration.cards.eae4a9f16b',
                'Add Linear access to browse and link issues.'
              )
      }
      checking={checking}
      statusTone={connected ? 'connected' : 'attention'}
      statusLabel={
        connected
          ? translate(
              'auto.components.settings.task.tracker.integration.cards.statusConnected',
              'Connected'
            )
          : unavailable
            ? translate(
                'auto.components.settings.providerAccountScope.statusUnavailable',
                'Unavailable'
              )
            : translate(
                'auto.components.settings.task.tracker.integration.cards.statusNotConnected',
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
                  'auto.components.settings.task.tracker.integration.cards.622c224082',
                  'Add workspace access'
                )
              : translate(
                  'auto.components.settings.task.tracker.integration.cards.1a12e33fe5',
                  'Add Linear access'
                )}
          </Button>
        ) : null
      }
    >
      <IntegrationCardDetails>
        <ProviderAccountScopeRow scope={accountScope} showSettingsShortcut={!target} />
        <UnsealedCredentialNotice
          protection={linearStatus?.credentialProtection ?? null}
          credentialName={translate(
            'auto.components.settings.task.tracker.integration.cards.linearTokenName',
            'Your Linear API token'
          )}
        />
        {connected ? (
          <div className="space-y-2">
            {workspaces.map((workspace) => (
              <TaskTrackerAccountRow
                key={workspace.id}
                name={workspace.organizationName}
                subtitle={`${workspace.displayName}${workspace.email ? ` · ${workspace.email}` : ''}`}
                verification={testResultByWorkspace[workspace.id]}
                testing={testingWorkspaceId === workspace.id}
                onTest={() => void handleTest(workspace.id)}
                onDisconnect={() => void handleDisconnect(workspace.id)}
              />
            ))}
            <p className="text-[11px] text-muted-foreground/70">
              {translate(
                'auto.components.settings.task.tracker.integration.cards.6224fe9d34',
                'Each connected Linear workspace has one key stored by the active runtime. Full-access keys can cover all teams the key owner can access; restricted keys can be replaced any time.'
              )}
            </p>
          </div>
        ) : !checking ? (
          <>
            <p className="text-xs text-muted-foreground">
              {unavailable
                ? translate(
                    'auto.components.settings.providerAccountScope.statusLookupFailed',
                    'Could not check this host. Try again.'
                  )
                : translate(
                    'auto.components.settings.task.tracker.integration.cards.cef18762a2',
                    'Add access with a Personal API key from your Linear settings. Full-access keys can see every team the key owner can reach.'
                  )}
            </p>
            <Button variant="ghost" size="sm" onClick={recheck}>
              {translate(
                'auto.components.settings.task.tracker.integration.cards.c90f2ef419',
                'Re-check'
              )}
            </Button>
          </>
        ) : null}
        {target?.kind !== 'environment' ? (
          <LinearAgentSkillInstallCta
            settings={
              target && settings ? { ...settings, activeRuntimeEnvironmentId: null } : settings
            }
          />
        ) : null}
      </IntegrationCardDetails>

      <LinearApiKeyDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        connectLabel="Add Linear access"
        target={target}
        onConnected={() => {
          setTestResultByWorkspace({})
          refreshAfterMutation()
        }}
        overlayClassName="z-[110]"
        contentClassName="z-[120]"
      />
    </IntegrationCardShell>
  )
}

function ProviderAccountScopeRow({
  scope,
  showSettingsShortcut
}: {
  scope: ProviderHostScope
  showSettingsShortcut: boolean
}) {
  const subordinateRowClass = useIntegrationSubordinateRowClass('text-xs')

  return (
    <ProviderHostScopeControl
      labelPrefix={translate(
        'auto.components.settings.task.tracker.integration.cards.account_scope_prefix',
        'Account scope'
      )}
      scope={scope}
      showSettingsShortcut={showSettingsShortcut}
      className={subordinateRowClass}
    />
  )
}

export { JiraIntegrationCard } from './jira-integration-card'
