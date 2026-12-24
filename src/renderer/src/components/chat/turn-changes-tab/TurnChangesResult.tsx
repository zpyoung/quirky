import { cn } from '@/lib/utils'
import type { TurnChangesTabView } from './turn-changes-tab-store'
import { fileOutcomeWords, outcomeCountWords, refusalWords } from './turn-changes-wording'

/** What the last revert did, file by file, or why nothing was done. */
export function TurnChangesResult({
  outcome
}: {
  outcome: NonNullable<TurnChangesTabView['outcome']>
}): React.JSX.Element {
  const { targets, reply } = outcome
  const warns = !reply.ok || reply.files.some((file) => file.state === 'left-alone')
  return (
    <div
      className={cn(
        'rounded-md border px-3 py-2 text-sm [overflow-wrap:anywhere]',
        warns
          ? 'border-status-warning-border bg-status-warning-background text-status-warning-foreground'
          : 'border-border bg-card'
      )}
    >
      {reply.ok ? (
        <>
          <p>{outcomeCountWords(targets, reply.files)}</p>
          <ul>
            {reply.files.map((file) => (
              <li key={file.path}>
                {fileOutcomeWords(
                  file,
                  targets.find((target) => target.path === file.path)
                )}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>{refusalWords(reply)}</p>
      )}
    </div>
  )
}
