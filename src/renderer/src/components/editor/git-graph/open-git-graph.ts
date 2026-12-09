import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { runtimeTargetForWorkspaceOwner } from '@/lib/resolve-owner'
import { activateAndRevealWorkspace } from '@/lib/worktree-activation'
import { useAppStore } from '@/store'
import { openWorkspaceEditorItem } from '@/store/slices/editor/tabs/workspace-editor-item'
import type { OpenFile } from '@/store/slices/editor'
import type { ScmClient } from '@/runtime/runtime-scm-client'
import { basename } from '@/lib/path'
import { findFolderWorkspaceOwner } from '@/lib/folder-workspace-runtime-owner'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspace-execution-host'
import type { ExecutionHostId } from '../../../../../shared/execution-host'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../../shared/workspace-scope'
import type { Worktree } from '../../../../../shared/worktree/types'

export type GitGraphEditorView = { client: ScmClient; repositoryLabel: string }

function openGraphInWorkspace(
  workspaceId: string,
  graph: GitGraphEditorView,
  hostId?: ExecutionHostId
): void {
  const state = useAppStore.getState()
  if (
    (state.activeWorktreeId !== workspaceId ||
      (hostId && state.activeWorkspaceExecutionHostId !== hostId)) &&
    !activateAndRevealWorkspace(workspaceId, {
      executionHostId: hostId,
      providesInitialSurface: true
    })
  ) {
    return
  }
  const id = `git-graph:${JSON.stringify([workspaceId, hostId, graph.client.owner, graph.client.scope])}`
  const label = translate('scmGraph.repositoryTitle', 'Git Graph · {{repository}}', {
    repository: graph.repositoryLabel
  })
  useAppStore.setState((current) => {
    const file: OpenFile = {
      id,
      filePath: id,
      relativePath: label,
      worktreeId: workspaceId,
      language: 'plaintext',
      mode: 'git-graph',
      isDirty: false,
      readOnly: true,
      gitGraph: graph,
      runtimeEnvironmentId:
        graph.client.owner.kind === 'environment' ? graph.client.owner.environmentId : null
    }
    return {
      openFiles: current.openFiles.some((entry) => entry.id === id)
        ? current.openFiles
        : [...current.openFiles, file],
      activeFileId: id,
      activeTabType: 'editor',
      activeFileIdByWorktree: { ...current.activeFileIdByWorktree, [workspaceId]: id },
      activeTabTypeByWorktree: { ...current.activeTabTypeByWorktree, [workspaceId]: 'editor' }
    }
  })
  openWorkspaceEditorItem(useAppStore.getState(), id, workspaceId, label, 'editor')
}

export function openGitGraph(worktree: Worktree): void {
  const state = useAppStore.getState()
  const owner = runtimeTargetForWorkspaceOwner(state, {
    workspaceId: worktree.id,
    hostId: worktree.hostId
  })
  if (!owner) {
    toast.error(
      translate('scmGraph.hostUnresolved', 'Git Graph cannot resolve this workspace’s host.')
    )
    return
  }
  const lineage = state.workspaceLineageByChildKey[worktreeWorkspaceKey(worktree.id)]
  const parent =
    lineage && (!lineage.childInstanceId || lineage.childInstanceId === worktree.instanceId)
      ? parseWorkspaceKey(lineage.parentWorkspaceKey)
      : null
  const parentOwner =
    parent?.type === 'folder' ? findFolderWorkspaceOwner(state, parent.folderWorkspaceId) : null
  const folder = state.folderWorkspaces.find((entry) => entry === parentOwner && !entry.isArchived)
  const workspaceId = folder ? folderWorkspaceKey(folder.id) : worktree.id
  const hostId = folder ? getFolderWorkspaceHostId(folder, state.projectGroups) : worktree.hostId
  openGraphInWorkspace(
    workspaceId,
    { client: { owner, scope: { worktree: worktree.id } }, repositoryLabel: worktree.displayName },
    hostId
  )
}

export function openFolderGitGraph(client: ScmClient, hostId?: ExecutionHostId): void {
  if (!('folderWorkspaceId' in client.scope) || !client.scope.repositoryPath) {
    return
  }
  const { folderWorkspaceId, repositoryPath } = client.scope
  openGraphInWorkspace(
    folderWorkspaceKey(folderWorkspaceId),
    { client, repositoryLabel: basename(repositoryPath) },
    hostId
  )
}
