import { TriangleAlert } from 'lucide-react'
import type {
  CompletionClaim,
  VerificationChecklist,
  VerificationItem
} from '../../../../../shared/verification-checklist'
import { claimNeedsShowing } from '../../../../../shared/completion-claim-display'
import { translate } from '@/i18n/i18n'
import { evidenceWords, reportedWords, traceWords, warningWords } from './completion-claim-words'
import { checkStatusWord } from './verification-checklist-words'

const observedName = (): string =>
  translate('components.chat.checks.claimObserved', 'Quirky observed')
const verifiedName = (): string => translate('components.chat.checks.claimVerified', 'Verified')

function EvidenceIds({
  ids,
  name
}: {
  ids: readonly string[]
  /** Whose statement these stand for, where the lines around them don't say so. */
  name?: string
}): React.JSX.Element | null {
  return ids.length > 0 ? (
    <div className="break-all font-mono text-3xs text-muted-foreground">
      {name ? `${name}: ${ids.join(', ')}` : evidenceWords(ids)}
    </div>
  ) : null
}

/** What the finished turn said of one item, and what it lacks there. */
export function ItemClaimNotes({
  item,
  claim
}: {
  item: VerificationItem
  claim: CompletionClaim
}): React.JSX.Element | null {
  const reported = claim.reported.find((each) => each.item === item.id)
  const warning = claim.warnings.find((each) => each.item === item.id)
  if (!reported && !warning) {
    return null
  }
  return (
    <div className="flex flex-col text-xs text-muted-foreground" data-claim-warning={warning?.kind}>
      {reported ? (
        <>
          <div>{reportedWords(reported.said)}</div>
          <EvidenceIds ids={[reported.evidence]} />
        </>
      ) : null}
      {warning ? (
        <>
          <div className="text-chat-warning">{warningWords(warning.kind)}</div>
          <EvidenceIds name={observedName()} ids={warning.observed} />
          <EvidenceIds name={verifiedName()} ids={warning.verified} />
        </>
      ) : null}
    </div>
  )
}

export function ClaimWarningLine({ claim }: { claim: CompletionClaim }): React.JSX.Element | null {
  return claim.warnings.length > 0 ? (
    <p className="flex items-start gap-2 pb-1 text-xs text-chat-warning">
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0">
        {translate(
          'components.chat.checks.claimWarning',
          'The agent finished, but not everything has a current independent pass.'
        )}
      </span>
    </p>
  ) : null
}

function Statement({
  name,
  children
}: {
  name: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div>
      <dt className="text-2xs font-medium text-muted-foreground">{name}</dt>
      <dd className="text-xs text-muted-foreground">{children}</dd>
    </div>
  )
}

/** What became of the items after the turn finished. Its claim stays as it was made. */
export function ClaimUpdates({
  checklist: { items, claim }
}: {
  checklist: VerificationChecklist
}): React.JSX.Element | null {
  const titles = new Map(items.map(({ id, title }) => [id, title]))
  return claim && claim.later.length > 0 ? (
    <Statement name={translate('components.chat.checks.claimLater', 'Since then')}>
      {claim.later.map((update) => (
        <div key={`${update.item} ${update.at}`}>
          {`${titles.get(update.item) ?? update.item}: ${checkStatusWord(update.from)} → ${checkStatusWord(update.to)}`}
          <EvidenceIds ids={update.evidence} />
        </div>
      ))}
    </Statement>
  ) : null
}

/** Keeps apart what the agent said, what Quirky saw and what the check plan verified. */
export function ClaimStatements({
  checklist
}: {
  checklist: VerificationChecklist
}): React.JSX.Element | null {
  const { claim, items, omitted, openCount } = checklist
  if (!claim || !claimNeedsShowing(claim)) {
    return null
  }
  const total = items.length + omitted
  return (
    <dl className="flex flex-col gap-1.5 pt-2">
      <Statement name={translate('components.chat.checks.claimReported', 'Agent reported')}>
        {claim.reported.length > 0
          ? translate(
              'components.chat.checks.claimFinished',
              'Finished the request and reported check results.'
            )
          : translate(
              'components.chat.checks.claimUnknown',
              'Finished the request. It sent no structured report, so what it claims about each check isn’t known.'
            )}
        <EvidenceIds ids={[claim.id]} />
      </Statement>
      <Statement name={observedName()}>
        {claim.observed.length > 0 ? (
          <div>
            {translate(
              'components.chat.checks.claimOtherTests',
              'Other test commands: {{count}}. They verify none of these checks.',
              { count: claim.observed.length }
            )}
          </div>
        ) : null}
        <div>{traceWords(claim.trace.state)}</div>
        <EvidenceIds
          ids={[...claim.observed.map(({ evidence }) => evidence), ...claim.trace.evidence]}
        />
      </Statement>
      <Statement name={verifiedName()}>
        {translate(
          'components.chat.checks.claimVerifiedCount',
          '{{passed}} of {{total}} have a current independent pass.',
          { passed: total - openCount, total }
        )}
      </Statement>
      <ClaimUpdates checklist={checklist} />
    </dl>
  )
}
