import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import CommentMarkdown from '@/components/sidebar/CommentMarkdown'
import { ShortcutKeyCombo } from '@/components/ShortcutKeyCombo'
import {
  ISSUE_PRIORITIES,
  type IssueCancelReason,
  type IssuePriority,
  type IssueTriageItem
} from '../../../../shared/issues/issue-types'
import {
  formatIssueAge,
  issueActorLabel,
  issuePriorityLabel,
  issueStatusLabel
} from './issue-display'
import { IssueCancelReasonItems } from './IssueCancelReasonItems'
import { openIssueLocation } from './issue-workspace-navigation'

const TRIAGE_CANCEL_REASONS: readonly IssueCancelReason[] = [
  'wont_do',
  'already_fixed',
  'cannot_reproduce'
]
const MS_PER_DAY = 86_400_000

export type TriageMenu = 'priority' | 'duplicate' | 'cancel'

type IssueTriageCardProps = {
  item: IssueTriageItem
  disabled: boolean
  openMenu: TriageMenu | null
  onOpenMenuChange: (menu: TriageMenu | null) => void
  onAccept: () => void
  onSetPriority: (priority: IssuePriority) => void
  onMarkDuplicate: (otherId: string) => void
  onCancel: (reason: IssueCancelReason) => void
}

function DuplicatePicker({
  item,
  onPick
}: {
  item: IssueTriageItem
  onPick: (otherId: string) => void
}): React.JSX.Element {
  const [typed, setTyped] = useState('')
  const trimmed = typed.trim()
  return (
    <div className="flex flex-col gap-2">
      {item.duplicateHint.length > 0 ? (
        <ul className="flex flex-col">
          {item.duplicateHint.map((hint) => (
            <li key={hint.id}>
              <button
                type="button"
                onClick={() => onPick(hint.id)}
                className="flex w-full items-baseline gap-2 rounded-md px-2 py-1 text-left text-[13px] hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
              >
                <span className="font-mono text-xs text-muted-foreground">{hint.id}</span>
                <span className="min-w-0 flex-1 truncate">{hint.title}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="flex items-center gap-1"
        onSubmit={(event) => {
          event.preventDefault()
          if (trimmed) {
            onPick(trimmed)
          }
        }}
      >
        <Input
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder={translate('issues.triage.duplicateIdPlaceholder', 'Issue ID, e.g. QRK-7')}
          aria-label={translate('issues.triage.duplicateIdLabel', 'Duplicate of issue ID')}
          className="h-7 flex-1"
        />
        <Button type="submit" size="xs" disabled={!trimmed}>
          {translate('issues.triage.markDuplicate', 'Mark duplicate')}
        </Button>
      </form>
    </div>
  )
}

/** The issue currently up for a call, with its duplicate hint and the four triage actions. */
export function IssueTriageCard({
  item,
  disabled,
  openMenu,
  onOpenMenuChange,
  onAccept,
  onSetPriority,
  onMarkDuplicate,
  onCancel
}: IssueTriageCardProps): React.JSX.Element {
  const { issue } = item
  const worktreeName = useAppStore((state) => {
    const id = issue.filedBy.kind === 'human' ? undefined : issue.filedBy.worktreeId
    return id ? state.getKnownWorktreeById(id)?.displayName : undefined
  })
  const [now] = useState(() => Date.now())
  const staleDays = Math.max(1, Math.floor((now - issue.lastTouchedAt) / MS_PER_DAY))
  const hint = item.duplicateHint[0]

  return (
    <article
      aria-label={issue.id}
      className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-6 scrollbar-sleek"
    >
      {item.stale ? (
        <span className="w-fit rounded-full border border-status-warning-border bg-status-warning-background px-2 text-xs text-status-warning-foreground">
          {translate('issues.triage.staleTag', 'Stale · untouched {{count}} days in Backlog', {
            count: staleDays
          })}
        </span>
      ) : (
        <span className="text-xs text-muted-foreground">
          {worktreeName
            ? translate('issues.triage.filedByIn', 'Filed by {{who}} in {{name}} · {{age}}', {
                who: issueActorLabel(issue.filedBy),
                name: worktreeName,
                age: formatIssueAge(issue.createdAt)
              })
            : translate('issues.triage.filedBy', 'Filed by {{who}} · {{age}}', {
                who: issueActorLabel(issue.filedBy),
                age: formatIssueAge(issue.createdAt)
              })}
        </span>
      )}
      <h2 className="text-lg font-semibold">
        <span className="mr-2 font-mono text-xs font-normal text-muted-foreground">{issue.id}</span>
        {issue.title}
      </h2>
      {issue.description ? <CommentMarkdown content={issue.description} variant="compact" /> : null}
      {issue.location ? (
        <button
          type="button"
          onClick={() => openIssueLocation(issue)}
          className="w-fit break-all rounded-md border border-border px-2 py-0.5 text-left font-mono text-xs text-primary hover:underline"
        >
          {issue.location.path}
          {issue.location.line ? `:${issue.location.line}` : ''}
        </button>
      ) : null}
      {hint ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-card p-2 text-[13px]">
          <span>
            {translate('issues.triage.looksLike', 'Looks like {{id}} “{{title}}” ({{status}}).', {
              id: hint.id,
              title: hint.title,
              status: issueStatusLabel(hint.status)
            })}{' '}
            {hint.status === 'done'
              ? translate('issues.triage.possibleRegression', 'Possible regression.')
              : null}
          </span>
          <Button
            variant="ghost"
            size="xs"
            disabled={disabled}
            onClick={() => onMarkDuplicate(hint.id)}
          >
            {translate('issues.triage.markDuplicate', 'Mark duplicate')}
          </Button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button disabled={disabled} onClick={onAccept}>
          <ShortcutKeyCombo keys={['A']} />
          {item.stale
            ? translate('issues.triage.keep', 'Keep')
            : translate('issues.triage.accept', 'Accept')}
        </Button>
        <DropdownMenu
          open={openMenu === 'priority'}
          onOpenChange={(open) => onOpenMenuChange(open ? 'priority' : null)}
        >
          <DropdownMenuTrigger asChild>
            <Button variant="outline" disabled={disabled}>
              <ShortcutKeyCombo keys={['P']} />
              {translate('issues.triage.priority', 'Priority')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup
              value={issue.priority}
              onValueChange={(value) => {
                const priority = ISSUE_PRIORITIES.find((candidate) => candidate === value)
                if (priority) {
                  onSetPriority(priority)
                }
              }}
            >
              {ISSUE_PRIORITIES.map((priority) => (
                <DropdownMenuRadioItem key={priority} value={priority}>
                  {issuePriorityLabel(priority)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Popover
          open={openMenu === 'duplicate'}
          onOpenChange={(open) => onOpenMenuChange(open ? 'duplicate' : null)}
        >
          <PopoverTrigger asChild>
            <Button variant="outline" disabled={disabled}>
              <ShortcutKeyCombo keys={['D']} />
              {translate('issues.triage.duplicate', 'Duplicate')}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72">
            <DuplicatePicker item={item} onPick={onMarkDuplicate} />
          </PopoverContent>
        </Popover>
        <DropdownMenu
          open={openMenu === 'cancel'}
          onOpenChange={(open) => onOpenMenuChange(open ? 'cancel' : null)}
        >
          <DropdownMenuTrigger asChild>
            <Button variant="outline" disabled={disabled}>
              <ShortcutKeyCombo keys={['C']} />
              {translate('issues.triage.cancel', 'Cancel…')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <IssueCancelReasonItems reasons={TRIAGE_CANCEL_REASONS} onPick={onCancel} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </article>
  )
}
