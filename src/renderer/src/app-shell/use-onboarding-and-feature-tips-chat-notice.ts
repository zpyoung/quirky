import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { useAppStore } from '../store'

export type ChatProviderUpgradeNotice = 'default-became-chat' | 'default-unchanged'

const NOTICE_TOAST_ID = 'chat-provider-upgrade-notice'

function noticeDescription(notice: ChatProviderUpgradeNotice, engine: string | undefined): string {
  if (notice === 'default-unchanged') {
    return translate(
      'app.chatProviderUpgradeNotice.defaultUnchanged',
      'Pick Chat from the New tab menu. Claude, Codex and the other agents always open in a terminal.'
    )
  }
  return engine
    ? translate(
        'app.chatProviderUpgradeNotice.becameChatOnEngine',
        'Your default agent is now Chat on {{engine}}, so new tabs still open chats. Claude, Codex and the other agents always open in a terminal.',
        { engine: structuredAgentLabel(engine) }
      )
    : translate(
        'app.chatProviderUpgradeNotice.becameChat',
        'Your default agent is now Chat, so new tabs still open chats. Claude, Codex and the other agents always open in a terminal.'
      )
}

/**
 * Shows the one-time explanation of the Chat provider change. Open settings, Got it and any
 * dismissal each record it as shown, so it never returns; closing the app first leaves it pending.
 */
export function showChatProviderUpgradeNotice(notice: ChatProviderUpgradeNotice): void {
  let recorded = false
  const recordShown = (): void => {
    if (recorded) {
      return
    }
    recorded = true
    void window.api.onboarding.markChatProviderUpgradeNoticeShown().catch(() => {})
  }
  const state = useAppStore.getState()
  toast(translate('app.chatProviderUpgradeNotice.title', 'Chat is now its own provider'), {
    id: NOTICE_TOAST_ID,
    description: noticeDescription(notice, state.settings?.newChatEngine?.agent),
    duration: Infinity,
    action: {
      label: translate('app.chatProviderUpgradeNotice.openSettings', 'Open settings'),
      onClick: () => {
        recordShown()
        const { openSettingsPage, openSettingsTarget } = useAppStore.getState()
        openSettingsTarget({ pane: 'chat', repoId: null, sectionId: 'chat-new-chat-engine' })
        openSettingsPage()
      }
    },
    cancel: {
      label: translate('app.chatProviderUpgradeNotice.gotIt', 'Got it'),
      onClick: recordShown
    },
    onDismiss: recordShown
  })
}
