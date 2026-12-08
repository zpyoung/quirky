import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import type { TuiAgent } from '../../../shared/tui-agent'

/**
 * Notice for a post-launch paste that never landed — a stalled readiness wait
 * would otherwise drop the user's text silently.
 *
 * `wasNotified()` reports whether the user already heard about it, so a
 * deferred caller can suppress a duplicate toast.
 */
export function createPasteReadinessTimeoutNotice(args: {
  worktreeId: string
  tabId: string
  agent: TuiAgent
  submitted: boolean
}): {
  onTimeout: () => void
  onAgentExited: (prompt: string) => void
  wasNotified: () => boolean
} {
  let notified = false
  return {
    wasNotified: () => notified,
    // no worktree-switch suppression: the toast's Copy action holds the only copy of the prompt
    onAgentExited: (prompt) => {
      notifyAgentExitedBeforeLaunchPrompt(prompt)
      notified = true
    },
    onTimeout: () => {
      const state = useAppStore.getState()
      const currentTab = (state.tabsByWorktree[args.worktreeId] ?? []).find(
        (tab) => tab.id === args.tabId
      )
      if (currentTab?.ptyId === null) {
        // Why: PTY never spawned = genuine launch failure; stay silent so the caller emits the sole notice.
        return
      }
      if (!currentTab || state.activeWorktreeId !== args.worktreeId) {
        // Why: user cancelled (closed tab / switched worktrees); mark notified so the deferred caller suppresses its toast too.
        notified = true
        return
      }
      toast.message(
        translate(
          'auto.lib.launch.agent.in.new.tab.a5a1f7033f',
          "Your {{value0}} wasn't sent — paste it once the agent is ready.",
          { value0: args.submitted ? 'prompt' : 'notes' }
        )
      )
      notified = true
    }
  }
}

/** A shell replaced the agent before its launch prompt was sent; the toast offers the prompt back. */
export function notifyAgentExitedBeforeLaunchPrompt(prompt: string): void {
  toast.message(
    translate(
      'auto.lib.launch.agent.in.new.tab.agentExited',
      'The agent exited before your prompt was sent.'
    ),
    {
      action: {
        label: translate('auto.lib.launch.agent.in.new.tab.copy', 'Copy'),
        onClick: () => void window.api.ui.writeClipboardText(prompt)
      }
    }
  )
}
