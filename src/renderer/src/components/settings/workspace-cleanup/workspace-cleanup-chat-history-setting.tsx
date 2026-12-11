import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { runtimeTargetEnvironmentId } from '@/runtime/runtime-client-target'
import type { GlobalSettings } from '../../../../../shared/global-settings-types'
import { getLocalExecutionHostLabel } from '../../../../../shared/execution-host'
import { errorMessage } from '../../../../../shared/error-message'
import { Button } from '../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { SettingsSubsectionHeader, SettingsSwitchRow } from '../SettingsFormControls'
import { SearchableSetting } from '../SearchableSetting'
import { matchesSettingsSearch } from '../settings-search'
import type { SettingsHostScope } from '../settings-host-scope'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'

type HostBooleanState =
  | { state: 'loading' }
  | { state: 'unsupported' }
  | { state: 'ready'; enabled: boolean }

type HostSettings = { settings: Partial<GlobalSettings> }

const HOST_SETTINGS_TIMEOUT_MS = 15_000

/** The host that owns the workspaces sweeps their transcripts, so the switch reads and writes that host. */
export function WorkspaceCleanupChatHistorySetting({
  hostScope,
  settings,
  updateSettings,
  onChanged
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings | null
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  onChanged: () => void
}): React.JSX.Element | null {
  const query = useAppStore((state) => state.settingsSearchQuery)
  const search = getWorkspaceCleanupSettingsSearchParts().deleteChatHistory
  const environmentId = runtimeTargetEnvironmentId(hostScope.target)
  const hostName = useAppStore((state) =>
    environmentId
      ? state.runtimeEnvironments.find((entry) => entry.id === environmentId)?.name
      : null
  )
  const hostLabel = hostName ?? getLocalExecutionHostLabel()
  const [remote, setRemote] = useState<{
    environmentId: string
    value: HostBooleanState
  } | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    if (!environmentId) {
      return
    }
    let current = true
    void callRuntimeRpc<HostSettings>(
      { kind: 'environment', environmentId },
      'settings.get',
      undefined,
      { timeoutMs: HOST_SETTINGS_TIMEOUT_MS }
    ).then(
      (result) => {
        if (!current) {
          return
        }
        const value: HostBooleanState =
          typeof result.settings.deleteAgentTranscriptsWithWorkspace === 'boolean'
            ? { state: 'ready', enabled: result.settings.deleteAgentTranscriptsWithWorkspace }
            : { state: 'unsupported' }
        setRemote({ environmentId, value })
      },
      () => {
        if (current) {
          setRemote({ environmentId, value: { state: 'unsupported' } })
        }
      }
    )
    return () => {
      current = false
    }
  }, [environmentId])

  if (!matchesSettingsSearch(query, [search])) {
    return null
  }

  const setting: HostBooleanState = environmentId
    ? remote?.environmentId === environmentId
      ? remote.value
      : { state: 'loading' }
    : settings
      ? { state: 'ready', enabled: settings.deleteAgentTranscriptsWithWorkspace === true }
      : { state: 'loading' }

  const enabled = setting.state === 'ready' && setting.enabled

  const save = async (next: boolean): Promise<void> => {
    setSaving(true)
    try {
      if (!environmentId) {
        await updateSettings({ deleteAgentTranscriptsWithWorkspace: next })
      } else {
        const result = await callRuntimeRpc<HostSettings>(
          { kind: 'environment', environmentId },
          'settings.update',
          { deleteAgentTranscriptsWithWorkspace: next },
          { timeoutMs: HOST_SETTINGS_TIMEOUT_MS }
        )
        const updated = result.settings.deleteAgentTranscriptsWithWorkspace
        setRemote({
          environmentId,
          value:
            typeof updated === 'boolean'
              ? { state: 'ready', enabled: updated }
              : { state: 'unsupported' }
        })
      }
      onChanged()
    } catch (error) {
      toast.error(
        translate(
          'components.settings.workspaceCleanup.chatHistory.updateFailed',
          "Couldn't update the setting on {{host}}.",
          { host: hostLabel }
        ),
        { description: errorMessage(error) }
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={translate(
          'components.settings.workspaceCleanup.chatHistory.title',
          'Agent transcripts'
        )}
      />
      <SearchableSetting {...search}>
        <SettingsSwitchRow
          settingKey={environmentId ? undefined : 'deleteAgentTranscriptsWithWorkspace'}
          label={search.title}
          description={
            setting.state === 'unsupported'
              ? translate(
                  'components.settings.workspaceCleanup.chatHistory.unsupported',
                  'Update Quirky on {{host}} to use this setting there.',
                  { host: hostLabel }
                )
              : search.description
          }
          checked={enabled}
          disabled={saving || setting.state !== 'ready'}
          onChange={() => (enabled ? void save(false) : setConfirming(true))}
          ariaLabel={search.title}
        />
      </SearchableSetting>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent surface="security">
          <DialogHeader>
            <DialogTitle>
              {translate(
                'components.settings.workspaceCleanup.chatHistory.confirmTitle',
                'Trash Claude Code transcripts from deleted workspaces?'
              )}
            </DialogTitle>
            <DialogDescription>
              {translate(
                'components.settings.workspaceCleanup.chatHistory.confirmDescription',
                'Quirky will move Claude Code transcripts from workspaces that no longer exist to Trash, including ones deleted before today. Transcripts from workspaces you still have are kept.'
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              {translate('components.settings.workspaceCleanup.enable.cancel', 'Cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirming(false)
                void save(true)
              }}
            >
              {translate('components.settings.workspaceCleanup.enable.turnOn', 'Turn on')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
