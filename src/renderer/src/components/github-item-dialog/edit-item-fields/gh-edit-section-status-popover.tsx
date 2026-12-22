import React, { useState } from 'react'
import {
  Ban,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  CircleDot,
  Copy,
  Search
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'
import { useGitHubDuplicateIssueCandidates } from '@/components/github/github-duplicate-issue-candidates'
import {
  getTaskPageGitHubDuplicateCandidates,
  getTaskPageGitHubDuplicateTargetErrorMessage,
  validateTaskPageGitHubDuplicateTarget,
  type TaskPageGitHubCloseAction
} from '@/components/task-page-github-status-actions'
import { getStateLabel } from '@/components/github/work-item-state-presentation'
import { translate } from '@/i18n/i18n'
import { getWorkItemStateTone } from '@/components/github/work-item-state-badge'

export function GHEditSectionStatusPopover({
  item,
  localState,
  isPending,
  repositoryTitle,
  onStateChange
}: {
  item: GitHubWorkItem
  localState: GitHubWorkItem['state']
  isPending: boolean
  /** Names the repository whose issues the duplicate picker lists. */
  repositoryTitle: string
  onStateChange: (newState: 'open' | 'closed', closeAction?: TaskPageGitHubCloseAction) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [duplicatePickerOpen, setDuplicatePickerOpen] = useState(false)
  const [duplicateSearch, setDuplicateSearch] = useState('')
  const [duplicateError, setDuplicateError] = useState<string | null>(null)
  const duplicateIssueCandidates = useGitHubDuplicateIssueCandidates(item, duplicatePickerOpen)
  const filteredDuplicateCandidates = getTaskPageGitHubDuplicateCandidates(
    duplicateIssueCandidates,
    item.number,
    duplicateSearch
  )
  const searchTarget = validateTaskPageGitHubDuplicateTarget(duplicateSearch.trim(), item.number)
  const directDuplicateTarget =
    duplicateSearch.trim() &&
    searchTarget.ok &&
    !filteredDuplicateCandidates.some((candidate) => candidate.number === searchTarget.duplicateOf)
      ? searchTarget.duplicateOf
      : null

  const showDuplicatePicker = (next: boolean): void => {
    setDuplicatePickerOpen(next)
    setDuplicateSearch('')
    setDuplicateError(null)
  }
  const changeOpen = (next: boolean): void => {
    setOpen(next)
    if (!next) {
      showDuplicatePicker(false)
    }
  }
  const changeState = (next: 'open' | 'closed', closeAction?: TaskPageGitHubCloseAction): void => {
    onStateChange(next, closeAction)
    changeOpen(false)
  }
  const closeAsDuplicate = (target: number | string): void => {
    const validation = validateTaskPageGitHubDuplicateTarget(String(target), item.number)
    if (!validation.ok) {
      setDuplicateError(getTaskPageGitHubDuplicateTargetErrorMessage(validation, translate))
      return
    }
    changeState('closed', { stateReason: 'duplicate', duplicateOf: validation.duplicateOf })
  }

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={isPending}
          className={cn(
            'inline-flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[12px] font-medium transition hover:brightness-125 hover:ring-1 hover:ring-white/10 disabled:opacity-50',
            localState === 'closed'
              ? getWorkItemStateTone({ ...item, state: localState }, 'neutral')
              : 'border-border/60 bg-muted/20 text-foreground hover:bg-accent/60'
          )}
        >
          <span className="inline-flex items-center gap-1.5">
            {localState === 'closed' ? (
              <CircleDashed className="size-3.5" />
            ) : (
              <CircleDot className="size-3.5 text-status-success-foreground" />
            )}
            {getStateLabel({ ...item, state: localState })}
          </span>
          <ChevronDown className="size-3 opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        className={cn(duplicatePickerOpen ? 'w-[360px]' : 'w-56', 'p-1')}
        align="start"
      >
        {duplicatePickerOpen ? (
          <div>
            <div className="flex items-center gap-2 px-1 py-1.5">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="size-7"
                onClick={() => showDuplicatePicker(false)}
                aria-label={translate('auto.components.TaskPage.backToCloseReasons', 'Back')}
              >
                <ChevronLeft className="size-4" />
              </Button>
              <span className="min-w-0 truncate text-[12px] font-semibold">{repositoryTitle}</span>
            </div>
            <div className="relative px-1 pb-2">
              <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
              <Input
                autoFocus
                value={duplicateSearch}
                onChange={(event) => {
                  setDuplicateSearch(event.target.value)
                  setDuplicateError(null)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    closeAsDuplicate(duplicateSearch)
                  }
                }}
                placeholder={translate('auto.components.TaskPage.searchIssues', 'Search issues')}
                className="h-9 pl-8 text-[12px]"
                aria-invalid={duplicateError ? true : undefined}
              />
            </div>
            {duplicateError ? (
              <p className="px-2 pb-2 text-[11px] text-destructive">{duplicateError}</p>
            ) : null}
            <div className="scrollbar-sleek max-h-72 overflow-y-auto pr-1">
              {directDuplicateTarget ? (
                <button
                  type="button"
                  onClick={() => closeAsDuplicate(directDuplicateTarget)}
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left hover:bg-accent"
                >
                  <Copy className="size-4 text-primary" />
                  <span className="min-w-0 flex-1 text-[12px] font-medium">
                    {translate('auto.components.TaskPage.useIssueNumber', 'Use issue #{{value0}}', {
                      value0: directDuplicateTarget
                    })}
                  </span>
                </button>
              ) : null}
              {filteredDuplicateCandidates.map((candidate) => (
                <button
                  key={`${candidate.repoId}:${candidate.number}`}
                  type="button"
                  onClick={() => closeAsDuplicate(candidate.number)}
                  className="flex w-full items-start gap-2 rounded-sm px-2 py-2 text-left hover:bg-accent"
                >
                  {candidate.state === 'closed' ? (
                    <CircleDashed className="mt-0.5 size-4 shrink-0 text-primary" />
                  ) : (
                    <CircleDot className="mt-0.5 size-4 shrink-0 text-status-success-foreground" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12px] font-medium leading-snug">
                      {candidate.title}
                    </span>
                  </span>
                  <span className="shrink-0 text-[12px] text-muted-foreground">
                    #{candidate.number}
                  </span>
                </button>
              ))}
              {!directDuplicateTarget && filteredDuplicateCandidates.length === 0 ? (
                <p className="px-2 py-3 text-[12px] text-muted-foreground">
                  {translate(
                    'auto.components.TaskPage.noMatchingIssuesLoaded',
                    'No matching issues loaded.'
                  )}
                </p>
              ) : null}
            </div>
          </div>
        ) : (
          <>
            <button
              type="button"
              onClick={() => changeState('open')}
              className={cn(
                'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-[12px] hover:bg-accent',
                localState === 'open' && 'bg-accent/50'
              )}
            >
              <CircleDot className="size-4 text-muted-foreground" />
              {translate('auto.components.GitHubItemDialog.dc1ca081a8', 'Open')}
            </button>
            <button
              type="button"
              onClick={() => changeState('closed', { stateReason: 'completed' })}
              className={cn(
                'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent',
                localState === 'closed' && 'bg-accent/50'
              )}
            >
              <Check className="size-4 text-muted-foreground" />
              {translate('auto.components.TaskPage.closeAsCompleted', 'Close as completed')}
            </button>
            <button
              type="button"
              onClick={() => changeState('closed', { stateReason: 'not_planned' })}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent"
            >
              <Ban className="size-4 text-muted-foreground" />
              {translate('auto.components.TaskPage.closeAsNotPlanned', 'Close as not planned')}
            </button>
            <button
              type="button"
              onClick={() => showDuplicatePicker(true)}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent"
            >
              <Copy className="size-4 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">
                {translate('auto.components.TaskPage.closeAsDuplicate', 'Close as duplicate')}
              </span>
              <ChevronRight className="size-3.5 text-muted-foreground" />
            </button>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
