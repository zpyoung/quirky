import {
  agentPickerBlankTerminalMatches,
  isAgentPickerQueryTooLarge
} from '@/lib/agent-picker-search'
import { CircleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { AgentIcon, type AgentCatalogEntry } from '@/lib/agent-catalog'
import { PluginAgentIcon } from '@/lib/plugin-agent-icon'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { useAgentCliUpdateGroup } from '@/runtime/agent-cli-update-state'
import { AgentCliUpdateRow } from '@/components/status-bar/AgentCliUpdateStatusSegment'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { PickerOptionRow, moveRadioFocus } from '@/components/chat/composer/ModelChip'
import type { AgentLaunchSettingsMutation } from '../../../../shared/agent-launch-settings'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import type { StructuredAgentId } from '../../../../shared/agent-session-provider-handle'
import { isPluginAgentId } from '../../../../shared/plugins/plugin-agent-id'
import { PluginAgentTag } from '@/components/chat/composer/PluginAgentPickerDetails'
import type { AgentSessionModelOption } from '../../../../shared/agent-session-wire'
import type { SessionOptionValue } from '../../../../shared/native-chat-session-options'
import type { PickerModeRow, EffortChangeNotice } from '../../../../shared/native-chat-picker-rules'
import type { AgentLaunchPick } from './AgentLaunchPicker'
import type { LaunchModelState } from './agent-launch-picker-models'
import {
  AgentRailTile,
  LaunchEffortAndSpeed,
  LaunchPermissionsMenu,
  LaunchPickerIcon,
  LaunchPickerSearch,
  LaunchPickerSignIn,
  launchPickerAgentLabel,
  launchPickerEngineLabel
} from './AgentLaunchPickerParts'
import { AgentLaunchModelList } from './AgentLaunchModelList'
import { translate } from '@/i18n/i18n'

type AgentLaunchPickerPaneProps = {
  fixedAgent: boolean
  allowChat: boolean
  allowBlankTerminal: boolean
  textTask: boolean
  chat: boolean
  host: {
    hostLabel: string
    engines: StructuredAgentId[]
    preferredEngine?: StructuredAgentId
    setPiBoltDefault: () => void
    disabledReason?: string
    mutate: (mutation: AgentLaunchSettingsMutation) => Promise<void>
    refreshDetection: () => Promise<TuiAgent[]>
  }
  catalogs: {
    refreshing: boolean
    load: (agent: StructuredAgentId, refresh?: boolean) => Promise<void>
  }
  target?: AgentDetectionTarget | null
  entries: AgentCatalogEntry[]
  draft: AgentLaunchPick
  presetAgent?: TuiAgent | 'blank' | null
  piBoltDefault: boolean
  agent: StructuredAgentId | null
  executionHostId: string
  unavailable: (agent: TuiAgent) => string | undefined
  rawSearch: string
  searchResults: {
    agent: StructuredAgentId
    label: string
    matches: AgentSessionModelOption[]
  }[]
  query: string
  setQuery: (query: string) => void
  status?: string
  disabledReason?: string
  usingOldHost: boolean
  changeOpen: (open: boolean) => void
  signInRequired: boolean
  openAccounts: (target: { pane: 'accounts'; repoId: null }) => void
  openSettingsPage: () => void
  modelState: LaunchModelState
  models: readonly AgentSessionModelOption[]
  current?: string
  more: boolean
  setMore: (expanded: boolean) => void
  shadowed: string[]
  notice: EffortChangeNotice | null
  permissionRows: PickerModeRow[]
  canSaveDefault: boolean
  savingDefault: boolean
  canCommit: boolean
  resetModel: () => void
  finish: () => void
  saveDefault: () => void
  manage: () => void
  select: (agent: AgentLaunchPick['agent'], engine?: StructuredAgentId) => void
  setDefaultAgent: (agent: TuiAgent | 'blank' | null) => void
  pickModel: (
    agent: StructuredAgentId,
    model: AgentSessionModelOption,
    preserveChat?: boolean
  ) => void
  selectOption: (id: string, value: SessionOptionValue | undefined) => void
}

export function AgentLaunchPickerPane({
  fixedAgent,
  allowChat,
  allowBlankTerminal,
  textTask,
  chat,
  host,
  catalogs,
  target,
  entries,
  draft,
  presetAgent,
  piBoltDefault,
  agent,
  executionHostId,
  unavailable,
  rawSearch,
  searchResults,
  query,
  setQuery,
  status,
  disabledReason,
  usingOldHost,
  changeOpen,
  signInRequired,
  openAccounts,
  openSettingsPage,
  modelState,
  models,
  current,
  more,
  setMore,
  shadowed,
  notice,
  permissionRows,
  canSaveDefault,
  savingDefault,
  canCommit,
  resetModel,
  finish,
  saveDefault,
  manage,
  select,
  setDefaultAgent,
  pickModel,
  selectOption
}: AgentLaunchPickerPaneProps): React.JSX.Element {
  const queryTooLarge = isAgentPickerQueryTooLarge(query)
  const piBolt = agent === PI_BOLT_AGENT_ID
  const chatEngines = host.engines.filter((id) => id !== PI_BOLT_AGENT_ID)
  const piBoltTile = host.engines.includes(PI_BOLT_AGENT_ID) && (
    <AgentRailTile
      label={launchPickerEngineLabel(PI_BOLT_AGENT_ID, executionHostId)}
      selected={piBolt}
      isDefault={piBoltDefault}
      dimmed={!!rawSearch && !searchResults.some((group) => group.agent === PI_BOLT_AGENT_ID)}
      onSelect={() => select('chat', PI_BOLT_AGENT_ID)}
      onSetDefault={host.setPiBoltDefault}
    >
      <PluginAgentIcon agent={PI_BOLT_AGENT_ID} executionHostId={executionHostId} size={18} />
    </AgentRailTile>
  )
  const selectedLabel = piBolt
    ? launchPickerEngineLabel(PI_BOLT_AGENT_ID, executionHostId)
    : launchPickerAgentLabel(draft.agent)
  const blankMatches = allowBlankTerminal && agentPickerBlankTerminalMatches(rawSearch)
  // A plugin's agent has no terminal launch, so a search match of its is always a chat.
  const matchUnavailable = (id: StructuredAgentId) => (isTuiAgent(id) ? unavailable(id) : undefined)
  const chooseMatch = (id: StructuredAgentId) => (isTuiAgent(id) ? select(id) : select('chat', id))
  const pickMatch = (id: StructuredAgentId, model: AgentSessionModelOption) =>
    pickModel(id, model, !isTuiAgent(id))
  const updateGroup = useAgentCliUpdateGroup(
    target?.kind === 'runtime' ? target.environmentId : null
  )
  const cliUpdate =
    target?.kind !== 'ssh' && updateGroup?.updates.find((row) => row.agent === agent)
  return (
    <div
      data-agent-launch-picker
      className="flex max-h-[min(28rem,var(--radix-popover-content-available-height,80vh))] min-h-0 overflow-hidden text-popover-foreground"
    >
      {!fixedAgent && (
        <div
          role="group"
          aria-label={translate('auto.components.agent.AgentLaunchPickerPane.25810cc495', 'Agents')}
          className="flex w-12 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r bg-muted p-2 scrollbar-sleek"
        >
          {allowChat && (chatEngines.length > 0 || !piBoltTile) && (
            <>
              <AgentRailTile
                label={translate('auto.components.agent.AgentLaunchPickerPane.afd161b57f', 'Chat')}
                selected={chat && !piBolt}
                disabled={!chatEngines.length}
                unavailable={!chatEngines.length ? 'No chat engine installed here' : undefined}
                dimmed={
                  !!rawSearch &&
                  !searchResults.some(
                    (group) => group.agent !== PI_BOLT_AGENT_ID && isPluginAgentId(group.agent)
                  )
                }
                onSelect={() => select('chat', host.preferredEngine)}
              >
                <LaunchPickerIcon agent="chat" />
              </AgentRailTile>
              <div aria-hidden className="my-1 h-px w-5 shrink-0 bg-border" />
            </>
          )}
          {piBoltTile}
          {entries.map((entry) => (
            <AgentRailTile
              key={entry.id}
              label={entry.label}
              selected={draft.agent === entry.id}
              isDefault={presetAgent === entry.id}
              unavailable={unavailable(entry.id)}
              dimmed={!!rawSearch && !searchResults.some((group) => group.agent === entry.id)}
              onSelect={() => select(entry.id)}
              onSetDefault={
                unavailable(entry.id) || target?.kind === 'ssh' || textTask
                  ? undefined
                  : () => setDefaultAgent(entry.id)
              }
            >
              <AgentIcon agent={entry.id} size={18} />
            </AgentRailTile>
          ))}
          {(allowBlankTerminal || textTask) && (
            <>
              <div aria-hidden className="my-1 h-px w-5 shrink-0 bg-border" />
              <AgentRailTile
                label={
                  textTask
                    ? translate(
                        'auto.components.agent.AgentLaunchPickerPane.85e9390a8e',
                        'Custom command'
                      )
                    : translate(
                        'auto.components.agent.AgentLaunchPickerPane.bdbc6ac215',
                        'Blank Terminal'
                      )
                }
                selected={draft.agent === (textTask ? 'custom' : null)}
                dimmed={!!rawSearch}
                isDefault={!textTask && presetAgent === 'blank'}
                onSelect={() => select(textTask ? 'custom' : null)}
              >
                <LaunchPickerIcon agent={textTask ? 'custom' : null} />
              </AgentRailTile>
            </>
          )}
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto scrollbar-sleek">
        <div className="flex min-h-9 items-center gap-2 px-3 py-2 text-sm font-medium">
          {rawSearch
            ? translate('auto.components.agent.AgentLaunchPickerPane.78c988a00a', 'Search')
            : selectedLabel}
          {chat && !piBolt && (
            <span className="ml-auto text-2xs font-normal text-muted-foreground">
              {translate(
                'auto.components.agent.AgentLaunchPickerPane.3d2958e91e',
                'Engine is fixed after the first message'
              )}
            </span>
          )}
          {!chat && agent && !fixedAgent && !textTask && (
            <span className="ml-auto text-2xs font-normal text-muted-foreground">
              {translate(
                'auto.components.agent.AgentLaunchPickerPane.ea4ddef24c',
                'Opens in a terminal'
              )}
            </span>
          )}
        </div>
        {chat && !piBolt && chatEngines.length > 0 && (
          <ToggleGroup
            type="single"
            variant="segmented"
            size="xs"
            aria-label={translate(
              'auto.components.agent.AgentLaunchPickerPane.0d009efee1',
              'Chat engine'
            )}
            value={draft.engine ?? ''}
            onValueChange={(value) => {
              const engine = chatEngines.find((id) => id === value)
              if (engine) {
                select('chat', engine)
              }
            }}
            className="mx-2 mb-1 flex-wrap"
          >
            {chatEngines.map((engine) => (
              <ToggleGroupItem key={engine} value={engine} className="flex-1 gap-1">
                {launchPickerEngineLabel(engine, executionHostId)}
                {isPluginAgentId(engine) && <PluginAgentTag />}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
        {!status && (
          <LaunchPickerSearch
            query={query}
            onQueryChange={setQuery}
            onEnter={() => {
              if (queryTooLarge) {
                return
              }
              if (!rawSearch) {
                finish()
              } else if (blankMatches) {
                select(null)
              } else {
                const match = searchResults.find((group) => !matchUnavailable(group.agent))
                if (match?.matches[0]) {
                  pickMatch(match.agent, match.matches[0])
                } else if (match) {
                  chooseMatch(match.agent)
                }
              }
            }}
            onRefresh={() => {
              if (agent) {
                void catalogs.load(agent, true)
              }
            }}
            refreshing={catalogs.refreshing}
            disabled={usingOldHost}
          />
        )}
        {queryTooLarge && (
          <p className="px-3 py-1 text-xs text-muted-foreground">
            {translate(
              'auto.components.agent.AgentLaunchPickerPane.e4ef4b1015',
              'Search queries must be 2 KB or less.'
            )}
          </p>
        )}
        {(disabledReason || host.disabledReason) && (
          <p className="px-3 py-1 text-xs text-muted-foreground">
            {disabledReason ?? host.disabledReason}
          </p>
        )}
        {!status && updateGroup && cliUpdate && (
          <ul className="border-b px-3">
            <AgentCliUpdateRow
              group={updateGroup}
              row={cliUpdate}
              onUpdated={agent && !usingOldHost ? () => void catalogs.load(agent, true) : undefined}
            />
          </ul>
        )}
        {status && isTuiAgent(agent) && (
          <div className="space-y-2 px-3 py-4 text-sm">
            <div className="flex items-center gap-2">
              <CircleAlert className="size-4 text-status-warning-foreground" />
              {status === 'Disabled'
                ? translate(
                    'auto.components.agent.AgentLaunchPickerPane.ee83440764',
                    '{{value0}} is disabled on {{value1}}.',
                    { value0: launchPickerAgentLabel(agent), value1: host.hostLabel }
                  )
                : translate(
                    'auto.components.agent.AgentLaunchPickerPane.b2cc94e7c6',
                    '{{value0}} isn’t installed on {{value1}}.',
                    { value0: launchPickerAgentLabel(agent), value1: host.hostLabel }
                  )}
            </div>
            <div className="flex flex-wrap gap-2">
              {status === 'Disabled' && target?.kind !== 'ssh' && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() =>
                    void host
                      .mutate({ type: 'availability', agent, enabled: true })
                      .catch(() =>
                        toast.error(
                          translate(
                            'auto.components.agent.AgentLaunchPickerPane.22d82363ce',
                            'Could not enable the agent.'
                          )
                        )
                      )
                  }
                >
                  {translate('auto.components.agent.AgentLaunchPickerPane.09830f1855', 'Enable ')}
                  {launchPickerAgentLabel(agent)}
                </Button>
              )}
              {status === 'Not installed' &&
                entries.find((entry) => entry.id === agent)?.homepageUrl && (
                  <Button asChild size="sm">
                    <a
                      href={entries.find((entry) => entry.id === agent)?.homepageUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {translate(
                        'auto.components.agent.AgentLaunchPickerPane.648b73b527',
                        'Install '
                      )}
                      {launchPickerAgentLabel(agent)}
                    </a>
                  </Button>
                )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  changeOpen(false)
                  manage()
                }}
              >
                {translate(
                  'auto.components.agent.AgentLaunchPickerPane.710cda1e2f',
                  'Agents settings'
                )}
              </Button>
              {status === 'Not installed' && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void host.refreshDetection()}
                >
                  {translate(
                    'auto.components.agent.AgentLaunchPickerPane.9056917252',
                    'Check again'
                  )}
                </Button>
              )}
            </div>
          </div>
        )}
        {signInRequired && !status && agent && (
          <LaunchPickerSignIn
            agent={agent}
            executionHostId={executionHostId}
            hostLabel={host.hostLabel}
            refresh={(id) => void catalogs.load(id, true)}
            openAccounts={() => {
              changeOpen(false)
              openAccounts({ pane: 'accounts', repoId: null })
              openSettingsPage()
            }}
          />
        )}
        {rawSearch && !usingOldHost && (
          <div data-launch-model-list className="max-h-56 overflow-y-auto px-1 scrollbar-sleek">
            {searchResults.length ? (
              searchResults.map(({ agent: matchAgent, label, matches }) => (
                <div
                  key={matchAgent}
                  role="radiogroup"
                  aria-label={label}
                  onKeyDown={moveRadioFocus}
                >
                  <p className="flex items-center gap-1 px-2 pt-1 text-xs font-medium text-muted-foreground">
                    {label}
                    {matchAgent !== PI_BOLT_AGENT_ID && isPluginAgentId(matchAgent) && (
                      <PluginAgentTag />
                    )}
                  </p>
                  {matches.length ? (
                    matches.map((model, index) => (
                      <PickerOptionRow
                        key={model.id}
                        label={model.label}
                        description={model.description}
                        checked={matchAgent === agent && model.id === current}
                        tabbable={index === 0}
                        disabled={!!matchUnavailable(matchAgent)}
                        onSelect={() => pickMatch(matchAgent, model)}
                      />
                    ))
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => chooseMatch(matchAgent)}
                    >
                      {translate(
                        'auto.components.agent.AgentLaunchPickerPane.d931597671',
                        'Choose '
                      )}
                      {label}
                    </Button>
                  )}
                </div>
              ))
            ) : (
              <p className="px-2 py-3 text-xs text-muted-foreground">
                {translate(
                  'auto.components.agent.AgentLaunchPickerPane.e3b987a618',
                  'No matching models or agents.'
                )}
              </p>
            )}
          </div>
        )}
        {agent && !status && !rawSearch && !queryTooLarge && (
          <>
            <AgentLaunchModelList
              state={modelState}
              models={models}
              explicitModel={draft.overrides?.model}
              textTask={textTask}
              fixedAgent={fixedAgent}
              expanded={more}
              disabled={usingOldHost || shadowed.includes('model')}
              refreshing={catalogs.refreshing}
              onExpandedChange={setMore}
              onReset={resetModel}
              onPick={(model) => pickModel(agent, model, chat)}
            />
            {shadowed.length > 0 && (
              <p className="px-3 py-1 text-xs text-muted-foreground">
                {translate(
                  'auto.components.agent.AgentLaunchPickerPane.0fa95a49f3',
                  'Some options are set by CLI arguments.'
                )}
              </p>
            )}
            <LaunchEffortAndSpeed
              state={
                shadowed.includes('effort') || shadowed.includes('model')
                  ? { ...modelState, effort: { ...modelState.effort, settable: false } }
                  : modelState
              }
              notice={notice}
              disabled={usingOldHost || shadowed.includes('model')}
              onOption={selectOption}
            />
          </>
        )}
        {draft.agent === 'custom' && (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {translate(
              'auto.components.agent.AgentLaunchPickerPane.acdbc9ce76',
              'Use your own text generation command.'
            )}
          </p>
        )}
        {draft.agent === null && allowBlankTerminal && (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {translate(
              'auto.components.agent.AgentLaunchPickerPane.1c8dbd085d',
              'Open a terminal without starting an agent.'
            )}
          </p>
        )}
        <div className="mt-auto flex min-h-10 flex-wrap items-center gap-2 border-t px-2 py-1.5">
          {!status && (
            <LaunchPermissionsMenu
              rows={permissionRows}
              onPick={(mode) => selectOption('permissionMode', mode)}
            />
          )}
          {canSaveDefault && (
            <Button
              type="button"
              size="xs"
              variant="link"
              disabled={savingDefault}
              onClick={saveDefault}
            >
              {translate('auto.components.agent.AgentLaunchPickerPane.c85ee13809', 'Save as ')}
              {selectedLabel}
              {translate('auto.components.agent.AgentLaunchPickerPane.ab87561e79', '’s default')}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            className="ml-auto"
            disabled={!canCommit || (draft.agent === null && !allowBlankTerminal && !fixedAgent)}
            onClick={finish}
          >
            {translate('auto.components.agent.AgentLaunchPickerPane.f6ba9084b0', 'Done')}
          </Button>
        </div>
      </div>
    </div>
  )
}
