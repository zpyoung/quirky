import { GitCommitHorizontal } from 'lucide-react'
import { toast } from 'sonner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { getRuntimeGitCommitCompare } from '@/runtime/runtime-git-diff-client'
import { useFocusedLineBlame } from '../editor/blame/focused-line-blame'
import {
  formatBlameCommitDetails,
  formatLineBlameSummary
} from '../editor/blame/git-blame-presentation'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from './status-bar-context-menu-policy'

export function GitBlameStatusSegment({
  iconOnly
}: {
  iconOnly: boolean
}): React.JSX.Element | null {
  const blame = useFocusedLineBlame()
  const visible = useAppStore(
    (state) =>
      state.statusBarItems.includes('git-blame') &&
      state.activeTabType === 'editor' &&
      state.activeFileId === blame?.fileId
  )
  const worktreeId = useAppStore((state) =>
    state.activeWorktreeId === blame?.git?.worktreeId ? state.activeWorktreeId : null
  )
  if (!visible || !blame?.line) {
    return null
  }
  const { line, git, fileId } = blame
  const summary = formatLineBlameSummary(line)
  const commit = line.kind === 'commit' ? line.commit : null
  const details = commit && formatBlameCommitDetails(commit)
  const openCommit =
    commit && git && worktreeId
      ? async (): Promise<void> => {
          const failure = translate(
            'editor.gitBlame.openCommitFailed',
            'Failed to load commit diff'
          )
          try {
            const result = await getRuntimeGitCommitCompare(git, commit.oid)
            if (result.summary.status !== 'ready') {
              throw new Error(result.summary.errorMessage ?? failure)
            }
            const state = useAppStore.getState()
            if (state.activeTabType === 'editor' && state.activeFileId === fileId) {
              state.openCommitAllDiffs(
                worktreeId,
                git.worktreePath,
                result.summary,
                result.entries,
                commit.summary
              )
            }
          } catch (error) {
            toast.error(error instanceof Error ? error.message : failure)
          }
        }
      : null

  const content = (
    <>
      <GitCommitHorizontal className="size-3 shrink-0" />
      <span className={iconOnly ? 'sr-only' : 'max-w-48 truncate'}>{summary}</span>
    </>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {openCommit ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
            onClick={() => void openCommit()}
            className="h-auto gap-1 px-1 py-0.5 text-2xs text-muted-foreground"
            aria-label={translate('editor.gitBlame.openCommit', 'Open commit: {{summary}}', {
              summary
            })}
          >
            {content}
          </Button>
        ) : (
          <span className="inline-flex items-center gap-1 px-1 text-2xs text-muted-foreground">
            {content}
          </span>
        )}
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6} className="max-w-80">
        {details ? (
          <div className="flex flex-col gap-0.5">
            <span className="font-medium">{details.author}</span>
            <span>
              {details.date} · <span className="font-mono">{details.shortOid}</span>
            </span>
            <span>{details.summary}</span>
          </div>
        ) : (
          summary
        )}
      </TooltipContent>
    </Tooltip>
  )
}
