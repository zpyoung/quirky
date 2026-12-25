import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { LoopCritic } from '../../../../shared/fork-loops/loop-agent-plan'
import { redactLoopAttemptText } from '../../../../shared/fork-loops/loop-attempt'
import { DISMISS_REASON_CHARS, type LoopFinding } from '../../../../shared/fork-loops/loop-finding'
import { TextField } from '../LoopSetupAdvancedFields'

/** Names what the critic read; one that was since removed from the settings keeps its id. */
export function criticArtifactLabel(id: string, critic: LoopCritic | undefined): string {
  const artifact = critic?.artifacts.find((candidate) => candidate.id === id)
  switch (artifact?.kind) {
    case 'diff':
      return translate('fork.loops.adaptive.rubric.source.diff', 'The changes')
    case 'test-report':
      return translate('fork.loops.adaptive.rubric.source.testReport', 'Output of the checks')
    case 'text':
    case 'screenshot':
      return artifact.path
    case undefined:
      return id
  }
}

function closedText({ state, closed, objectiveRevision }: LoopFinding, revision: number): string {
  if (closed && 'person' in closed.by) {
    return translate('fork.loops.adaptive.agents.finding.dismissed', 'Dismissed: {{reason}}', {
      reason: closed.by.reason
    })
  }
  if (closed && 'review' in closed.by) {
    return translate('fork.loops.adaptive.agents.finding.fixed', 'Fixed, says review {{n}}', {
      n: closed.by.review
    })
  }
  return state === 'open' && objectiveRevision !== revision
    ? translate('fork.loops.adaptive.agents.finding.earlierGoal', 'About an earlier goal')
    : translate('fork.loops.adaptive.agents.finding.open', 'Open')
}

function DismissForm({
  idPrefix,
  busy,
  onDismiss,
  onCancel
}: {
  idPrefix: string
  busy: boolean
  onDismiss: (reason: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const [reason, setReason] = useState('')
  const kept = reason.trim()
  const tooLong = kept.length > DISMISS_REASON_CHARS
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (!busy && kept !== '' && !tooLong) {
          onDismiss(kept)
        }
      }}
    >
      <TextField
        id={`${idPrefix}-reason`}
        rows={2}
        autoFocus
        label={translate(
          'fork.loops.adaptive.agents.finding.reason',
          'Why this should not hold the work back'
        )}
        value={reason}
        error={
          tooLong
            ? translate(
                'fork.loops.adaptive.agents.finding.reasonTooLong',
                'Use at most {{max}} characters.',
                { max: DISMISS_REASON_CHARS }
              )
            : undefined
        }
        onChange={setReason}
      />
      <div className="flex gap-2">
        <Button type="submit" size="xs" disabled={busy || kept === '' || tooLong}>
          {translate('fork.loops.adaptive.agents.finding.confirm', 'Dismiss finding')}
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
          {translate('fork.loops.rail.action.cancel', 'Cancel')}
        </Button>
      </div>
    </form>
  )
}

/** One defect the critic showed, in its own words, with the line it quoted. */
export function LoopFindingRow({
  finding,
  critic,
  revision,
  busy,
  onDismiss
}: {
  finding: LoopFinding
  critic: LoopCritic | undefined
  /** The goal's revision now. */
  revision: number
  busy: boolean
  /** Absent for a finding that holds nothing back. */
  onDismiss?: (reason: string) => void
}): React.JSX.Element {
  const id = useId()
  const [dismissing, setDismissing] = useState(false)
  const [cancelled, setCancelled] = useState(false)
  const { artifact, claim, quote, raised, requirement } = finding
  return (
    <li className="space-y-1 rounded-md border border-border p-2 text-xs">
      <p id={`${id}-claim`} className="break-words">
        {redactLoopAttemptText(claim)}
      </p>
      {requirement === '' ? null : (
        <p className="break-words text-muted-foreground">
          {translate('fork.loops.adaptive.agents.finding.requirement', 'Asked for: {{text}}', {
            text: redactLoopAttemptText(requirement) ?? ''
          })}
        </p>
      )}
      <blockquote className="border-l-2 border-border pl-2 font-mono break-words">
        {redactLoopAttemptText(quote)}
      </blockquote>
      <div className="flex items-center justify-between gap-2 text-muted-foreground">
        <span className="min-w-0 break-words">
          {[
            criticArtifactLabel(artifact, critic),
            translate('fork.loops.rail.detail.title', 'Iteration {{n}}', { n: raised.n }),
            closedText(finding, revision)
          ].join(' · ')}
        </span>
        {onDismiss && !dismissing ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            // the button that had the focus is gone
            autoFocus={cancelled}
            aria-describedby={`${id}-claim`}
            disabled={busy}
            onClick={() => setDismissing(true)}
          >
            {translate('fork.loops.adaptive.agents.finding.dismiss', 'Dismiss')}
          </Button>
        ) : null}
      </div>
      {onDismiss && dismissing ? (
        <DismissForm
          idPrefix={id}
          busy={busy}
          onDismiss={onDismiss}
          onCancel={() => {
            setCancelled(true)
            setDismissing(false)
          }}
        />
      ) : null}
    </li>
  )
}
