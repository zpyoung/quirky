import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { IssuesPageData } from '@/store/slices/ui/ui-slice-contract-issues-page'
import { IssuesWorkspace } from './IssuesWorkspace'
import { projectIssuesPageData } from './issues-targets'
import { useIssuesDefaultTarget } from './use-issues-default-target'

function IssuesProjectChooser(): React.JSX.Element {
  const repos = useAppStore((state) => state.repos)
  const openIssuesPage = useAppStore((state) => state.openIssuesPage)
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-2 p-8">
      <h1 className="text-base font-semibold">
        {translate('issues.chooser.title', 'Pick a project')}
      </h1>
      <p className="text-sm text-muted-foreground">
        {translate(
          'issues.chooser.body',
          'Open a workspace, or choose a project to see its issues.'
        )}
      </p>
      <ul className="flex flex-col">
        {repos.map((repo) => (
          <li key={repo.id}>
            <button
              type="button"
              onClick={() => openIssuesPage(projectIssuesPageData(repo))}
              className="flex h-8 w-full items-center rounded-md px-2 text-left text-[13px] hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
            >
              {repo.displayName}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Issues for the page's target; with none set, the active worktree's project. */
export default function IssuesPage({
  target,
  environmentId,
  title
}: IssuesPageData): React.JSX.Element {
  const fallback = useIssuesDefaultTarget()
  const resolved = target ? { target, environmentId, title } : fallback
  if (!resolved?.target) {
    return <IssuesProjectChooser />
  }
  return (
    <IssuesWorkspace
      target={resolved.target}
      environmentId={resolved.environmentId}
      title={resolved.title ?? translate('issues.page.title', 'Issues')}
    />
  )
}
