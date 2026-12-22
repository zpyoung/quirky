import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import {
  buildNativeChatProviderUpdate,
  isNativeChatProviderDisplayedOn
} from '../../../../shared/native-chat-providers'
import type { StructuredAgentId } from '../../../../shared/agent-session-provider-handle'
import { isPluginAgentId } from '../../../../shared/plugins/plugin-agent-id'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { isTuiAgentEnabled } from '../../../../shared/tui-agent-selection'
import { translate } from '@/i18n/i18n'
import { AgentIcon, getAgentCatalog, getAgentLabel } from '@/lib/agent-catalog'
import { PluginAgentIcon } from '@/lib/plugin-agent-icon'
import { chatProviderAgents, useHostStructuredAgentsVersion } from '@/lib/chat-provider-agents'
import { readHostStructuredAgents } from '@/runtime/host-structured-agents'
import { useManagedRuntimeInstall } from '@/runtime/use-managed-runtime-install'
import { useAppStore } from '../../store'
import { readNativeDetectedAgents } from '@/store/slices/local-detected-agent-store-state'
import { createAgentSettingsUpdateQueue } from './agent-availability-settings'
import { Card, CardContent } from '../ui/card'
import { ManagedRuntimeInstallRow } from '../managed-runtime/ManagedRuntimeInstallRow'
import { SearchableSetting } from './SearchableSetting'
import { SettingsSubsectionHeader, SettingsSwitch } from './SettingsFormControls'
import { getChatProvidersSearchEntry } from './chat-providers-search'
import { antigravityChatSignInRunning } from '@/runtime/antigravity-chat-sign-in-status'
import { useAntigravityChatSignIn } from './AntigravityChatSignInRow'
import {
  AntigravityProviderSignInArea,
  antigravityProviderSignInShown
} from './AntigravityProviderSignInArea'
import { getHostRuntimeLabel, getRuntimeSentenceLabel } from './accounts-pane-runtime'

type ProviderUpdateQueue = ReturnType<typeof createAgentSettingsUpdateQueue>

const providerUpdateQueues = new Map<'providers', ProviderUpdateQueue>()

function enqueueProviderUpdate(...args: Parameters<ProviderUpdateQueue>): Promise<void> {
  let queue = providerUpdateQueues.get('providers')
  if (!queue) {
    queue = createAgentSettingsUpdateQueue()
    providerUpdateQueues.set('providers', queue)
  }
  return queue(...args)
}

// The agents listed here are this computer's, so their downloaded programs are too.
const CHAT_HOST: RuntimeClientTarget = { kind: 'local' }

const BUILT_IN_CHAT_AGENTS: readonly StructuredAgentId[] = ['claude', 'codex']

function ProviderStatus({
  agent,
  installed,
  enabledInAgents
}: {
  agent: StructuredAgentId
  installed: readonly TuiAgent[] | null
  enabledInAgents: boolean
}): React.JSX.Element | null {
  if (isPluginAgentId(agent)) {
    const plugin = readHostStructuredAgents(LOCAL_EXECUTION_HOST_ID, undefined)?.find(
      (row) => row.agent === agent
    )?.plugin
    return plugin ? (
      <span>
        {translate('settings.chat.providers.fromPlugin', 'From the {{value0}} plugin', {
          value0: plugin.name
        })}
      </span>
    ) : null
  }
  if (!enabledInAgents) {
    return (
      <span>
        {translate('settings.chat.providers.agentDisabled', 'Turned off in Agent settings')}
      </span>
    )
  }
  if (installed === null) {
    return null
  }
  if (installed.some((id) => id === agent)) {
    return <span>{translate('settings.chat.providers.installed', 'Installed')}</span>
  }
  const homepageUrl = getAgentCatalog().find((entry) => entry.id === agent)?.homepageUrl
  return (
    <span>
      {translate('settings.chat.providers.notInstalled', 'Not installed')}
      {homepageUrl ? (
        <>
          {' · '}
          <a
            href={homepageUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline-offset-2 hover:underline"
          >
            {translate('settings.chat.providers.install', 'Install')}
          </a>
        </>
      ) : null}
    </span>
  )
}

/** The agent's name and status line, plus any install button, which sits beside the switch.
 *  An agent whose chats run a program Quirky downloads shows that program's install state as its
 *  status line, since its CLI's install state says nothing about whether its chats can start. */
function ProviderDetail(props: {
  agent: StructuredAgentId
  label: string
  installed: readonly TuiAgent[] | null
  enabledInAgents: boolean
}): React.JSX.Element {
  const runtime = useManagedRuntimeInstall(CHAT_HOST, props.agent, props.enabledInAgents)
  // Install and Remove wait for a running sign-in, which runs the installed server.
  const signIn = useAntigravityChatSignIn(
    props.agent === 'antigravity' && props.enabledInAgents && runtime.kind === 'active'
      ? CHAT_HOST
      : null
  )
  const summary = (line: React.ReactNode): React.JSX.Element => (
    <div className="flex min-w-0 grow basis-40 items-center gap-3">
      <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/50 bg-background/50">
        {isTuiAgent(props.agent) ? (
          <AgentIcon agent={props.agent} size={16} />
        ) : (
          <PluginAgentIcon agent={props.agent} size={16} />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium leading-none">{props.label}</div>
        <div className="mt-1 text-xs text-muted-foreground">{line}</div>
      </div>
    </div>
  )
  if (!props.enabledInAgents || runtime.kind !== 'active') {
    return summary(
      <ProviderStatus
        agent={props.agent}
        installed={props.installed}
        enabledInAgents={props.enabledInAgents}
      />
    )
  }
  return (
    <ManagedRuntimeInstallRow
      observation={runtime}
      agentLabel={props.label}
      signInRunning={antigravityChatSignInRunning(signIn.flow)}
    >
      {(line, actions) => (
        <>
          {summary(line)}
          {actions}
        </>
      )}
    </ManagedRuntimeInstallRow>
  )
}

/** Antigravity chats sign in on this computer, directly below the program they run. */
function AntigravityChatProviderSignIn(): React.JSX.Element | null {
  const runtime = useManagedRuntimeInstall(CHAT_HOST, 'antigravity', true)
  if (runtime.kind !== 'active' || !antigravityProviderSignInShown(runtime)) {
    return null
  }
  return (
    <AntigravityProviderSignInArea
      owner={CHAT_HOST}
      label={getRuntimeSentenceLabel({ runtime: 'host', label: getHostRuntimeLabel() })}
      install={runtime}
    />
  )
}

export function NativeChatProvidersSetting({
  settings,
  updateSettings,
  forceVisible = false
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  forceVisible?: boolean
}): React.JSX.Element | null {
  const entry = getChatProvidersSearchEntry()
  useHostStructuredAgentsVersion()
  const agents = chatProviderAgents(LOCAL_EXECUTION_HOST_ID, undefined)
  const detectedIds = useAppStore(readNativeDetectedAgents)
  const choices: Partial<Record<string, boolean>> = settings.nativeChatProviders ?? {}
  const visibleAgents = agents.filter(
    (agent) =>
      detectedIds !== null ||
      BUILT_IN_CHAT_AGENTS.includes(agent) ||
      isPluginAgentId(agent) ||
      choices[agent] !== undefined
  )
  return (
    <SearchableSetting
      {...entry}
      id={entry.targetSectionId}
      forceVisible={forceVisible}
      className="max-w-none space-y-3"
    >
      <SettingsSubsectionHeader title={entry.title} description={entry.description} />
      <Card>
        <CardContent>
          <div className="divide-y divide-border/40">
            {visibleAgents.map((agent) => {
              const label = getAgentLabel(agent)
              const enabledInAgents =
                !isTuiAgent(agent) || isTuiAgentEnabled(agent, settings.disabledTuiAgents)
              const on = isNativeChatProviderDisplayedOn(settings, agent, detectedIds)
              return (
                <div key={agent} className="space-y-3 py-3">
                  <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
                    <ProviderDetail
                      agent={agent}
                      label={label}
                      installed={detectedIds}
                      enabledInAgents={enabledInAgents}
                    />
                    <SettingsSwitch
                      checked={on}
                      disabled={!enabledInAgents}
                      ariaLabel={translate(
                        'settings.chat.providers.toggleLabel',
                        'Offer {{value0}} in Chat',
                        { value0: label }
                      )}
                      onChange={() => {
                        const next = !on
                        return enqueueProviderUpdate({
                          getSettings: () => useAppStore.getState().settings,
                          fallbackSettings: settings,
                          updateSettings,
                          buildUpdate: (latest) =>
                            buildNativeChatProviderUpdate(latest, agent, next)
                        })
                      }}
                    />
                  </div>
                  {/* Chats sign in on the host they run on, under the program that serves them. */}
                  {agent === 'antigravity' && enabledInAgents ? (
                    <AntigravityChatProviderSignIn />
                  ) : null}
                </div>
              )
            })}
          </div>
        </CardContent>
      </Card>
    </SearchableSetting>
  )
}
