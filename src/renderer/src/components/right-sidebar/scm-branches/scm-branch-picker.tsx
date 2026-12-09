import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronsUpDown, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { callScm, type ScmClient } from '@/runtime/runtime-scm-client'
import { useAppStore } from '@/store'
import { runtimeTargetForWorkspaceOwner } from '@/lib/resolve-owner'
import { getConnectionIdFromState } from '@/lib/connection-owner-resolution'
import { translate } from '@/i18n/i18n'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { GitScmHead, GitScmReply } from '../../../../../shared/git-graph-types'
import { refreshGitStatusForWorktree } from '../git-status-refresh'

type BranchPickerSnapshot = Extract<GitScmReply, { kind: 'branches' }> & {
  client: ScmClient
  head: GitScmHead
}

export function ScmBranchPicker({
  client,
  label,
  onChanged,
  disabled
}: {
  client: ScmClient
  label: string
  onChanged: () => void
  disabled?: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [snapshot, setSnapshot] = useState<BranchPickerSnapshot>()
  const branches = snapshot?.client === client ? snapshot : undefined
  const [error, setError] = useState<string>()
  const [working, setWorking] = useState(false)
  const busy = useRef(false)
  useEffect(() => {
    if (!open) {
      return
    }
    const controller = new AbortController()
    void callScm(client, { kind: 'branches' }, controller.signal)
      .then((reply) => {
        if (!controller.signal.aborted && reply.kind === 'branches') {
          if (!reply.head) {
            setError(
              translate(
                'scmBranch.updateHost',
                'Update the workspace host to switch branches safely.'
              )
            )
            return
          }
          setSnapshot({ ...reply, client, head: reply.head })
        }
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      })
    return () => controller.abort()
  }, [client, open])

  const selectBranch = async (
    branch: string,
    mode: 'local' | 'remote' | 'create'
  ): Promise<void> => {
    if (disabled || busy.current || !branches) {
      return
    }
    if (mode === 'local' && branch === branches.current) {
      setOpen(false)
      return
    }
    busy.current = true
    setWorking(true)
    setError(undefined)
    try {
      await callScm(client, { kind: 'switch', branch, mode, expectedHead: branches.head })
      setOpen(false)
      onChanged()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      busy.current = false
      setWorking(false)
    }
  }

  const search = query.trim().toLowerCase()
  const newBranch = query.trim()
  const allowCreate = Boolean(newBranch && branches && !branches.local.includes(newBranch))
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!busy.current) {
          if (next) {
            setQuery('')
            setSnapshot(undefined)
            setError(undefined)
          }
          setOpen(next)
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          disabled={disabled}
          aria-label={translate('scmBranch.switch', 'Switch branch: {{branch}}', { branch: label })}
          className="min-w-0 max-w-full px-1"
          title={label}
          data-testid="source-control-head-identity"
        >
          <span className="truncate font-mono">{label}</span>
          <ChevronsUpDown className="size-3 shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0">
        <Command shouldFilter={false}>
          <CommandInput
            placeholder={translate('scmBranch.search', 'Search or enter a new branch')}
            value={query}
            onValueChange={setQuery}
            disabled={working}
          />
          <CommandList>
            {branches && (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                {branches.current
                  ? translate('scmGraph.currentBranch', 'Current branch: {{branch}}', {
                      branch: branches.current
                    })
                  : translate('scmGraph.detachedAt', 'Detached HEAD: {{revision}}', {
                      revision: branches.head.oid?.slice(0, 7) ?? ''
                    })}
              </p>
            )}
            {!branches && !error && (
              <p role="status" className="p-3 text-xs text-muted-foreground">
                {translate('scmBranch.loading', 'Loading branches…')}
              </p>
            )}
            {branches && (
              <>
                <CommandGroup heading={translate('scmBranch.local', 'Local branches')}>
                  {branches.local
                    .filter((branch) => branch.toLowerCase().includes(search))
                    .map((branch) => (
                      <CommandItem
                        key={branch}
                        value={`local:${branch}`}
                        disabled={working}
                        onSelect={() => void selectBranch(branch, 'local')}
                        className="jump-palette-item font-mono"
                      >
                        {branch}
                        {branch === branches.current && (
                          <Check
                            className="ml-auto"
                            aria-label={translate('scmBranch.current', 'Current branch')}
                          />
                        )}
                      </CommandItem>
                    ))}
                </CommandGroup>
                <CommandGroup heading={translate('scmBranch.remote', 'Remote branches')}>
                  {branches.remote
                    .filter((branch) => branch.toLowerCase().includes(search))
                    .map((branch) => (
                      <CommandItem
                        key={branch}
                        value={`remote:${branch}`}
                        disabled={working}
                        onSelect={() => void selectBranch(branch, 'remote')}
                        className="jump-palette-item font-mono"
                      >
                        {branch}
                      </CommandItem>
                    ))}
                </CommandGroup>
                {allowCreate && (
                  <CommandGroup>
                    <CommandItem
                      value={`create:${newBranch}`}
                      disabled={working}
                      onSelect={() => void selectBranch(newBranch, 'create')}
                      className="jump-palette-item"
                    >
                      <Plus />{' '}
                      <span className="truncate">
                        {translate('scmBranch.create', 'Create branch {{branch}}', {
                          branch: newBranch
                        })}
                      </span>
                    </CommandItem>
                  </CommandGroup>
                )}
                <CommandEmpty>{translate('scmBranch.empty', 'No matching branches.')}</CommandEmpty>
              </>
            )}
          </CommandList>
        </Command>
        {working && (
          <p role="status" className="px-3 py-2 text-xs text-muted-foreground">
            {translate('scmBranch.changing', 'Changing branch…')}
          </p>
        )}
        {error && (
          <p role="alert" className="border-t border-border px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}

export function WorktreeScmBranchPicker({
  worktree,
  label
}: {
  worktree: Worktree
  label: string
}): React.JSX.Element {
  const ownerKey = useAppStore((state) => {
    const owner = runtimeTargetForWorkspaceOwner(state, {
      workspaceId: worktree.id,
      hostId: worktree.hostId
    })
    return owner?.kind === 'environment'
      ? owner.environmentId
      : owner?.kind === 'local'
        ? null
        : undefined
  })
  const client = useMemo<ScmClient | null>(
    () =>
      ownerKey === undefined
        ? null
        : {
            owner:
              ownerKey === null
                ? { kind: 'local' }
                : { kind: 'environment', environmentId: ownerKey },
            scope: { worktree: worktree.id }
          },
    [ownerKey, worktree.id]
  )
  if (!client) {
    return (
      <span className="truncate font-mono text-xs" title={label}>
        {label}
      </span>
    )
  }
  return (
    <ScmBranchPicker
      client={client}
      label={label}
      onChanged={() => {
        const state = useAppStore.getState()
        void refreshGitStatusForWorktree({
          target: client.owner,
          worktreeId: worktree.id,
          worktreePath: worktree.path,
          connectionId: getConnectionIdFromState(state, worktree.id) ?? undefined,
          pushTarget: worktree.pushTarget,
          deps: state,
          request: { admissionTier: 'interactive' }
        }).catch((error: unknown) =>
          console.warn('Failed to refresh Git status after switching branches', error)
        )
      }}
    />
  )
}
