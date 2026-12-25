import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { basename } from '@/lib/path'
import { runtimeTargetForWorkspaceOwner } from '@/lib/resolve-owner'
import { callScm, type ScmClient } from '@/runtime/runtime-scm-client'
import { useAppStore } from '@/store'
import { findFolderWorkspaceOwner } from '@/lib/folder-workspace-runtime-owner'
import { folderWorkspaceKey, worktreeWorkspaceKey } from '../../../../shared/workspace-scope'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspace-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { openFolderGitGraph, openGitGraph } from '../editor/git-graph/open-git-graph'
import { getAttachedWorktreesForFolderWorkspace } from './folder-workspace-attached-worktrees'
import { FolderSourceControlCard } from './folder-source-control-card'
import { FolderNotes } from './source-control/notes/folder-notes'
import { ScmOptionPicker } from './scm-branches/scm-option-picker'

type FolderRepository = {
  id: string
  client: ScmClient
  path: string
  label: string
  worktree?: Worktree
}

function FolderSourceControl({
  folder,
  hostId
}: {
  folder: FolderWorkspace
  hostId?: ExecutionHostId
}): React.JSX.Element {
  const workspaceId = folderWorkspaceKey(folder.id)
  const ownerKey = useAppStore((state) => {
    const owner = runtimeTargetForWorkspaceOwner(state, { workspaceId, hostId })
    return owner?.kind === 'environment'
      ? owner.environmentId
      : owner?.kind === 'local'
        ? null
        : undefined
  })
  const worktreesByRepo = useAppStore((state) => state.worktreesByRepo)
  const workspaceLineageByChildKey = useAppStore((state) => state.workspaceLineageByChildKey)
  const worktreeLineageById = useAppStore((state) => state.worktreeLineageById)
  const [paths, setPaths] = useState<string[]>()
  const [error, setError] = useState<string>()
  const [selectedId, setSelectedId] = useState('')
  const [revision, setRevision] = useState(0)
  const client = useMemo<ScmClient | null>(
    () =>
      ownerKey === undefined
        ? null
        : {
            owner:
              ownerKey === null
                ? { kind: 'local' }
                : { kind: 'environment', environmentId: ownerKey },
            scope: { folderWorkspaceId: folder.id }
          },
    [ownerKey, folder.id]
  )

  useEffect(() => {
    if (!client) {
      return
    }
    const controller = new AbortController()
    void callScm(client, { kind: 'repositories' }, controller.signal)
      .then((reply) => {
        if (!controller.signal.aborted && reply.kind === 'repositories') {
          setPaths(reply.paths)
          setError(undefined)
        }
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      })
    return () => controller.abort()
  }, [client, revision])

  const repositories = useMemo(() => {
    const state = useAppStore.getState()
    const { childWorktrees } = getAttachedWorktreesForFolderWorkspace({
      activeWorkspaceKey: workspaceId,
      activeWorktreeId: null,
      folderWorkspaces: [folder],
      worktreesByRepo,
      workspaceLineageByChildKey,
      worktreeLineageById
    })
    const result: FolderRepository[] = []
    const shownAttachedPaths = new Set<string>()
    for (const worktree of childWorktrees) {
      if (worktree.isBare || worktree.prunable) {
        continue
      }
      const owner = runtimeTargetForWorkspaceOwner(state, {
        workspaceId: worktree.id,
        hostId: worktree.hostId
      })
      if (!owner) {
        continue
      }
      if (
        client &&
        owner.kind === client.owner.kind &&
        (owner.kind === 'local' ||
          (client.owner.kind === 'environment' &&
            owner.environmentId === client.owner.environmentId))
      ) {
        shownAttachedPaths.add(worktree.path)
      }
      result.push({
        id: worktreeWorkspaceKey(worktree.id),
        path: worktree.path,
        label: worktree.displayName,
        worktree,
        client: { owner, scope: { worktree: worktree.id } }
      })
    }
    if (client) {
      for (const path of paths ?? []) {
        if (!shownAttachedPaths.has(path)) {
          result.push({
            id: path,
            path,
            label: basename(path) || path,
            client: {
              owner: client.owner,
              scope: { folderWorkspaceId: folder.id, repositoryPath: path }
            }
          })
        }
      }
    }
    return result
  }, [
    client,
    folder,
    paths,
    workspaceId,
    worktreesByRepo,
    worktreeLineageById,
    workspaceLineageByChildKey
  ])
  const selected = repositories.find((repository) => repository.id === selectedId)

  const detach = async (worktree: Worktree): Promise<void> => {
    const state = useAppStore.getState()
    const lineage = state.workspaceLineageByChildKey[worktreeWorkspaceKey(worktree.id)]
    if (
      lineage?.parentWorkspaceKey !== workspaceId ||
      (lineage.childInstanceId && lineage.childInstanceId !== worktree.instanceId)
    ) {
      throw new Error(
        translate(
          'scmFolder.attachmentChanged',
          'This worktree is no longer attached to the folder.'
        )
      )
    }
    await state.updateWorktreeLineage(worktree.id, { noParent: true })
  }
  const list = selected ? [selected] : repositories
  return (
    <section
      className="flex min-h-0 flex-1 flex-col bg-background"
      aria-label={translate('scmFolder.sourceControl', 'Folder Source Control')}
    >
      <div className="flex items-center justify-between gap-1 border-b border-border px-3 py-2">
        <h2 className="min-w-0 truncate text-sm font-medium">{folder.name}</h2>
        {repositories.length > 1 && (
          <ScmOptionPicker
            label={selected?.label ?? translate('scmFolder.allRepositories', 'All repositories')}
            ariaLabel={translate('scmFolder.selectRepository', 'Select repository')}
            options={[
              { value: '', label: translate('scmFolder.allRepositories', 'All repositories') },
              ...repositories.map(({ id, label, path }) => ({
                value: id,
                label: `${label} · ${path}`
              }))
            ]}
            onSelect={setSelectedId}
          />
        )}
      </div>
      <FolderNotes workspaceId={workspaceId} folderPath={folder.folderPath} />
      <div className="scrollbar-sleek min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
        {(!client || error) && (
          <div role="alert" className="space-y-1 px-1 py-2 text-xs text-destructive">
            <p>
              {error ??
                translate(
                  'scmFolder.hostUnresolved',
                  'The folder workspace host could not be resolved.'
                )}
            </p>
            {client && (
              <Button variant="outline" size="xs" onClick={() => setRevision((value) => value + 1)}>
                {translate('scmFolder.refreshRepositories', 'Refresh repositories')}
              </Button>
            )}
          </div>
        )}
        {client && !paths && !error && (
          <p role="status" className="p-2 text-xs text-muted-foreground">
            {translate('scmFolder.detection', 'Finding Git repositories…')}
          </p>
        )}
        {paths && list.length === 0 && (
          <div className="space-y-2 p-2 text-sm text-muted-foreground">
            <p>{translate('scmFolder.empty', 'No Git repositories or attached worktrees.')}</p>
            <Button variant="outline" size="xs" onClick={() => setRevision((value) => value + 1)}>
              {translate('scmFolder.refreshRepositories', 'Refresh repositories')}
            </Button>
          </div>
        )}
        {list.map(({ id, client: repositoryClient, label, path, worktree }) => (
          <FolderSourceControlCard
            key={id}
            client={repositoryClient}
            label={label}
            path={path}
            onGraph={() =>
              worktree ? openGitGraph(worktree) : openFolderGitGraph(repositoryClient, hostId)
            }
            onDetach={worktree ? () => detach(worktree) : undefined}
          />
        ))}
      </div>
    </section>
  )
}

export default function FolderSourceControlPanel({
  folderWorkspaceId
}: {
  folderWorkspaceId: string
}): React.JSX.Element {
  const hostId = useAppStore((state) => state.activeWorkspaceExecutionHostId ?? undefined)
  const folder = useAppStore((state) => {
    const owner = findFolderWorkspaceOwner(state, folderWorkspaceId, hostId)
    return state.folderWorkspaces.find((entry) => entry === owner)
  })
  return folder ? (
    <FolderSourceControl key={`${hostId ?? ''}:${folder.id}`} folder={folder} hostId={hostId} />
  ) : (
    <p className="p-3 text-sm text-muted-foreground">
      {translate('scmFolder.unavailable', 'Folder workspace unavailable.')}
    </p>
  )
}
