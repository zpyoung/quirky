import { useMemo, useState, type JSX } from 'react'
import { ChevronRight, EyeOff } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { getExecutionHostLabel, getRepoExecutionHostId } from '../../../../shared/execution-host'
import { isRepoHidden } from '../../../../shared/hidden-projects'
import type { Repo } from '../../../../shared/repo-types'

export async function setProjectHidden(repo: Repo, hidden: boolean): Promise<void> {
  const changed = await useAppStore
    .getState()
    .updateRepo(
      repo.id,
      { hiddenAt: hidden ? Date.now() : null },
      { hostId: getRepoExecutionHostId(repo) }
    )
  if (!changed) {
    toast.error(
      translate(
        'auto.components.sidebar.WorktreeList.projectVisibilityFailed',
        'Could not change project visibility. Check the host connection and version.'
      )
    )
  }
}

export function HiddenProjectsSection({ repos }: { repos: readonly Repo[] }): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const hidden = useMemo(() => repos.filter(isRepoHidden), [repos])
  if (hidden.length === 0) {
    return null
  }
  return (
    <section className="shrink-0 border-t border-sidebar-border px-2 py-1">
      <Button
        type="button"
        size="xs"
        variant="ghost"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight className={open ? 'rotate-90' : undefined} />
        {translate('auto.components.sidebar.WorktreeList.hiddenProjects', 'Hidden projects')} (
        {hidden.length})
      </Button>
      {open ? (
        <ul className="max-h-40 overflow-y-auto scrollbar-sleek">
          {hidden.map((repo) => {
            const hostId = getRepoExecutionHostId(repo)
            return (
              <li
                key={`${hostId}:${repo.id}`}
                className="flex items-center gap-2 px-2 py-1 text-xs"
              >
                <EyeOff className="size-3 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate" title={repo.path}>
                  {repo.displayName}{' '}
                  <span className="text-muted-foreground">{getExecutionHostLabel(hostId)}</span>
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => void setProjectHidden(repo, false)}
                >
                  {translate('auto.components.sidebar.WorktreeList.showProject', 'Show project')}
                </Button>
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}
