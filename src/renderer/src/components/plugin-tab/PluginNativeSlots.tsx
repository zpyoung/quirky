import { getProjectIdentityKey } from '../../../../shared/project-host-setup-projection'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { PluginSlot } from '../../../../shared/plugins/plugin-manifest'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { isWorkspaceKey } from '../../../../shared/workspace-scope'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import { hasPluginGroupMember, localProjectKey } from '@/lib/plugin-project-menu'
import type { Repo } from '../../../../shared/repo-types'
import { openPluginPanelFromHost } from '@/lib/ensure-plugin-tab'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import { DropdownMenuItem } from '../ui/dropdown-menu'
import { projectSettingEntry } from '@/lib/plugin-project-settings'
import { SearchableSetting } from '../settings/SearchableSetting'
import { Badge } from '../ui/badge'
import { pluginSlotIcons } from './plugin-slot-icons'

function project(workspace: string) {
  if (workspace.startsWith('folder:')) {
    return workspace
  }
  if (workspace.startsWith('worktree:')) {
    return getRepoIdFromWorktreeId(workspace.slice('worktree:'.length))
  }
  return null
}
type Context = {
  workspace?: string | null
  approvedKey?: string
  groupId?: string
  inGroup?: (scopes?: string[]) => boolean
  disabled?: boolean
  forceVisible?: boolean
}
function items(plugins: PluginHostListEntry[], location: PluginSlot['location'], context: Context) {
  const { workspace } = context
  const scope = workspace ? project(workspace) : null
  return plugins
    .flatMap((plugin) => {
      if (
        !plugin.generation ||
        !['running', 'idle'].includes(plugin.status) ||
        plugin.needsReconsent ||
        (location === 'group' && !context.inGroup?.(plugin.projectScopes)) ||
        (location !== 'settings' &&
          location !== 'group' &&
          (plugin.projectScopes
            ? !context.approvedKey || !plugin.projectScopes.includes(context.approvedKey)
            : plugin.projectId !== scope))
      ) {
        return []
      }
      return (plugin.slots ?? [])
        .filter(
          (slot) =>
            slot.location === location &&
            Object.hasOwn(pluginSlotIcons, slot.icon) &&
            (slot.when === 'always' ||
              (slot.when === 'workspace' && workspace) ||
              workspace?.startsWith(`${slot.when}:`))
        )
        .map((slot) => ({ plugin, slot, key: `${plugin.pluginKey}/${slot.id}` }))
    })
    .sort((a, b) => a.key.localeCompare(b.key))
}
function NativeSlots({
  location,
  context,
  plugin: single
}: {
  location: PluginSlot['location']
  context: Context
  plugin?: PluginHostListEntry
}) {
  const workspace = context.workspace
  const repoId = workspace?.startsWith('worktree:') ? project(workspace) : null
  const approvedKey = useAppStore((s) => {
    if (workspace?.startsWith('folder:')) {
      return workspace
    }
    if (!repoId) {
      return context.approvedKey
    }
    const repo = s.repos.find((item) => item.id === repoId)
    return repo ? `project:${getProjectIdentityKey(repo)}` : undefined
  })
  const plugins = usePluginPanelsStore((state) => state.plugins)
  const { i18n } = useTranslation()
  const language = i18n.language?.split('-')[0]
  const matches = items(single ? [single] : plugins, location, { ...context, approvedKey })
  return matches.map(({ plugin, slot, key }) => {
    const title =
      Object.entries(slot.translations ?? {}).find(([lang]) => lang === language)?.[1] ?? slot.title
    const Icon = pluginSlotIcons[slot.icon]
    const run = async () => {
      try {
        const result = await window.api.plugins.invokeCommand({
          pluginKey: plugin.pluginKey,
          commandId: slot.command,
          args: { slot: slot.id }
        })
        const current = usePluginPanelsStore
          .getState()
          .plugins.find((p) => p.pluginKey === plugin.pluginKey)
        if (current?.generation !== plugin.generation) {
          return
        }
        if (
          result &&
          typeof result === 'object' &&
          'panelId' in result &&
          typeof result.panelId === 'string'
        ) {
          if (slot.panel && slot.panel !== result.panelId) {
            throw new Error('Plugin returned an unexpected panel')
          }
          openPluginPanelFromHost(
            plugin.pluginKey,
            result.panelId,
            slot.panel
              ? {
                  slotId: slot.id,
                  projectKey: approvedKey,
                  groupId: context.groupId,
                  workspaceKey: workspace && isWorkspaceKey(workspace) ? workspace : undefined
                }
              : undefined
          )
          const panel = current?.panels.find((entry) => entry.id === result.panelId)
          const store = useAppStore.getState()
          if (panel?.location === 'main' && store.activeWorktreeId) {
            store.setActiveView('terminal')
          }
        }
      } catch {
        toast.error(translate('auto.components.settings.PluginSettingsRow.error', 'Error'), {
          description: plugin.name
        })
      }
    }
    const contents = (
      <>
        <Icon className="size-3.5" />
        {title}
      </>
    )
    const hint = `${plugin.name} · ${title}`
    if (location === 'workspace' || location === 'project' || location === 'group') {
      return (
        <DropdownMenuItem
          key={key}
          title={hint}
          disabled={context.disabled}
          onSelect={() => void run()}
        >
          {contents}
        </DropdownMenuItem>
      )
    }
    if (location === 'projectSettings') {
      const entry = projectSettingEntry(plugin, slot, language ?? '')
      return (
        <SearchableSetting
          key={key}
          {...entry}
          id={entry.targetSectionId}
          forceVisible={context.forceVisible}
        >
          <Button variant="outline" title={hint} onClick={() => void run()}>
            {contents}
          </Button>
        </SearchableSetting>
      )
    }
    if (location === 'status' || location === 'workspace-badge') {
      return (
        <Badge asChild variant="outline" key={key}>
          <button type="button" title={hint} onClick={() => void run()}>
            {contents}
          </button>
        </Badge>
      )
    }
    return (
      <Button key={key} size="xs" variant="ghost" title={hint} onClick={() => void run()}>
        {contents}
      </Button>
    )
  })
}
export function ProjectPluginSettings({
  repo,
  forceVisible
}: {
  repo: Repo
  forceVisible: boolean
}) {
  const approvedKey = localProjectKey(repo)
  return approvedKey ? (
    <NativeSlots location="projectSettings" context={{ approvedKey, forceVisible }} />
  ) : null
}
export function ProjectPluginSlots({ repo }: { repo: Repo }) {
  const approvedKey = localProjectKey(repo)
  return approvedKey ? <NativeSlots location="project" context={{ approvedKey }} /> : null
}
export function GroupPluginSlots({ groupId }: { groupId: string }) {
  const repos = useAppStore((s) => s.repos)
  const folderWorkspaces = useAppStore((s) => s.folderWorkspaces)
  const projectGroups = useAppStore((s) => s.projectGroups)
  return (
    <NativeSlots
      location="group"
      context={{
        groupId,
        inGroup: (scopes) =>
          hasPluginGroupMember({ repos, folderWorkspaces, projectGroups }, groupId, scopes)
      }}
    />
  )
}
export function PluginSettingsSlots({ plugin }: { plugin: PluginHostListEntry }) {
  return plugin.slots?.length ? (
    <section aria-label={plugin.name}>
      <NativeSlots plugin={plugin} location="settings" context={{}} />
    </section>
  ) : null
}
export function WorkspacePluginSlots({
  workspace,
  host,
  disabled
}: {
  workspace: string
  host: string
  disabled: boolean
}) {
  return host === LOCAL_EXECUTION_HOST_ID ? (
    <NativeSlots location="workspace" context={{ workspace, disabled }} />
  ) : null
}
export function WorkspaceBadgePluginSlots({
  workspace,
  host
}: {
  workspace: string
  host: string
}) {
  return host === LOCAL_EXECUTION_HOST_ID ? (
    <NativeSlots location="workspace-badge" context={{ workspace }} />
  ) : null
}
export function PluginStatusSlots() {
  const workspace = useAppStore((s) => s.activeWorkspaceKey)
  const host = useAppStore((s) => s.activeWorkspaceExecutionHostId)
  return workspace && (!host || host === LOCAL_EXECUTION_HOST_ID) ? (
    <NativeSlots location="status" context={{ workspace }} />
  ) : null
}
