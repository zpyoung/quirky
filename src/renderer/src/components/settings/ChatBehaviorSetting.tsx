import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { useStructuredAgentSessionHostQueuesMessages } from '@/runtime/structured-agent-session-host-capability'
import { useAppStore } from '../../store'
import { Card, CardContent } from '../ui/card'
import { ChatPermissionSetting } from './ChatPermissionSetting'
import { NativeChatShellEnvironmentSetting } from './NativeChatShellEnvironmentSetting'
import { SearchableSetting } from './SearchableSetting'
import { SettingsSubsectionHeader, SettingsSwitchRow } from './SettingsFormControls'
import { getChatBehaviorEntriesByKey, getChatBehaviorTitle } from './chat-behavior-search'
import { getChatPermissionSearchEntry } from './chat-permission-search'
import { matchesSettingsSearch } from './settings-search'

// This screen edits this machine's settings, so it asks this machine's runtime; a paired host that
// predates queueing sends a follow-up right away whatever the switch says.
const STRUCTURED_CHAT_HOST: RuntimeClientTarget = { kind: 'local' }

type ChatBehaviorSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible?: boolean
}

export function ChatBehaviorSetting({
  settings,
  updateSettings,
  forceVisible = false
}: ChatBehaviorSettingProps): React.JSX.Element | null {
  const query = useAppStore((state) => state.settingsSearchQuery)
  // A host without the capability ignores the preference; the switch would do nothing.
  const hostQueuesMessages = useStructuredAgentSessionHostQueuesMessages(STRUCTURED_CHAT_HOST)
  const entries = getChatBehaviorEntriesByKey()
  const rows = [
    ...(settings.nativeChatPermissionMode !== undefined ? [getChatPermissionSearchEntry()] : []),
    entries.resumeOnRestart,
    ...(hostQueuesMessages ? [entries.queueFollowUps] : []),
    entries.progressObservation,
    entries.progressAdvice,
    entries.progressRecovery,
    entries.shellEnvironment
  ]
  if (!forceVisible && !matchesSettingsSearch(query, rows)) {
    return null
  }
  const resumeOnRestartEnabled = settings.nativeChatResumeWorkOnRestart === true
  const queueFollowUpsEnabled = settings.nativeChatQueueFollowUps !== false
  const progressObserveEnabled = settings.piBoltProgressObservation === true
  const progressAdviceEnabled = settings.piBoltProgressAdvice === true
  const progressRecoveryEnabled = settings.piBoltProgressRecovery === true
  return (
    <section id="chat-behavior" className="space-y-3">
      <SettingsSubsectionHeader title={getChatBehaviorTitle()} />
      <Card>
        <CardContent>
          <div className="divide-y divide-border/40">
            <ChatPermissionSetting
              settings={settings}
              updateSettings={updateSettings}
              forceVisible={forceVisible}
            />
            <SearchableSetting
              {...entries.resumeOnRestart}
              id={entries.resumeOnRestart.targetSectionId}
              forceVisible={forceVisible}
              className="max-w-none"
            >
              <SettingsSwitchRow
                label={entries.resumeOnRestart.title}
                description={entries.resumeOnRestart.description}
                checked={resumeOnRestartEnabled}
                ariaLabel={translate(
                  'auto.components.settings.ExperimentalPane.nativeChat.resumeToggleLabel',
                  'Toggle automatic resume after a restart'
                )}
                onChange={() =>
                  updateSettings({ nativeChatResumeWorkOnRestart: !resumeOnRestartEnabled })
                }
              />
            </SearchableSetting>
            {hostQueuesMessages ? (
              <SearchableSetting
                {...entries.queueFollowUps}
                id={entries.queueFollowUps.targetSectionId}
                forceVisible={forceVisible}
                className="max-w-none"
              >
                <SettingsSwitchRow
                  label={entries.queueFollowUps.title}
                  description={entries.queueFollowUps.description}
                  checked={queueFollowUpsEnabled}
                  ariaLabel={translate(
                    'components.settings.nativeChat.queueFollowUpsToggleLabel',
                    'Toggle queue follow-ups'
                  )}
                  onChange={() =>
                    updateSettings({ nativeChatQueueFollowUps: !queueFollowUpsEnabled })
                  }
                />
              </SearchableSetting>
            ) : null}
            <SearchableSetting
              {...entries.progressObservation}
              id={entries.progressObservation.targetSectionId}
              forceVisible={forceVisible}
              className="max-w-none"
            >
              <SettingsSwitchRow
                label={entries.progressObservation.title}
                description={entries.progressObservation.description}
                checked={progressObserveEnabled}
                ariaLabel={translate(
                  'components.settings.nativeChat.progressObservationToggleLabel',
                  'Toggle Pi-Bolt progress observation'
                )}
                onChange={() =>
                  progressObserveEnabled
                    ? updateSettings({
                        piBoltProgressObservation: false,
                        piBoltProgressAdvice: false,
                        piBoltProgressRecovery: false
                      })
                    : updateSettings({ piBoltProgressObservation: true })
                }
              />
            </SearchableSetting>
            <SearchableSetting
              {...entries.progressAdvice}
              id={entries.progressAdvice.targetSectionId}
              forceVisible={forceVisible}
              className="max-w-none"
            >
              <SettingsSwitchRow
                label={entries.progressAdvice.title}
                description={entries.progressAdvice.description}
                checked={progressAdviceEnabled}
                ariaLabel={translate(
                  'components.settings.nativeChat.progressAdviceToggleLabel',
                  'Toggle Pi-Bolt progress advice'
                )}
                onChange={() =>
                  progressAdviceEnabled
                    ? updateSettings({
                        piBoltProgressAdvice: false,
                        piBoltProgressRecovery: false
                      })
                    : updateSettings({
                        piBoltProgressObservation: true,
                        piBoltProgressAdvice: true
                      })
                }
              />
            </SearchableSetting>
            <SearchableSetting
              {...entries.progressRecovery}
              id={entries.progressRecovery.targetSectionId}
              forceVisible={forceVisible}
              className="max-w-none"
            >
              <SettingsSwitchRow
                label={entries.progressRecovery.title}
                description={entries.progressRecovery.description}
                checked={progressRecoveryEnabled}
                ariaLabel={translate(
                  'components.settings.nativeChat.progressRecoveryToggleLabel',
                  'Toggle Pi-Bolt bounded recovery escalation'
                )}
                onChange={() =>
                  progressRecoveryEnabled
                    ? updateSettings({ piBoltProgressRecovery: false })
                    : updateSettings({
                        piBoltProgressObservation: true,
                        piBoltProgressAdvice: true,
                        piBoltProgressRecovery: true
                      })
                }
              />
            </SearchableSetting>
            <SearchableSetting
              {...entries.shellEnvironment}
              id={entries.shellEnvironment.targetSectionId}
              forceVisible={forceVisible}
              className="max-w-none"
            >
              <NativeChatShellEnvironmentSetting
                settings={settings}
                updateSettings={updateSettings}
              />
            </SearchableSetting>
          </div>
        </CardContent>
      </Card>
    </section>
  )
}
