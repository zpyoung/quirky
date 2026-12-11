import { useAppStore } from '@/store'
import { activateAiVaultStructuredSession } from '@/lib/activate-ai-vault-structured-session'
import { activateWorktreeFromSidebar } from '@/lib/sidebar-worktree-activation'
import { activateStructuredAgentSessionById } from '@/lib/structured-agent-session-tab-activation'
import { readBotHomeChat, selectBot, type BotsPanelView } from './use-bots-state'

/** Opens a bot: its Home panel on the right, and its Home chat as a tab once it has one. */
export function openBot(
  botId: string,
  view: BotsPanelView = { kind: 'home' },
  preferredSessionId?: string
): void {
  selectBot(botId, view)
  const store = useAppStore.getState()
  store.setRightSidebarOpen(true)
  store.setRightSidebarTab('bots')
  void readBotHomeChat(botId)
    .then(({ worktreeId, sessionId }) => {
      if (preferredSessionId !== undefined && preferredSessionId !== sessionId) {
        void activateAiVaultStructuredSession({
          structuredSession: { workspaceId: worktreeId, sessionId: preferredSessionId }
        })
        return
      }
      void activateWorktreeFromSidebar(worktreeId)
      activateStructuredAgentSessionById({ worktreeId, sessionId })
    })
    .catch(() => {
      // the Home chat is still starting; the panel opens on its own
    })
}

/** Opens the Bots panel without a bot, for a new bot or a draft. */
export function openBotsPanel(view: BotsPanelView): void {
  selectBot(null, view)
  const store = useAppStore.getState()
  store.setRightSidebarOpen(true)
  store.setRightSidebarTab('bots')
}

/** A bot's initials mark, since bots have no uploaded pictures. */
export function botInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  const letters = words.length > 1 ? `${words[0][0]}${words[1][0]}` : name.trim().slice(0, 2)
  return letters.toUpperCase()
}
