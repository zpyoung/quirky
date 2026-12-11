import { useMemo } from 'react'
import type {
  AgentLaunchSettings,
  AgentLaunchSettingsMutation
} from '../../../../shared/agent-launch-settings'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { AUTO_TUI_AGENT_ARGS } from '../../../../shared/tui-agent-permissions'
import type { AgentPermissionsSettingProps } from './AgentPermissionsSetting'
import { buildAgentRowPermissions } from './agent-row-permission-model'
import {
  getTuiAgentDefaultArgs,
  getTuiAgentDefaultEnv,
  resolveTuiAgentLaunchArgs,
  resolveTuiAgentLaunchEnv
} from '../../../../shared/tui-agent-launch-defaults'
import { isTuiAgentEnabled, pickTuiAgent } from '../../../../shared/tui-agent-selection'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { useDetectedAgents, type AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { AgentDefaultSetting } from './AgentDefaultSetting'
import { AgentDetectionCatalog } from './AgentDetectionCatalog'
import type { AgentCatalogRowProps } from './AgentCatalogRow'
import { HostAgentEnvironmentEditor } from './HostAgentEnvironmentEditor'
import { buildCodexSessionSourceHomeControl } from './codex-session-source-home-control'
import { SearchableSetting } from './SearchableSetting'
import { SettingsSwitchRow } from './SettingsFormControls'
import { translate } from '@/i18n/i18n'
import AgentLaunchPicker from '@/components/agent/AgentLaunchPicker'
import {
  normalizeAgentLaunchDefault,
  AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY
} from '../../../../shared/agent-launch-picker-defaults'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import { getAgentSessionOptionLaunchCatalog } from '../../../../shared/agent-session-option-launch'

export type AgentPermissionsRenderer = (props: AgentPermissionsSettingProps) => React.ReactNode

export function AgentLaunchSettingsCatalog({
  settings,
  mutate,
  detectionTarget,
  hostName,
  renderPermissions,
  refreshSettings,
  autoSupported = true,
  nativeChatPermissionsSupported = false,
  local
}: {
  settings: AgentLaunchSettings
  mutate: (mutation: AgentLaunchSettingsMutation) => Promise<void>
  detectionTarget: AgentDetectionTarget
  hostName: string | null
  renderPermissions: AgentPermissionsRenderer
  refreshSettings?: () => void
  autoSupported?: boolean
  nativeChatPermissionsSupported?: boolean
  local?: {
    settings: GlobalSettings
    updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  }
}): React.JSX.Element {
  const modelDefaultsSupported = useStructuredAgentSessionHostCapabilityState(
    detectionTarget.kind === 'runtime'
      ? { kind: 'environment', environmentId: detectionTarget.environmentId }
      : null,
    AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY
  )
  const {
    detectedIds: detected,
    detectionFailed,
    isRefreshing,
    refresh
  } = useDetectedAgents(detectionTarget)
  const detectedIds = useMemo(() => (detected ? new Set(detected) : null), [detected])
  const catalog = getAgentCatalog()
  const detectedAgents =
    detectedIds === null ? [] : catalog.filter((agent) => detectedIds.has(agent.id))
  const undetectedAgents = catalog.filter(
    (agent) => detectedIds !== null && !detectedIds.has(agent.id)
  )
  const save = (mutation: AgentLaunchSettingsMutation): void => {
    const scopedMutation =
      mutation.type === 'permissions' && nativeChatPermissionsSupported
        ? { ...mutation, syncNativeChat: true as const }
        : mutation
    void mutate(scopedMutation).catch(() => {})
  }
  const chatDefault = local?.settings.defaultAgentOpensChat === true
  const preferredAgent = settings.defaultTuiAgent
  const effectiveAgent =
    detectedIds !== null && !chatDefault && preferredAgent !== 'blank'
      ? pickTuiAgent(preferredAgent, detectedIds, settings.disabledTuiAgents)
      : undefined
  const setDefaultAgent = (agent: GlobalSettings['defaultTuiAgent']): void => {
    save({ type: 'default', agent })
    if (chatDefault) {
      void local?.updateSettings({ defaultAgentOpensChat: false })
    }
  }
  const permissions = buildAgentRowPermissions({
    agents: catalog.map((agent) => agent.id),
    settings,
    localEnv: local ? (local.settings.agentDefaultEnv ?? {}) : null,
    autoSupported,
    save
  })
  const rowProps = (
    agent: (typeof catalog)[number],
    isDetected: boolean
  ): AgentCatalogRowProps => ({
    agentId: agent.id,
    label: agent.label,
    homepageUrl: agent.homepageUrl,
    defaultCmd: agent.cmd,
    defaultArgs: getTuiAgentDefaultArgs(agent.id),
    defaultEnv: getTuiAgentDefaultEnv(agent.id),
    isDetected,
    isEnabled: isTuiAgentEnabled(agent.id, settings.disabledTuiAgents),
    isDefault:
      isDetected &&
      isTuiAgentEnabled(agent.id, settings.disabledTuiAgents) &&
      !chatDefault &&
      settings.defaultTuiAgent === agent.id,
    cmdOverride: settings.agentCmdOverrides[agent.id],
    argsOverride: resolveTuiAgentLaunchArgs(agent.id, settings.agentDefaultArgs),
    envOverride: local ? resolveTuiAgentLaunchEnv(agent.id, local.settings.agentDefaultEnv) : {},
    permission: permissions.rows.get(agent.id),
    modelDefault:
      isDetected &&
      getAgentSessionOptionLaunchCatalog(agent.id) &&
      (local || modelDefaultsSupported === 'supported') ? (
        <AgentLaunchPicker
          fixedAgent
          hideMode
          target={detectionTarget}
          value={{ agent: agent.id, overrides: settings.agentLaunchDefaults?.[agent.id] }}
          ariaLabel={translate(
            'auto.components.settings.AgentLaunchSettingsCatalog.e92a03b3ef',
            '{{value0}} default model and effort',
            { value0: agent.label }
          )}
          triggerClassName="max-w-56"
          onValueChange={({ overrides }) =>
            save({
              type: 'model-default',
              agent: agent.id,
              value: normalizeAgentLaunchDefault(overrides) ?? null
            })
          }
        />
      ) : undefined,
    onSetDefault: () =>
      setDefaultAgent(!chatDefault && settings.defaultTuiAgent === agent.id ? 'blank' : agent.id),
    onSetEnabled: (enabled) => save({ type: 'availability', agent: agent.id, enabled }),
    onSaveOverride: async (value) => {
      const changed = value !== (settings.agentCmdOverrides[agent.id] ?? '')
      await mutate({ type: 'command', agent: agent.id, value })
      // Detection probes the override, so a changed one needs a fresh inventory.
      if (changed) {
        void refresh()
      }
    },
    onSaveArgs: (value) => mutate({ type: 'arguments', agent: agent.id, value }),
    onSaveEnv: (value) => {
      if (local) {
        local.updateSettings({
          agentDefaultEnv: { ...local.settings.agentDefaultEnv, [agent.id]: value }
        })
      }
    },
    ...(!local
      ? {
          environmentNames: settings.environmentNames[agent.id] ?? [],
          environmentEditor: (
            <HostAgentEnvironmentEditor
              agent={agent.id}
              names={settings.environmentNames[agent.id] ?? []}
              mutate={mutate}
            />
          )
        }
      : {}),
    sessionSourceHome:
      local && isDetected && agent.id === 'codex'
        ? buildCodexSessionSourceHomeControl(local.settings, local.updateSettings)
        : undefined
  })
  const historySharing = settings.codexShareHistoryAcrossAccounts
  const historyLabel = translate(
    'settings.agents.codexHistorySharing.title',
    'Share Codex history across accounts'
  )
  const historyDescription =
    historySharing === undefined
      ? translate(
          'settings.agents.codexHistorySharing.updateHost',
          'Update this host to change how it shares Codex history.'
        )
      : translate(
          'settings.agents.codexHistorySharing.description',
          'Makes conversations resumable from other Codex accounts on this host. Turning it off leaves existing history in place.'
        )
  const automaticCodex = settings.codexTerminalAutoSwitch
  const automaticCodexLabel = translate(
    'settings.agents.codexTerminalAutoSwitch.title',
    'Automatically switch accounts for new Codex terminals'
  )
  const automaticCodexDescription = translate(
    'settings.agents.codexTerminalAutoSwitch.description',
    'If the selected login is out of quota, a new Codex terminal can start on another saved login. Running sessions and your selected default stay unchanged.'
  )
  return (
    <>
      <AgentDefaultSetting
        defaultAgent={preferredAgent}
        automaticAgent={
          effectiveAgent !== null && effectiveAgent === preferredAgent ? undefined : effectiveAgent
        }
        enabledDetectedAgents={detectedAgents.filter((agent) =>
          isTuiAgentEnabled(agent.id, settings.disabledTuiAgents)
        )}
        description={translate(
          'settings.agents.hostDefaults',
          'Defaults for new agents on the selected host.'
        )}
        chat={
          local
            ? {
                selected: chatDefault,
                onSelect: () => void local.updateSettings({ defaultAgentOpensChat: true })
              }
            : undefined
        }
        onSetDefault={setDefaultAgent}
      />
      <SearchableSetting
        id="codex-history-sharing"
        title={historyLabel}
        description={historyDescription}
        keywords={['Codex', 'history', 'share', 'accounts']}
      >
        <SettingsSwitchRow
          label={historyLabel}
          description={historyDescription}
          checked={historySharing === true}
          disabled={historySharing === undefined}
          onChange={() =>
            save({ type: 'codex-history-sharing', enabled: historySharing === false })
          }
        />
      </SearchableSetting>
      {automaticCodex !== undefined ? (
        <SearchableSetting
          id="codex-terminal-auto-switch"
          title={automaticCodexLabel}
          description={automaticCodexDescription}
          keywords={['Codex', 'account', 'quota', 'switch']}
        >
          <SettingsSwitchRow
            label={automaticCodexLabel}
            description={automaticCodexDescription}
            checked={automaticCodex}
            onChange={() => save({ type: 'codex-terminal-auto-switch', enabled: !automaticCodex })}
          />
        </SearchableSetting>
      ) : null}
      {renderPermissions({
        mode: permissions.globalMode,
        nonAutoMode: settings.nonAutoPermissionMode,
        majorityMode: permissions.majorityMode,
        autoAgentLabels: catalog
          .filter((agent) => agent.id in AUTO_TUI_AGENT_ARGS)
          .map((agent) => agent.label),
        onChange: (mode) => save({ type: 'permissions', mode }),
        onChangeNonAuto: (mode) => save({ type: 'permissions', mode, exceptAuto: true }),
        autoSupported
      })}
      <AgentDetectionCatalog
        detectedAgents={detectedAgents}
        undetectedAgents={undetectedAgents}
        detectionPending={detectedIds === null}
        detectionFailed={detectionFailed}
        isRefreshing={isRefreshing}
        activeServerEnvironmentId={
          detectionTarget.kind === 'runtime' ? detectionTarget.environmentId : null
        }
        activeServerName={hostName}
        onRefresh={() => {
          void refresh()
          refreshSettings?.()
        }}
        getRowProps={rowProps}
      />
    </>
  )
}
