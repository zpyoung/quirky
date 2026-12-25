import {
  Ban,
  CheckCircle2,
  CircleDashed,
  CircleHelp,
  CircleSlash,
  ExternalLink,
  History,
  Loader2,
  XCircle,
  type LucideIcon
} from 'lucide-react'
import {
  isOpenVerificationItem,
  type VerificationChecklist,
  type VerificationItem
} from '../../../../../shared/verification-checklist'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useChatTurnEnv } from '../turn/chat-turn-env'
import { Card } from './Card'
import { checkReasonWords, checkStatusWord, correctionWords } from './verification-checklist-words'

const STATUS_ICONS: Record<VerificationItem['status'], LucideIcon> = {
  passed: CheckCircle2,
  failed: XCircle,
  pending: Loader2,
  skipped: CircleSlash,
  unavailable: CircleHelp,
  stale: History,
  canceled: Ban,
  unverified: CircleDashed
}

function Note({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <p className="text-xs text-muted-foreground">{children}</p>
}

function detailWords(item: VerificationItem): string | null {
  if (item.before === 'failed') {
    return translate(
      'components.chat.checks.failedBefore',
      'An earlier run failed before the change'
    )
  }
  if (item.before === 'not-captured') {
    return translate(
      'components.chat.checks.noFailingRun',
      'No failing run was seen before the change'
    )
  }
  return item.note ?? checkReasonWords(item.reason)
}

function ChecklistRow({ item }: { item: VerificationItem }): React.JSX.Element {
  const { markdown } = useChatTurnEnv()
  const Icon = STATUS_ICONS[item.status]
  const url = item.evidence.find((each) => each.url)?.url
  const detail = detailWords(item)
  return (
    <li
      className="flex min-w-0 items-start gap-2 py-1"
      data-check={item.id}
      data-check-status={item.status}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          'mt-0.75 size-3.5 shrink-0 text-muted-foreground',
          item.status === 'failed' && 'text-destructive',
          item.status === 'pending' && 'animate-spin motion-reduce:animate-none'
        )}
      />
      <div className="min-w-0 flex-1">
        <div>{item.title}</div>
        {detail ? <div className="text-xs text-muted-foreground">{detail}</div> : null}
      </div>
      {item.runner === 'ci' ? (
        <span className="mt-0.75 shrink-0 text-3xs text-muted-foreground">
          {translate('components.chat.checks.inCi', 'CI')}
        </span>
      ) : null}
      <span
        className={cn(
          'mt-0.5 shrink-0 text-xs',
          item.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'
        )}
      >
        {checkStatusWord(item.status)}
      </span>
      {url ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`${translate('components.chat.checks.openLog', 'Open log')}: ${item.title}`}
          onClick={() => markdown.onOpenLink(url)}
        >
          <ExternalLink className="size-3" />
        </Button>
      ) : null}
    </li>
  )
}

/** What a revision of the chat's files still needs checked. A closed-looking list never says the
 *  work may ship: whatever owns delivery decides that from the results. */
export function VerificationChecklistCard({
  checklist
}: {
  checklist: VerificationChecklist
}): React.JSX.Element {
  const { items, omitted, openCount, requirements, impact, superseded, correction } = checklist
  const total = items.length + omitted
  const summary =
    total === 0
      ? translate('components.chat.checks.none', 'Nothing left to check')
      : translate('components.chat.checks.passedOf', '{{passed}} of {{total}} passed', {
          passed: total - openCount,
          total
        })
  const label = translate('components.chat.checks.label', 'Checks')
  const ordered = [
    ...items.filter(isOpenVerificationItem),
    ...items.filter((item) => !isOpenVerificationItem(item))
  ]
  return (
    <Card
      label={label}
      ariaLabel={`${label}: ${summary}`}
      tone={!superseded && items.some(({ status }) => status === 'failed') ? 'failing' : 'neutral'}
      header={
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {superseded
            ? translate('components.chat.checks.superseded', 'Replaced by a later turn')
            : summary}
        </span>
      }
    >
      {superseded || (total === 0 && !correction) ? undefined : (
        <>
          <ul className="flex flex-col">
            {ordered.map((item) => (
              <ChecklistRow key={item.id} item={item} />
            ))}
          </ul>
          <div className="flex flex-col gap-1 pt-1 empty:hidden">
            {correction ? <Note>{correctionWords(correction)}</Note> : null}
            {omitted > 0 ? (
              <Note>
                {translate('components.chat.checks.omitted', '{{count}} more not shown', {
                  count: omitted
                })}
              </Note>
            ) : null}
            {total > 0 && impact === 'unknown' ? (
              <Note>
                {translate(
                  'components.chat.checks.impactUnknown',
                  'Quirky can’t tell what this chat changed, so every check is listed.'
                )}
              </Note>
            ) : null}
            {total === 0 ? null : requirements.coverage === 'none' ? (
              <Note>
                {translate(
                  'components.chat.checks.noRequirements',
                  'Without approved requirements, a behavior no check covers can’t show here.'
                )}
              </Note>
            ) : requirements.coverage === 'last-known' ? (
              <Note>
                {translate(
                  'components.chat.checks.lastKnownRequirements',
                  'Quirky can’t reach the approved requirements. These are the last ones it read.'
                )}
              </Note>
            ) : null}
          </div>
        </>
      )}
    </Card>
  )
}
