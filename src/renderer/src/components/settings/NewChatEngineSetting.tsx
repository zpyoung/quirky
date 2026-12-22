import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { isNativeChatProviderDisplayedOn } from '../../../../shared/native-chat-providers'
import { structuredAgentSessionSeedCatalog } from '../../../../shared/structured-agent-session-seed-catalog'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { isTuiAgentEnabled } from '../../../../shared/tui-agent-selection'
import { translate } from '@/i18n/i18n'
import { chatProviderAgents, useHostStructuredAgentsVersion } from '@/lib/chat-provider-agents'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { readHostModelCatalogSnapshot } from '@/runtime/host-model-catalog-snapshots'
import { readNativeDetectedAgents } from '@/store/slices/local-detected-agent-store-state'
import { useAppStore } from '../../store'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { SearchableSetting } from './SearchableSetting'
import { SettingsRow } from './SettingsFormControls'
import { getNewChatEngineSearchEntry } from './chat-new-chat-engine-search'

const LOCAL_HOST: RuntimeClientTarget = { kind: 'local' }
const AUTOMATIC_ENGINE = '__automatic-engine__'
const PROVIDER_DEFAULT_MODEL = '__provider-default-model__'

type ModelChoice = { id: string; label: string }

function engineModelChoices(engine: string, savedModel: string | undefined): ModelChoice[] {
  const snapshot = readHostModelCatalogSnapshot(LOCAL_HOST, engine, {
    newLaunch: false,
    seedsModel: false
  })
  const listed =
    snapshot && snapshot.origin !== 'unknown'
      ? snapshot.models
      : structuredAgentSessionSeedCatalog(engine).models
  const choices = listed.map((model) => ({ id: model.id, label: model.label }))
  return savedModel && !choices.some((choice) => choice.id === savedModel)
    ? [...choices, { id: savedModel, label: savedModel }]
    : choices
}

/** The engine and model a new chat opens with; each chat can still change both before its first send. */
export function NewChatEngineSetting({
  settings,
  updateSettings,
  forceVisible = false
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  forceVisible?: boolean
}): React.JSX.Element | null {
  const entry = getNewChatEngineSearchEntry()
  useHostStructuredAgentsVersion()
  const detectedIds = useAppStore(readNativeDetectedAgents)
  const saved = settings.newChatEngine
  const engines: string[] = chatProviderAgents(LOCAL_EXECUTION_HOST_ID, undefined).filter(
    (agent) =>
      (!isTuiAgent(agent) || isTuiAgentEnabled(agent, settings.disabledTuiAgents)) &&
      isNativeChatProviderDisplayedOn(settings, agent, detectedIds)
  )
  if (saved && !engines.includes(saved.agent)) {
    engines.push(saved.agent)
  }
  const models = saved ? engineModelChoices(saved.agent, saved.model) : []
  return (
    <SearchableSetting
      {...entry}
      id={entry.targetSectionId}
      forceVisible={forceVisible}
      className="max-w-none"
    >
      <SettingsRow
        settingKey="newChatEngine"
        label={entry.title}
        description={entry.description}
        control={
          <div className="flex items-center gap-2">
            <Select
              value={saved?.agent ?? AUTOMATIC_ENGINE}
              onValueChange={(value) =>
                updateSettings({
                  newChatEngine: value === AUTOMATIC_ENGINE ? undefined : { agent: value }
                })
              }
            >
              <SelectTrigger
                size="sm"
                className="w-36"
                aria-label={translate(
                  'settings.chat.newChatEngine.engineLabel',
                  'Engine for new chats'
                )}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={AUTOMATIC_ENGINE}>
                  {translate('settings.chat.newChatEngine.automatic', 'Automatic')}
                </SelectItem>
                {engines.map((engine) => (
                  <SelectItem key={engine} value={engine}>
                    {structuredAgentLabel(engine)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {saved ? (
              <Select
                value={saved.model ?? PROVIDER_DEFAULT_MODEL}
                onValueChange={(value) =>
                  updateSettings({
                    newChatEngine: {
                      agent: saved.agent,
                      ...(value === PROVIDER_DEFAULT_MODEL ? {} : { model: value })
                    }
                  })
                }
              >
                <SelectTrigger
                  size="sm"
                  className="w-44"
                  aria-label={translate(
                    'settings.chat.newChatEngine.modelLabel',
                    'Model for new chats'
                  )}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={PROVIDER_DEFAULT_MODEL}>
                    {translate('settings.chat.newChatEngine.providerDefault', 'Default model')}
                  </SelectItem>
                  {models.map((model) => (
                    <SelectItem key={model.id} value={model.id}>
                      {model.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>
        }
      />
    </SearchableSetting>
  )
}
