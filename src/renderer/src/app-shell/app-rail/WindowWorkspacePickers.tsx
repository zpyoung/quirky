import { useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Check, ChevronsUpDown, Folder, GitFork, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useAppStore } from '@/store'
import { useActiveRepo, useActiveWorktree, useAllWorktrees } from '@/store/selectors'
import { activateAndRevealWorkspace } from '@/lib/worktree-activation'
import { translate } from '@/i18n/i18n'
import { getRepoExecutionHostId } from '../../../../shared/execution-host'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspace-execution-host'
import { folderWorkspaceKey, parseWorkspaceKey } from '../../../../shared/workspace-scope'
import type { Worktree } from '../../../../shared/worktree/types'

function selectWorktree(worktree: Worktree): void {
  activateAndRevealWorkspace(worktree.id, { executionHostId: worktree.hostId })
}

function WindowPicker({
  label,
  value,
  icon,
  children
}: {
  label: string
  value: string | undefined
  icon: ReactNode
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="xs" className="min-w-0 shrink" aria-label={label}>
          {icon}
          <span className="max-w-36 truncate @max-[40rem]/rail-window:sr-only">
            {value ?? label}
          </span>
          <ChevronsUpDown className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0" data-window-picker="">
        {open ? (
          <Command>
            <CommandInput aria-label={label} placeholder={label} />
            <CommandList>
              <CommandEmpty>{translate('appRail.noMatches', 'No matches')}</CommandEmpty>
              {children(() => setOpen(false))}
            </CommandList>
          </Command>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

function Projects({ onClose }: { onClose: () => void }) {
  const { repos, activeRepoId, activeWorkspaceExecutionHostId } = useAppStore(
    useShallow((state) => ({
      repos: state.repos,
      activeRepoId: state.activeRepoId,
      activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId
    }))
  )
  const worktrees = useAllWorktrees()
  return (
    <>
      {repos.map((repo) => {
        const hostId = getRepoExecutionHostId(repo)
        const candidates = worktrees.filter(
          (worktree) =>
            worktree.repoId === repo.id &&
            (!worktree.hostId || worktree.hostId === hostId) &&
            !worktree.isArchived &&
            !worktree.isBare
        )
        const target = candidates.find((worktree) => worktree.isMainWorktree) ?? candidates[0]
        const selected =
          repo.id === activeRepoId &&
          (!activeWorkspaceExecutionHostId || hostId === activeWorkspaceExecutionHostId)
        return (
          <CommandItem
            key={`${hostId}:${repo.id}`}
            value={`${hostId}:${repo.id}`}
            keywords={[repo.displayName, repo.path]}
            disabled={!target}
            onSelect={() => {
              if (target) {
                onClose()
                selectWorktree(target)
              }
            }}
          >
            <Folder /> <span className="min-w-0 flex-1 truncate">{repo.displayName}</span>{' '}
            {selected ? <Check /> : null}
          </CommandItem>
        )
      })}
      <CommandItem
        value="add-project"
        keywords={[translate('auto.components.sidebar.SidebarHeader.addProject', 'Add project')]}
        onSelect={() => {
          onClose()
          useAppStore.getState().openModal('add-repo')
        }}
      >
        <Plus />
        {translate('auto.components.sidebar.SidebarHeader.addProject', 'Add project')}
      </CommandItem>
    </>
  )
}

function Workspaces({ onClose }: { onClose: () => void }) {
  const { activeRepoId, activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore(
    useShallow((state) => ({
      activeRepoId: state.activeRepoId,
      activeWorktreeId: state.activeWorktreeId,
      activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId
    }))
  )
  const worktrees = useAllWorktrees()
  const folderWorkspaces = useAppStore((state) => state.folderWorkspaces)
  const projectGroups = useAppStore((state) => state.projectGroups)
  return (
    <>
      {worktrees.map((worktree) => {
        if (
          worktree.isBare ||
          worktree.isArchived ||
          (activeRepoId && worktree.repoId !== activeRepoId)
        ) {
          return null
        }
        const key = `${worktree.hostId ?? ''}:${worktree.id}`
        const selected =
          worktree.id === activeWorktreeId &&
          (!worktree.hostId || worktree.hostId === activeWorkspaceExecutionHostId)
        return (
          <CommandItem
            key={key}
            value={key}
            keywords={[worktree.displayName, worktree.branch]}
            onSelect={() => {
              onClose()
              selectWorktree(worktree)
            }}
          >
            <GitFork />
            <span className="min-w-0 flex-1 truncate">{worktree.displayName}</span>
            {selected ? <Check /> : null}
          </CommandItem>
        )
      })}
      {folderWorkspaces.map((folder) => {
        const key = folderWorkspaceKey(folder.id)
        const host = getFolderWorkspaceHostId(folder, projectGroups)
        return (
          <CommandItem
            key={`${host}:${key}`}
            value={`${host}:${key}`}
            keywords={[folder.name]}
            onSelect={() => {
              onClose()
              activateAndRevealWorkspace(key, { executionHostId: host })
            }}
          >
            <Folder />
            <span className="min-w-0 flex-1 truncate">{folder.name}</span>
            {activeWorktreeId === key && activeWorkspaceExecutionHostId === host ? <Check /> : null}
          </CommandItem>
        )
      })}
    </>
  )
}

export function WindowWorkspacePickers() {
  const activeRepo = useActiveRepo()
  const worktree = useActiveWorktree()
  const workspaceRepo = useAppStore((state) => {
    if (!activeRepo && worktree) {
      const hostId = state.activeWorkspaceExecutionHostId ?? worktree.hostId
      return state.repos.find(
        (repo) =>
          repo.id === worktree.repoId && (!hostId || hostId === getRepoExecutionHostId(repo))
      )
    }
    return undefined
  })
  const activeFolderName = useAppStore((state) => {
    const active = parseWorkspaceKey(state.activeWorktreeId ?? '')
    return active?.type === 'folder'
      ? state.folderWorkspaces.find((folder) => folder.id === active.folderWorkspaceId)?.name
      : undefined
  })
  return (
    <>
      <WindowPicker
        label={translate('appRail.chooseProject', 'Switch project')}
        value={(activeRepo ?? workspaceRepo)?.displayName}
        icon={<Folder />}
      >
        {(close) => <Projects onClose={close} />}
      </WindowPicker>
      <WindowPicker
        label={translate('appRail.chooseWorktree', 'Switch worktree')}
        value={worktree?.displayName ?? activeFolderName}
        icon={<GitFork />}
      >
        {(close) => <Workspaces onClose={close} />}
      </WindowPicker>
    </>
  )
}
