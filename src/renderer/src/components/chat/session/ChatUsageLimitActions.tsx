import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { tuiAgentDisplayName } from '../../../../../shared/tui-agent-display-names'

export function ChatUsageLimitActions({
  continuation,
  target,
  blocked
}: {
  continuation: {
    agent: 'claude' | 'codex' | 'antigravity'
    busy: boolean
    continue: () => void
  } | null
  target: RuntimeClientTarget
  blocked: boolean
}) {
  const openSettingsTarget = useAppStore((state) => state.openSettingsTarget)
  const openSettingsPage = useAppStore((state) => state.openSettingsPage)
  if (!continuation) {
    return null
  }
  const { agent, busy } = continuation
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border px-3 py-2">
      <p className="basis-full text-xs text-chat-foreground-faint">
        {translate(
          'components.chat.usageLimit.accountSelection',
          'Choose a saved {{agent}} account on this host. Quirky tries it on the next idle send, including Continue.',
          { agent: tuiAgentDisplayName(agent) }
        )}
      </p>
      <Button type="button" size="xs" disabled={busy || blocked} onClick={continuation.continue}>
        {translate('components.chat.usageLimit.continue', 'Continue')}
      </Button>
      <Button
        type="button"
        size="xs"
        variant="secondary"
        onClick={() => {
          openSettingsTarget({
            pane: 'accounts',
            repoId: null,
            hostScope: target,
            sectionId: `accounts-${agent}`
          })
          openSettingsPage()
        }}
      >
        {translate('components.chat.usageLimit.openAccounts', 'Open Accounts')}
      </Button>
    </div>
  )
}
