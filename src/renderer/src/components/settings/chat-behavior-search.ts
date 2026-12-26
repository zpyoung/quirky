import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from './settings-search'
import { NATIVE_CHAT_RESUME_SETTING_SECTION_ID } from './native-chat-resume-setting-target'

export const getChatBehaviorTitle = (): string =>
  translate('components.settings.nativeChat.behaviorTitle', 'Behavior')

export const getChatBehaviorEntriesByKey = createLocalizedCatalog(() => ({
  resumeOnRestart: {
    targetSectionId: NATIVE_CHAT_RESUME_SETTING_SECTION_ID,
    title: translate(
      'auto.components.settings.ExperimentalPane.nativeChat.resumeTitle',
      'Resume working chats automatically after a restart'
    ),
    description: translate(
      'auto.components.settings.ExperimentalPane.nativeChat.resumeCopy',
      'When Quirky quits or installs an update, chats that were working are automatically resumed when Quirky is reopened.'
    ),
    keywords: [
      translate('components.settings.nativeChat.resumeSearchUpdate', 'update'),
      translate('components.settings.nativeChat.resumeSearchRelaunch', 'relaunch')
    ]
  },
  queueFollowUps: {
    targetSectionId: 'chat-queue-follow-ups',
    title: translate('components.settings.nativeChat.queueFollowUpsTitle', 'Queue follow-ups'),
    description: translate(
      'components.settings.nativeChat.queueFollowUpsCopy',
      'Messages you send while the agent is working wait as cards you can steer, edit, or delete. Messages with images send right away.'
    ),
    keywords: [
      translate('components.settings.nativeChat.queueSearchQueue', 'queue'),
      translate('components.settings.nativeChat.queueSearchSteer', 'steer')
    ]
  },
  progressObservation: {
    targetSectionId: 'chat-progress-observation',
    title: translate(
      'components.settings.nativeChat.progressObservationTitle',
      'Observe stalled Pi-Bolt work'
    ),
    description: translate(
      'components.settings.nativeChat.progressObservationCopy',
      'Pi-Bolt chats digest tool calls locally and announce possible stalls on the activity timeline. Observation only: it never steers, stops or starts the agent.'
    ),
    keywords: [
      translate('components.settings.nativeChat.progressSearchStall', 'stall'),
      translate('components.settings.nativeChat.progressSearchProgress', 'progress')
    ]
  },
  progressAdvice: {
    targetSectionId: 'chat-progress-advice',
    title: translate(
      'components.settings.nativeChat.progressAdviceTitle',
      'Advise at Pi-Bolt turn boundaries'
    ),
    description: translate(
      'components.settings.nativeChat.progressAdviceCopy',
      'After repeated nonproductive attempts, show one reversible guidance note when the turn ends. It never starts a turn or spends on a model call, and you can switch it straight back off. Off by default; needs observation above.'
    ),
    keywords: [
      translate('components.settings.nativeChat.progressSearchAdvice', 'advice'),
      translate('components.settings.nativeChat.progressSearchGuidance', 'guidance')
    ]
  },
  progressRecovery: {
    targetSectionId: 'chat-progress-recovery',
    title: translate(
      'components.settings.nativeChat.progressRecoveryTitle',
      'Bounded recovery escalation (Pi-Bolt)'
    ),
    description: translate(
      'components.settings.nativeChat.progressRecoveryCopy',
      'When progress stops, climb from advice to an alternative approach, then offer a consult, a fresh context, and a real checkpoint preview. Recovery never runs those for you: destructive steps always need your decision. Off by default; needs advice above.'
    ),
    keywords: [
      translate('components.settings.nativeChat.progressSearchRecovery', 'recovery'),
      translate('components.settings.nativeChat.progressSearchEscalate', 'escalate')
    ]
  },
  shellEnvironment: {
    targetSectionId: 'chat-shell-environment',
    title: translate(
      'auto.components.settings.ExperimentalPane.nativeChat.shellEnvTitle',
      'Use your shell environment'
    ),
    description: translate(
      'auto.components.settings.ExperimentalPane.nativeChat.shellEnvCopy',
      'Codex and Claude chats start with every variable your login shell exports, the same as a terminal. Turn off to choose which ones they get.'
    ),
    keywords: [
      translate('components.settings.nativeChat.shellEnvSearchVariables', 'environment variables'),
      translate('components.settings.nativeChat.shellEnvSearchPath', 'PATH'),
      translate('components.settings.nativeChat.shellEnvSearchProxy', 'proxy')
    ]
  }
}))

export function getChatBehaviorSearchEntries(): SettingsSearchEntry[] {
  return [{ title: getChatBehaviorTitle() }, ...Object.values(getChatBehaviorEntriesByKey())]
}
