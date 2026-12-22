import { useState } from 'react'
import { ArrowLeft, ShieldAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { avatarFloorBadgeText } from '../avatar/blocks/avatar-item-labels'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
import { rejectNeedsReason } from './NeedsYouAnswerControls'
import { useNeedsYouAnswer, type RowOutcome } from './needs-you-outcome'
import { needsYouItemTitle, needsYouOriginPath } from './needs-you-presentation'

const NO_OPTIONS: never[] = []

function DetailSection({
  heading,
  children
}: {
  heading: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
        {heading}
      </dt>
      <dd className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

/**
 * The trust surface for an irreversible or scope-changing item: what the requester wrote, the
 * details, and the consequence, in front of an affirmative button that names the action. Rejecting
 * asks for a reason the source reads. Opened in place of the list, never as an inline approve.
 */
export function NeedsYouFloorDetail({
  entry,
  onBack,
  onOutcome
}: {
  entry: NeedsYouEntry
  onBack: () => void
  onOutcome: (outcome: RowOutcome) => void
}): React.JSX.Element {
  const { item } = entry
  const action = useNeedsYouAnswer(entry, (outcome) => {
    onOutcome(outcome)
    onBack()
  })
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState('')
  const trimmed = reason.trim()
  const path = needsYouOriginPath(entry)
  const title = needsYouItemTitle(item)
  const options = item.answerOptions ?? NO_OPTIONS
  const approves = item.answerShape === 'approve-reject'
  const approveLabel = options.find((option) => option.id === 'approve')?.label ?? title
  const canReject = approves
  const writesAnswer = !approves && options.length === 0
  const [written, setWritten] = useState('')
  return (
    <div data-needs-you-floor-detail="" className="flex flex-col gap-2 pb-3">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="mt-2 ml-2 self-start"
        onClick={onBack}
      >
        <ArrowLeft aria-hidden="true" />
        {translate('components.needsYou.floor.back', 'All items')}
      </Button>
      <SecuritySurface>
        <section className="mx-3 flex flex-col overflow-hidden rounded-lg border border-border bg-background">
          <header className="flex items-start gap-2.5 p-3">
            <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
            <div className="min-w-0">
              <p className="truncate text-xs text-muted-foreground" title={path.full}>
                {path.full}
              </p>
              <h4 className="text-sm leading-snug font-semibold [overflow-wrap:anywhere]">
                {title}
              </h4>
            </div>
          </header>
          <dl className="flex flex-col gap-2.5 px-3 pb-3">
            {item.floor === null ? null : (
              <DetailSection heading={translate('components.needsYou.floor.why', 'Why it asks')}>
                {avatarFloorBadgeText(item.floor)}
              </DetailSection>
            )}
            <DetailSection
              heading={translate('components.needsYou.floor.requester', 'What it wrote')}
            >
              {item.originalText}
            </DetailSection>
            {item.context ? (
              <DetailSection
                heading={translate('components.needsYou.floor.details', 'Evidence and consequence')}
              >
                {item.context}
              </DetailSection>
            ) : null}
          </dl>
          <footer className="flex flex-col gap-2 border-t border-border bg-sidebar p-3">
            {writesAnswer ? (
              <div className="flex flex-col gap-1.5">
                <Textarea
                  value={written}
                  rows={3}
                  disabled={action.pending}
                  aria-label={translate('components.needsYou.note', 'Add a note')}
                  placeholder={translate('components.needsYou.notePlaceholder', 'Add a note')}
                  onChange={(event) => setWritten(event.target.value)}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  className="self-start"
                  disabled={action.pending || written.trim() === ''}
                  onClick={() => action.send({ text: written.trim() }, written.trim())}
                >
                  {translate('components.needsYou.sendAnswer', 'Send answer')}
                </Button>
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              {approves ? (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={action.pending}
                  onClick={() => action.send({ optionId: 'approve' }, approveLabel)}
                >
                  {approveLabel}
                </Button>
              ) : (
                options.map((option) => (
                  <Button
                    key={option.id}
                    type="button"
                    size="sm"
                    variant={option.recommended === true ? 'destructive' : 'secondary'}
                    disabled={action.pending}
                    onClick={() => action.send({ optionId: option.id }, option.label)}
                  >
                    {option.label}
                  </Button>
                ))
              )}
              {canReject ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={action.pending}
                  onClick={() => setRejecting(true)}
                >
                  {translate('components.needsYou.rejectEllipsis', 'Reject…')}
                </Button>
              ) : null}
            </div>
            {rejecting ? (
              <div className="flex flex-col gap-1.5">
                <Textarea
                  value={reason}
                  rows={3}
                  disabled={action.pending}
                  aria-label={translate('components.needsYou.rejectReason', 'Why not?')}
                  placeholder={translate(
                    'components.needsYou.rejectReasonPlaceholder',
                    'Why not? The source reads this.'
                  )}
                  onChange={(event) => setReason(event.target.value)}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="self-start"
                  disabled={action.pending || (rejectNeedsReason(item) && trimmed === '')}
                  onClick={() =>
                    action.send(
                      { optionId: 'reject', ...(trimmed === '' ? {} : { text: trimmed }) },
                      translate('components.needsYou.rejected', 'Rejected')
                    )
                  }
                >
                  {translate('components.needsYou.sendRejection', 'Send rejection')}
                </Button>
              </div>
            ) : null}
            {action.error === null ? null : (
              <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
                {action.error}
              </p>
            )}
          </footer>
        </section>
      </SecuritySurface>
    </div>
  )
}
