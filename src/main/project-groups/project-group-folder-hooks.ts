import { createHash } from 'node:crypto'
import { isRepoOnCatalogHost } from '../../shared/execution-host'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project-group-types'
import type { RemoveWorktreeResult } from '../../shared/worktree/create-types'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import {
  createFolderSetupRunner,
  removeFolderWorkspaceSetupRunner,
  runCapturedFolderArchive
} from '../folder-workspace-hooks'
import type { WorktreeTerminalProvisioningArgs } from '../runtime/runtime-worktree-terminal-provisioning'

export type FolderSetupProvision = (
  args: WorktreeTerminalProvisioningArgs
) => Promise<{ setupSpawned: boolean; setupTerminalHandle: string | null }>
export async function startProjectGroupFolderSetup(
  group: ProjectGroup,
  workspace: FolderWorkspace,
  connectionId: string | null,
  provision: FolderSetupProvision
): Promise<void> {
  const command = group.folderScripts?.setup.trim()
  if (
    !command ||
    connectionId !== null ||
    !isRepoOnCatalogHost(group) ||
    !isRepoOnCatalogHost(workspace)
  ) {
    return
  }
  const id = folderWorkspaceKey(workspace.id)
  try {
    const setup = await createFolderSetupRunner(
      group.parentPath ?? workspace.folderPath,
      {
        id,
        name: workspace.name,
        path: workspace.folderPath,
        portBlock: workspace.portBlock
      },
      command
    )
    const started = await provision({
      worktreeSelector: `id:${id}`,
      worktreeId: id,
      worktreePath: workspace.folderPath,
      setup,
      hasStartupTerminal: false,
      setupOnly: true,
      setupCommandPlatform: 'posix',
      surfaceOwner: false
    })
    if (!started.setupSpawned) {
      await removeFolderWorkspaceSetupRunner(id)
      console.warn('[folder-workspace] Group setup could not start:', workspace.id)
    }
  } catch (error) {
    await removeFolderWorkspaceSetupRunner(id)
    console.warn('[folder-workspace] Group setup could not start:', error)
  }
}

export async function archiveProjectGroupFolderWorkspace(
  group: ProjectGroup | undefined,
  workspace: FolderWorkspace,
  connectionId: string | null | undefined,
  options: {
    approvedArchiveHash?: string
    runHooks?: boolean
    allowFailedArchiveHook?: boolean
    requireArchiveApproval?: boolean
  }
): Promise<RemoveWorktreeResult> {
  const command = group?.folderScripts?.archive.trim()
  if (
    options.requireArchiveApproval &&
    (!command ||
      options.approvedArchiveHash !== createHash('sha256').update(command).digest('hex') ||
      connectionId !== null ||
      !group ||
      !isRepoOnCatalogHost(group) ||
      !isRepoOnCatalogHost(workspace))
  ) {
    throw new Error(
      'The folder archive hook or its host changed. Review it before removing the workspace.'
    )
  }
  if (!command || !group) {
    return {}
  }
  if (connectionId !== null || !isRepoOnCatalogHost(group) || !isRepoOnCatalogHost(workspace)) {
    return { archiveHookSkipped: { reason: 'skipped' } }
  }
  const approved =
    options.runHooks ||
    options.approvedArchiveHash === createHash('sha256').update(command).digest('hex')
  if (!approved) {
    return { archiveHookSkipped: { reason: 'skipped' } }
  }
  return runCapturedFolderArchive(
    group.parentPath ?? workspace.folderPath,
    {
      id: folderWorkspaceKey(workspace.id),
      name: workspace.name,
      path: workspace.folderPath,
      portBlock: workspace.portBlock
    },
    command,
    options.allowFailedArchiveHook
  )
}
