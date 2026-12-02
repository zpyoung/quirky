import { useEffect, useMemo, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import { issuesClientTarget } from '@/store/slices/issues'
import {
  issuesRelate,
  issuesUndo,
  issuesUpdate,
  type IssueTarget
} from '@/runtime/runtime-issues-client'
import type {
  IssueCancelReason,
  IssuePriority,
  IssueTriageItem
} from '../../../../shared/issues/issue-types'
import { IssuePriorityIcon, IssueStatusIcon } from './issue-display'
import { IssueChangedByAgents } from './IssueChangedByAgents'
import { IssueTriageCard, type TriageMenu } from './IssueTriageCard'
import { useIssueTriage } from './use-issue-triage'

function queueOrder(items: readonly IssueTriageItem[]): IssueTriageItem[] {
  return [...items.filter((item) => !item.stale), ...items.filter((item) => item.stale)]
}

function isTypingTarget(target: EventTarget): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
  )
}

type IssueTriageInboxProps = {
  targetKey: string
  target: IssueTarget
  environmentId: string | undefined
  revision: number
  readOnly: boolean
  onOpenIssue: (issueId: string) => void
}

/** Triage queue with one issue up at a time; single-key actions work while the inbox has focus. */
export function IssueTriageInbox({
  targetKey,
  target,
  environmentId,
  revision,
  readOnly,
  onOpenIssue
}: IssueTriageInboxProps): React.JSX.Element {
  const refreshIssuesTarget = useAppStore((state) => state.refreshIssuesTarget)
  const { triage, error: loadError, refresh } = useIssueTriage(target, environmentId, revision)
  const rootRef = useRef<HTMLDivElement>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [resolved, setResolved] = useState<ReadonlySet<string>>(new Set())
  const [undone, setUndone] = useState<ReadonlySet<string>>(new Set())
  const [openMenu, setOpenMenu] = useState<TriageMenu | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [reviewingChanges, setReviewingChanges] = useState(false)

  const loaded = triage !== null
  useEffect(() => {
    if (loaded) {
      rootRef.current?.focus()
    }
  }, [loaded])

  useEffect(() => {
    if (!triage) {
      return
    }
    const present = new Set(triage.items.map((item) => item.issue.id))
    setResolved((current) => {
      const kept = [...current].filter((id) => present.has(id))
      return kept.length === current.size ? current : new Set(kept)
    })
  }, [triage])

  const queue = useMemo(
    () => queueOrder(triage?.items ?? []).filter((item) => !resolved.has(item.issue.id)),
    [triage, resolved]
  )
  const currentIndex = Math.max(
    0,
    queue.findIndex((item) => item.issue.id === selectedId)
  )
  const current = queue[currentIndex] ?? null
  const changes = (triage?.changedByAgents ?? []).filter(({ activity }) => !undone.has(activity.id))
  const disabled = readOnly || busy

  const run = async (
    work: (client: ReturnType<typeof issuesClientTarget>) => Promise<unknown>,
    options: { leavesQueue: boolean }
  ): Promise<void> => {
    if (busy) {
      return
    }
    const leaving = current
    setBusy(true)
    setActionError(null)
    setOpenMenu(null)
    try {
      await work(issuesClientTarget(environmentId))
      if (options.leavesQueue && leaving) {
        const next = queue[currentIndex + 1] ?? queue[currentIndex - 1] ?? null
        setResolved((previous) => new Set(previous).add(leaving.issue.id))
        setSelectedId(next?.issue.id ?? null)
      }
      void refreshIssuesTarget(targetKey)
      refresh()
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const accept = (): void => {
    if (!current) {
      return
    }
    const { issue, stale } = current
    void run(
      (client) =>
        issuesUpdate(
          client,
          stale ? { id: issue.id, target, keep: true } : { id: issue.id, target, status: 'backlog' }
        ),
      { leavesQueue: true }
    )
  }
  const setPriority = (priority: IssuePriority): void => {
    if (current) {
      void run((client) => issuesUpdate(client, { id: current.issue.id, target, priority }), {
        leavesQueue: false
      })
    }
  }
  const markDuplicate = (otherId: string): void => {
    if (current) {
      void run(
        (client) =>
          issuesRelate(client, {
            id: current.issue.id,
            target,
            relation: 'duplicate_of',
            otherId
          }),
        { leavesQueue: true }
      )
    }
  }
  const cancel = (cancelReason: IssueCancelReason): void => {
    if (current) {
      void run(
        (client) =>
          issuesUpdate(client, {
            id: current.issue.id,
            target,
            status: 'canceled',
            cancelReason
          }),
        { leavesQueue: true }
      )
    }
  }
  const undo = (activityId: string): void => {
    void run(
      async (client) => {
        await issuesUndo(client, { activityId })
        setUndone((previous) => new Set(previous).add(activityId))
      },
      { leavesQueue: false }
    )
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const { target: eventTarget, currentTarget } = event
    if (
      !(eventTarget instanceof Node) ||
      !currentTarget.contains(eventTarget) ||
      isTypingTarget(eventTarget) ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      const next = queue[Math.min(queue.length - 1, Math.max(0, currentIndex + step))]
      setSelectedId(next?.issue.id ?? null)
      return
    }
    if (!current || disabled) {
      return
    }
    const key = event.key.toLowerCase()
    if (key === 'a') {
      event.preventDefault()
      accept()
    } else if (key === 'p') {
      event.preventDefault()
      setOpenMenu('priority')
    } else if (key === 'd') {
      event.preventDefault()
      setOpenMenu('duplicate')
    } else if (key === 'c') {
      event.preventDefault()
      setOpenMenu('cancel')
    }
  }

  if (!triage) {
    return (
      <p className="p-6 text-sm text-muted-foreground">
        {loadError ?? translate('issues.triage.loading', 'Loading triage…')}
      </p>
    )
  }

  const changesSection = (
    <IssueChangedByAgents
      changes={changes}
      disabled={disabled}
      onUndo={undo}
      onOpenIssue={onOpenIssue}
    />
  )

  if (queue.length === 0) {
    return (
      <div
        ref={rootRef}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto outline-none scrollbar-sleek"
      >
        <div className="mx-auto flex max-w-md flex-col items-center gap-3 p-8 text-center">
          <h2 className="text-base font-semibold">
            {translate('issues.triage.clearTitle', 'Triage is clear')}
          </h2>
          <p className="text-sm text-muted-foreground">
            {changes.length > 0
              ? translate(
                  'issues.triage.clearBodyChanges',
                  'Nothing waiting. Agents changed {{count}} issues since you last looked.',
                  { count: changes.length }
                )
              : translate('issues.triage.clearBody', 'Nothing waiting.')}
          </p>
          {changes.length > 0 && !reviewingChanges ? (
            <Button variant="outline" onClick={() => setReviewingChanges(true)}>
              {translate('issues.triage.reviewChanges', 'Review agent changes')}
            </Button>
          ) : null}
        </div>
        {reviewingChanges ? <div className="mx-auto w-full max-w-xl">{changesSection}</div> : null}
        {actionError ? (
          <p role="alert" className="px-6 text-xs text-destructive">
            {actionError}
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className="flex min-h-0 flex-1 outline-none"
    >
      <div className="flex w-80 shrink-0 flex-col overflow-y-auto border-r border-border scrollbar-sleek">
        <h2 className="px-3 pt-3 pb-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {translate('issues.triage.queueHeading', 'Needs a call · {{count}}', {
            count: queue.length
          })}
        </h2>
        <ul className="flex flex-col">
          {queue.map((item) => (
            <li key={item.issue.id}>
              <button
                type="button"
                aria-current={item.issue.id === current?.issue.id ? 'true' : undefined}
                onClick={() => setSelectedId(item.issue.id)}
                className={cn(
                  'flex h-8 w-full items-center gap-2 px-3 text-left text-[13px] outline-none hover:bg-accent focus-visible:bg-accent',
                  item.issue.id === current?.issue.id && 'bg-accent'
                )}
              >
                {item.stale ? (
                  <IssueStatusIcon status="backlog" />
                ) : (
                  <IssuePriorityIcon priority={item.issue.priority} />
                )}
                <span className="font-mono text-xs text-muted-foreground">{item.issue.id}</span>
                <span className="min-w-0 flex-1 truncate">{item.issue.title}</span>
                {item.stale ? (
                  <span className="shrink-0 text-2xs text-muted-foreground">
                    {translate('issues.triage.staleBadge', 'stale')}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
        {changesSection}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {current ? (
          <IssueTriageCard
            key={current.issue.uid}
            item={current}
            disabled={disabled}
            openMenu={openMenu}
            onOpenMenuChange={setOpenMenu}
            onAccept={accept}
            onSetPriority={setPriority}
            onMarkDuplicate={markDuplicate}
            onCancel={cancel}
          />
        ) : null}
        {actionError ? (
          <p role="alert" className="border-t border-border px-6 py-2 text-xs text-destructive">
            {actionError}
          </p>
        ) : null}
      </div>
    </div>
  )
}
