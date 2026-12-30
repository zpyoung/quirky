import { createContext, useContext } from 'react'
import { ChevronDown, Github, Gitlab, Link2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import {
  openProjectRepository,
  ProjectWorkspaceUnavailableError
} from '@/lib/open-project-repository'
import { resolveBrowserRouteHostConnection } from '@/lib/worktree-host-connection-phase'
import {
  isConnectedRuntimeHostState,
  runtimeHostConnectionStateForEntry
} from '@/runtime/runtime-host-connection-state'
import { useAppStore } from '@/store'
import { selectRuntimeAwareSshStatus } from '@/store/slices/runtime-environment-ssh-selectors'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  isRuntimeOwnedSshTargetId,
  normalizeHostPart,
  parseExecutionHostId,
  parseRoutableExecutionHostId
} from '../../../../../../shared/execution-host'
import {
  sanitizeRepositoryHomepages,
  type RepositoryHomepage
} from '../../../../../../shared/repository-homepages'
import { isGitRepoKind } from '../../../../../../shared/repo-kind'
import type { Repo } from '../../../../../../shared/repo-types'
import {
  handleRepoHeaderActionPointerDown,
  preventRepoHeaderActionDrag,
  stopRepoHeaderKeyboardToggle,
  stopRepoHeaderMenuEvent
} from './header-event-guards'

export const ProjectRepositoryOpener =
  createContext<(repo: Repo, url: string) => Promise<void>>(openProjectRepository)

const providerNames = {
  github: 'GitHub',
  gitlab: 'GitLab',
  bitbucket: 'Bitbucket',
  azure: 'Azure Repos',
  codeberg: 'Codeberg'
} as const

const providerMarks = {
  bitbucket: 'M1 3h22l-3 18H4zm7 6h8l-1 6H9z',
  azure: 'M1 8l5-2v12l-5-2zm5-2 11-5 6 4v14l-6 4-11-5h11V7l-6 3V6z',
  codeberg: 'M1 17a12 12 0 0 1 22 0L12 5zm11-9 8 13-5-2z'
} as const

function ProviderMark({ provider }: { provider: RepositoryHomepage['provider'] }) {
  const props = { className: 'size-3.5', 'aria-hidden': true } as const
  switch (provider) {
    case 'github':
      return <Github {...props} />
    case 'gitlab':
      return <Gitlab {...props} />
    case 'other':
      return <Link2 {...props} />
    default:
      return (
        <svg {...props} viewBox="0 0 24 24" fill="currentColor">
          <path fillRule="evenodd" d={providerMarks[provider]} />
        </svg>
      )
  }
}

function homepageAddress(url: string): string {
  const { host, pathname } = new URL(url)
  return `${host}${pathname === '/' ? '' : pathname}`
}

export function getProjectRepositoryHomepages(
  repo: Repo
): readonly RepositoryHomepage[] | undefined {
  if (!isGitRepoKind(repo)) {
    return undefined
  }
  const connectionId = normalizeHostPart(repo.connectionId)
  if (repo.connectionId != null && !connectionId) {
    return undefined
  }
  // Check explicit ownership before any permissive fallback to local or legacy SSH.
  // A runtime may legitimately name a nested SSH connection on that runtime.
  if (repo.executionHostId != null) {
    const host = parseRoutableExecutionHostId(repo.executionHostId)
    if (
      !host ||
      (connectionId &&
        (host.kind === 'local' || (host.kind === 'ssh' && host.targetId !== connectionId)))
    ) {
      return undefined
    }
  }
  const homepages = sanitizeRepositoryHomepages(repo.repositoryHomepages)
  return homepages?.length ? homepages : undefined
}

export function ProjectRepositoryButton({
  repo,
  homepages = getProjectRepositoryHomepages(repo)
}: {
  repo: Repo
  homepages?: readonly RepositoryHomepage[]
}) {
  const first = homepages?.[0]
  if (!homepages || !first) {
    return null
  }
  return <RepositoryShortcut repo={repo} first={first} homepages={homepages} />
}

function RepositoryShortcut({
  repo,
  first,
  homepages
}: {
  repo: Repo
  first: RepositoryHomepage
  homepages: readonly RepositoryHomepage[]
}) {
  useTranslation()
  const openRepository = useContext(ProjectRepositoryOpener)
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  const targetId = getRepoSshConnectionId(repo)
  const lastKnown = useAppStore((state) => {
    const environmentId = host?.kind === 'runtime' ? host.environmentId : null
    if (
      environmentId !== null &&
      !isConnectedRuntimeHostState(
        runtimeHostConnectionStateForEntry(state.runtimeStatusByEnvironmentId.get(environmentId))
      )
    ) {
      return true
    }
    if (!targetId) {
      return false
    }
    if (environmentId === null && isRuntimeOwnedSshTargetId(targetId)) {
      return resolveBrowserRouteHostConnection(state, null, targetId).phase !== 'connected'
    }
    return selectRuntimeAwareSshStatus(state, environmentId, targetId) !== 'connected'
  })
  const choose = homepages.length > 1
  const address = choose ? '' : homepageAddress(first.url)
  const action = choose
    ? translate('projectRepository.choose', 'Choose repository remote')
    : first.provider === 'other'
      ? translate('projectRepository.open', 'Open {{address}} in Quirky', { address })
      : translate('projectRepository.openProvider', 'Open {{provider}} repository: {{address}}', {
          provider: providerNames[first.provider],
          address
        })
  const label = lastKnown
    ? translate('projectRepository.lastKnown', 'Last known: {{action}}', { action })
    : action

  async function activate(url: string): Promise<void> {
    try {
      await openRepository(repo, url)
    } catch (error) {
      toast.error(
        error instanceof ProjectWorkspaceUnavailableError
          ? translate('projectRepository.noWorkspace', 'Project workspace unavailable.')
          : translate(
              'projectRepository.browserUnavailable',
              'Workspace browser unavailable. Reconnect and try again.'
            )
      )
    }
  }

  const button = (
    <Button
      type="button"
      variant="muted-field-icon"
      size="icon-xs"
      className="gap-0 focus-visible:ring-inset"
      data-repo-header-action=""
      data-remote-link=""
      aria-label={label}
      onPointerDown={handleRepoHeaderActionPointerDown}
      onDragStart={preventRepoHeaderActionDrag}
      onKeyDown={choose ? stopRepoHeaderMenuEvent : stopRepoHeaderKeyboardToggle}
      onKeyUp={stopRepoHeaderKeyboardToggle}
      onClick={(event) => {
        stopRepoHeaderMenuEvent(event)
        if (!choose) {
          void activate(first.url)
        }
      }}
    >
      {choose ? (
        <>
          <Link2 className="size-3.5" aria-hidden />
          <ChevronDown className="size-2.5" aria-hidden />
        </>
      ) : (
        <ProviderMark provider={first.provider} />
      )}
    </Button>
  )
  const tooltip = (
    <Tooltip>
      <TooltipTrigger asChild>
        {choose ? <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger> : button}
      </TooltipTrigger>
      <TooltipContent sideOffset={4} className="max-w-80 wrap-anywhere text-left">
        {label}
      </TooltipContent>
    </Tooltip>
  )
  return choose ? (
    <DropdownMenu>
      {tooltip}
      <DropdownMenuContent
        align="start"
        onClick={stopRepoHeaderMenuEvent}
        onPointerDown={handleRepoHeaderActionPointerDown}
        onDragStart={preventRepoHeaderActionDrag}
        onKeyDown={stopRepoHeaderMenuEvent}
        onKeyUp={stopRepoHeaderMenuEvent}
      >
        {homepages.map((homepage) => (
          <DropdownMenuItem key={homepage.url} onSelect={() => void activate(homepage.url)}>
            <ProviderMark provider={homepage.provider} />
            <span className="max-w-64 wrap-anywhere">
              {homepage.remoteName} · {homepageAddress(homepage.url)}
              {homepage.provider === 'other' ? null : (
                <span className="sr-only"> ({providerNames[homepage.provider]})</span>
              )}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    tooltip
  )
}
