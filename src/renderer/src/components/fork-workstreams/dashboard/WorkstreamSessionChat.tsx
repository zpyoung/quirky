import { ChatSession } from '@/components/chat/session/ChatSession'
import { Button } from '@/components/ui/button'
import { selectLiaisonState } from '@/fork-workstreams/workstream-selectors'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { LiaisonOffNotice } from './LiaisonOffNotice'
import { useLiaisonEnable } from './use-liaison-enable'
import { useWorkstreamSessionTab } from './use-workstream-session-tab'

export type WorkstreamSessionRole = 'liaison' | 'orchestrator'

function LiaisonDownStrip({ workstreamId }: { workstreamId: string }): React.JSX.Element {
  const { pending, enable } = useLiaisonEnable(workstreamId, 'restart')
  return (
    <div
      role="status"
      data-testid="liaison-chat-down"
      className="flex items-center gap-2 border-b border-border px-4 py-2 text-sm"
    >
      <span className="flex-1 text-muted-foreground">
        {translate('components.fork-workstreams.dashboard.chatDown', 'The liaison isn’t running.')}
      </span>
      <Button type="button" size="sm" disabled={pending} onClick={enable}>
        {translate('components.fork-workstreams.dashboard.restartLiaison', 'Restart liaison')}
      </Button>
    </div>
  )
}

/**
 * The full chat of one of the workstream's own sessions, shown in the dashboard switcher because
 * those sessions no longer have a tab in the home workspace. The orchestrator's composer hint and
 * restart notices come from `ChatSession`; the liaison's off and stopped states are drawn here.
 */
export function WorkstreamSessionChat({
  workstream,
  sessionId,
  role
}: {
  workstream: Workstream
  sessionId: string | null
  role: WorkstreamSessionRole
}): React.JSX.Element {
  const liaisonState = useAppStore((state) => selectLiaisonState(state, workstream.id))
  const { tab, target, agent } = useWorkstreamSessionTab(workstream, sessionId)

  if (role === 'liaison' && liaisonState === 'disabled') {
    return <LiaisonOffNotice workstreamId={workstream.id} />
  }
  const dimmed = role === 'liaison' && liaisonState === 'stopped'

  return (
    <div
      className="flex min-h-96 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground"
      data-testid={`${role}-chat-card`}
    >
      {dimmed ? <LiaisonDownStrip workstreamId={workstream.id} /> : null}
      <div className={cn('relative flex min-h-0 flex-1', dimmed && 'opacity-60')}>
        {tab && target && agent && sessionId ? (
          <ChatSession
            key={sessionId}
            tabId={tab.id}
            groupId={tab.groupId}
            sessionId={sessionId}
            target={target}
            agent={agent}
            isVisible
            isFocusedGroup
          />
        ) : (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            {role === 'liaison'
              ? translate(
                  'components.fork-workstreams.dashboard.chatStarting',
                  'The liaison is starting…'
                )
              : translate(
                  'components.fork-workstreams.dashboard.chatStartingOrchestrator',
                  'The orchestrator is starting…'
                )}
          </p>
        )}
      </div>
    </div>
  )
}
