import { z } from 'zod'
import type { PluginHostListEntry } from '../../../preload/api-types'
import { parseExecutionHostId, type ExecutionHostId } from '../../../shared/execution-host'
import {
  findIndexedRepoOwnerForHost,
  findIndexedFolderWorkspaceOwner,
  findIndexedWorktreeOwnerForHost
} from './worktree-runtime-owner-index'
import { getFolderWorkspaceHostId } from '../../../shared/folder-workspace-execution-host'
import { projectScope } from '../../../shared/plugins/project-catalog'
import { getProjectIdentityKey } from '../../../shared/project-host-setup-projection'
import { folderWorkspaceKey, parseWorkspaceKey } from '../../../shared/workspace-scope'
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import type { AppState } from '@/store/types'

const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[^\0\r\n]+$/)
const resource = z.strictObject({
  projectKey: projectScope,
  resourceId: text(256),
  title: text(256).trim().min(1),
  description: text(512).optional(),
  badge: text(32).optional(),
  workspaceKey: text(4096)
    .refine((key) => parseWorkspaceKey(key) !== null)
    .optional(),
  homePath: text(4096).optional(),
  hostId: text(4096).default('local')
})
const response = z.object({ sidebarItems: z.array(z.unknown()).max(500) })

type Slot = NonNullable<PluginHostListEntry['slots']>[number]
export type PluginSidebarItem = z.infer<typeof resource> & {
  key: string
  pluginKey: string
  generation: string
  slotId: string
  panelId: string
  hostId: ExecutionHostId
}
export type SidebarSection = {
  key: string
  pluginName: string
  slot: Slot
  items: PluginSidebarItem[]
}

export function sidebarSection(
  plugin: Pick<PluginHostListEntry, 'pluginKey' | 'name' | 'generation' | 'projectScopes'>,
  slot: Slot,
  result: unknown
): SidebarSection | undefined {
  const parsed = response.safeParse(result)
  if (!parsed.success || !plugin.generation || !slot.panel || !slot.sidebar) {
    return
  }
  const key = `${plugin.pluginKey}/${slot.id}`
  const items: PluginSidebarItem[] = []
  const seen = new Set<string>()
  for (const value of parsed.data.sidebarItems) {
    const row = resource.safeParse(value)
    if (!row.success || !plugin.projectScopes?.includes(row.data.projectKey)) {
      continue
    }
    const { workspaceKey, homePath, projectKey, resourceId } = row.data
    const host = parseExecutionHostId(row.data.hostId)
    const kind = workspaceKey
      ? parseWorkspaceKey(workspaceKey)?.type
      : homePath
        ? 'folder'
        : undefined
    if (!host || (kind && slot.when !== 'workspace' && slot.when !== kind)) {
      continue
    }
    const itemKey = JSON.stringify([key, projectKey, resourceId])
    if (seen.has(itemKey)) {
      return
    }
    seen.add(itemKey)
    items.push({
      ...row.data,
      key: itemKey,
      hostId: host.id,
      pluginKey: plugin.pluginKey,
      generation: plugin.generation,
      slotId: slot.id,
      panelId: slot.panel
    })
  }
  return { key, pluginName: plugin.name, slot, items }
}

type Catalog = Pick<AppState, 'folderWorkspaces' | 'projectGroups' | 'repos' | 'worktreesByRepo'>

function boundWorkspace(item: PluginSidebarItem, catalog: Catalog) {
  const { hostId, workspaceKey, homePath, projectKey } = item
  const scope = workspaceKey ? parseWorkspaceKey(workspaceKey) : null
  if (scope && scope.type === 'worktree') {
    const id = scope.worktreeId
    const repoId = getRepoIdFromWorktreeId(id)
    const repo = findIndexedRepoOwnerForHost(catalog.repos, repoId, hostId)
    const tree = findIndexedWorktreeOwnerForHost(catalog.worktreesByRepo, id, hostId)
    if (
      repo &&
      tree &&
      tree.repoId === repoId &&
      `project:${getProjectIdentityKey(repo)}` === projectKey
    ) {
      return composeWorktreeHostIdentity(hostId, id)
    }
    return
  }
  // A path alone never claims an unrelated folder. Migrated homes retain their opaque folder key.
  const folderKey = scope ?? (homePath ? parseWorkspaceKey(projectKey) : null)
  if (
    folderKey?.type !== 'folder' ||
    (projectKey.startsWith('folder:') && workspaceKey && workspaceKey !== projectKey)
  ) {
    return
  }
  const folder = findIndexedFolderWorkspaceOwner(
    catalog.folderWorkspaces,
    folderKey.folderWorkspaceId,
    hostId
  )
  if (
    folder &&
    (scope || folder.folderPath === homePath) &&
    getFolderWorkspaceHostId(folder, catalog.projectGroups) === hostId
  ) {
    return composeWorktreeHostIdentity(hostId, folderWorkspaceKey(folder.id))
  }
  return undefined
}

export function sidebarBindings(sections: SidebarSection[], catalog: Catalog) {
  const bindings = new Map<string, PluginSidebarItem | null>()
  for (const section of sections) {
    for (const item of section.items) {
      const identity = boundWorkspace(item, catalog)
      if (identity) {
        // Ambiguous claims stay explicit plugin rows; neither gets the native click.
        bindings.set(identity, bindings.has(identity) ? null : item)
      }
    }
  }
  return bindings
}
