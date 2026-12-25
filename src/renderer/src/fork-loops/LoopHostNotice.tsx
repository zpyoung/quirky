import { translate } from '@/i18n/i18n'
import { loopActionBlockText, type LoopHost } from './loop-host'
import { loopTimeText } from './loop-time-text'

/** Says how old the shown loop is and why its actions are off; nothing while they work. */
export function LoopHostNotice({ host }: { host: LoopHost }): React.JSX.Element | null {
  if (host.blocked === null) {
    return null
  }
  return (
    <div role="status" className="space-y-1 text-xs text-status-warning-foreground">
      {host.updatedAt === null ? null : (
        <p>
          {translate(
            'fork.loops.host.lastUpdated',
            'Last updated {{time}}. This may be out of date.',
            { time: loopTimeText(host.updatedAt) }
          )}
        </p>
      )}
      <p>{loopActionBlockText(host.blocked)}</p>
    </div>
  )
}
