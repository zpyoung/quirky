import { useId, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { RequirementResults } from '../../../../shared/behavior-review/behavior-review'
import {
  observedRunLines,
  requirementLines
} from '../../../../shared/behavior-review/requirement-text'
import { requirementWords } from './requirement-gap-words'

/** What the verifier says about the approved requirements beside a comparison, closed until asked for. */
export function RequirementGapLines({
  results
}: {
  results: RequirementResults
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const linesId = useId()
  const { findings, observed } = results
  const hasList = Boolean(findings ?? observed)
  const [hadList, setHadList] = useState(hasList)
  if (hasList && !hadList) {
    setHadList(true)
  }
  const words = requirementWords()
  const lines = [
    ...requirementLines(results, words),
    ...(observed ? observedRunLines(observed, words) : [])
  ]
  const status = hasList ? null : <p className="text-xs text-muted-foreground">{lines.join(' ')}</p>
  // A disclosure that was there stays while its results are read again, with its focus.
  if (!hasList && !hadList) {
    return <>{status}</>
  }
  const count = findings ? findings.changed.length + findings.changedOmitted : 0
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={linesId}
        onClick={() => setOpen((shown) => !shown)}
        className="flex min-w-0 items-center gap-2 self-start rounded-md text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
            open && 'rotate-90'
          )}
          aria-hidden="true"
        />
        <span className="font-medium">
          {count > 0
            ? translate(
                'components.behaviorReview.requirements.titleNear',
                'Requirements near these changes: {{count}}',
                { count }
              )
            : translate('components.behaviorReview.requirements.title', 'Requirements')}
        </span>
      </button>
      {status}
      <div id={linesId} className="flex min-w-0 flex-col empty:hidden">
        {open &&
          hasList &&
          lines.map((line) => (
            <p key={line} className="py-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {line}
            </p>
          ))}
      </div>
    </div>
  )
}
