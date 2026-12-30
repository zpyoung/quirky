import { useEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, waitFor, within } from 'storybook/test'
import { ClipboardList } from 'lucide-react'
import PluginPanelDialog from '@/components/plugin-tab/PluginPanelDialog'
import { shortcutPlatform } from '@/app-shell/app-window-chrome'
import {
  GroupPluginSlots,
  PluginSettingsSlots,
  PluginStatusSlots,
  ProjectPluginSettings,
  ProjectPluginSlots,
  WorkspacePluginSlots
} from '@/components/plugin-tab/PluginNativeSlots'
import { ActivityBarButton } from '@/components/right-sidebar/activity-bar-buttons'
import { usePluginPanelBadges } from '@/components/right-sidebar/use-plugin-panel-badges'
import { PluginKeybindingConsentPreview } from '@/components/settings/PluginKeybindingConsentPreview'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { openPluginPanelFromHost, pluginPageTabId } from '@/lib/ensure-plugin-tab'
import { localProjectKey } from '@/lib/plugin-project-menu'
import { executePluginCommand } from '@/lib/plugin-command-execution'
import { findPluginCommandForKeybinding, opensPluginDialog } from '@/lib/plugin-command-keybindings'
import { attachPanelNavigation, type PanelSlotTarget } from '@/lib/plugin-panel-navigation'
import { useAppStore } from '@/store'
import { usePluginPanelDialogStore } from '@/store/plugin-panel-dialog'
import {
  usePluginPanelsStore,
  usePluginCommands,
  type ActivePluginPanel
} from '@/store/plugin-panels'
import type { PluginHostListEntry } from '../../../src/preload/api-types'
import type { Repo } from '../../../src/shared/repo-types'
import type { FolderWorkspace } from '../../../src/shared/folder-workspace-types'
import type { IssueRecord } from '../../../plugins/issues/src/issue-types'
import { folderWorkspaceKey, worktreeWorkspaceKey } from '../../../src/shared/workspace-scope'
import { getRepoMainWorktreeId } from '../../../src/shared/worktree/id'
import { pluginPanelTabKey } from '../../../src/shared/plugins/plugin-tab-key'
import { storyEnvironment } from '../environment'
import { createIssuesData, createQuickIssuePanelSession, issueGroupId } from '../issues-data'
import { quickIssueStoryForm, quickIssueStoryShell, renderIssuesPanel } from '../issues.stories'
import { generation, playSaveDecision, pluginKey, SaveDecision } from './Issues-actions'
const panelId = 'tracker'
const folderId = 'preview-quirky'
const workspace = folderWorkspaceKey(folderId)
const repo: Repo = {
  id: 'p-quirky',
  path: '/preview/quirky',
  displayName: 'Quirky',
  badgeColor: '#618efe',
  addedAt: 0
}
const repoProject = localProjectKey(repo) ?? 'project:repo:p-quirky'
const folder: FolderWorkspace = {
  id: folderId,
  projectGroupId: issueGroupId,
  name: 'Quirky Folder',
  folderPath: '/preview/quirky',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
}
const panel: ActivePluginPanel = {
  pluginKey,
  pluginName: 'Issues',
  id: panelId,
  title: 'Issues',
  location: 'main',
  dock: true,
  tabKey: pluginPanelTabKey(pluginKey, panelId),
  badge: { command: 'panel.badge', label: '{count} to triage', slot: 'issues.project' }
}
const plugin: PluginHostListEntry = {
  pluginKey,
  name: 'Issues',
  publisher: 'quirky',
  version: '1.0.0',
  status: 'idle',
  restarts: 0,
  generation,
  consentFingerprint: null,
  needsReconsent: false,
  isDev: false,
  official: true,
  bundled: true,
  capabilities: [],
  panels: [panel],
  hasWorker: true,
  commands: [
    {
      id: 'showIssues',
      title: 'Show issue list',
      context: 'worktree',
      handler: { type: 'panel', panelId, selection: 'project' },
      keybindings: [{ key: 'Mod+Shift+Y', when: 'worktree' }]
    },
    {
      id: 'newIssue',
      title: 'New issue',
      context: 'worktree',
      handler: { type: 'panel', panelId, selection: 'editor', presentation: 'dialog' },
      keybindings: [{ key: 'Mod+Alt+N', when: 'worktree' }]
    }
  ],
  projectScopes: [workspace, repoProject],
  slots: [
    {
      id: 'issues.workspace',
      location: 'workspace',
      when: 'workspace',
      icon: 'list',
      title: 'Issues',
      command: 'open',
      panel: panelId
    },
    {
      id: 'issues.status',
      location: 'status',
      when: 'workspace',
      icon: 'list',
      title: 'Issues',
      command: 'open',
      panel: panelId
    },
    {
      id: 'issues.settings',
      location: 'settings',
      when: 'always',
      icon: 'list',
      title: 'Issues',
      command: 'open',
      panel: panelId
    },
    {
      id: 'issues.projectSettings',
      location: 'projectSettings',
      when: 'always',
      icon: 'settings',
      title: 'Issue prefix and triage',
      command: 'open',
      panel: panelId
    },
    {
      id: 'issues.project',
      location: 'project',
      when: 'always',
      icon: 'list',
      title: 'Issues',
      command: 'open',
      panel: panelId
    },
    {
      id: 'issues.group',
      location: 'group',
      when: 'always',
      icon: 'list',
      title: 'Issues',
      command: 'open',
      panel: panelId
    }
  ]
}
const panels = [panel]
const plugins = [plugin]

type Args = {
  surface:
    | 'workspace'
    | 'status'
    | 'settings'
    | 'projectSettings'
    | 'project'
    | 'group'
    | 'badge'
    | 'export'
    | 'shortcuts'
    | 'quickCreate'
  empty?: boolean
  disabled?: boolean
  onIssueCreated?: (issue: IssueRecord) => void
}

function QuickIssueHost({
  globals,
  onIssueCreated
}: Pick<Args, 'onIssueCreated'> & { globals: Record<string, unknown> }) {
  const commands = usePluginCommands()
  const dialogId = usePluginPanelDialogStore((state) => state.request?.id)
  useEffect(() => {
    const {
      activeWorktreeId,
      activeWorkspaceKey,
      activeWorkspaceExecutionHostId,
      folderWorkspaces
    } = useAppStore.getState()
    const { plugins: previousPlugins, fetchStatus, panelErrors } = usePluginPanelsStore.getState()
    const { request, drafts, focusRequests } = usePluginPanelDialogStore.getState()
    const previousApi = Object.getOwnPropertyDescriptor(window, 'api')
    const { panelAction, ...entry } = createQuickIssuePanelSession(
      { ...storyEnvironment(globals), workspace: 'folder' },
      onIssueCreated
    )
    const previewApi = {
      list: async () => plugins,
      readPanelEntry: async ({
        pluginKey: key,
        panelId: panel
      }: Parameters<typeof window.api.plugins.readPanelEntry>[0]) =>
        key === pluginKey && panel === panelId
          ? { ...entry, generation, html: quickIssueStoryShell }
          : null,
      panelAction
    }
    const api = window.api
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ...api, plugins: { ...api?.plugins, ...previewApi } }
    })
    useAppStore.setState({
      activeWorktreeId: workspace,
      activeWorkspaceKey: workspace,
      activeWorkspaceExecutionHostId: 'local',
      folderWorkspaces: [folder]
    })
    usePluginPanelDialogStore.setState({ request: null, drafts: new Map(), focusRequests: 0 })
    usePluginPanelsStore.setState({ plugins, fetchStatus: 'ready', panelErrors: {} })
    return () => {
      usePluginPanelDialogStore.setState({ request, drafts, focusRequests })
      usePluginPanelsStore.setState({ plugins: previousPlugins, fetchStatus, panelErrors })
      useAppStore.setState({
        activeWorktreeId,
        activeWorkspaceKey,
        activeWorkspaceExecutionHostId,
        folderWorkspaces
      })
      if (previousApi) {
        Object.defineProperty(window, 'api', previousApi)
      } else {
        Reflect.deleteProperty(window, 'api')
      }
    }
  }, [globals, onIssueCreated])

  const command = commands.find(({ pluginKey: key, id }) => key === pluginKey && id === 'newIssue')
  return (
    <>
      <Button
        variant="outline"
        onClick={() => command && void executePluginCommand(command, 'plugin-keybinding')}
        onKeyDown={(event) => {
          const match = findPluginCommandForKeybinding(
            commands.filter(opensPluginDialog),
            event,
            shortcutPlatform,
            undefined,
            true
          )
          if (match?.pluginKey === pluginKey && match.id === 'newIssue') {
            event.preventDefault()
            void executePluginCommand(match, 'plugin-keybinding')
          }
        }}
      >
        New issue
      </Button>
      {dialogId && <PluginPanelDialog key={dialogId} />}
    </>
  )
}

function TriageButton() {
  const badge = usePluginPanelBadges(panels, plugins)?.[panel.tabKey]
  return (
    <ActivityBarButton
      item={{ id: panel.tabKey, title: panel.title, icon: ClipboardList, shortcut: '', ...badge }}
      active={false}
      layout="top"
      onClick={() => {
        if (badge?.open) {
          openPluginPanelFromHost(pluginKey, panelId, badge.open)
        }
      }}
    />
  )
}

function IssuesHost({
  surface,
  empty,
  disabled,
  id,
  globals
}: Args & { id: string; globals: Record<string, unknown> }) {
  const [target, setTarget] = useState<PanelSlotTarget>()
  useEffect(() => {
    const {
      activeWorktreeId,
      activeView,
      activePluginPage,
      activeWorkspaceKey,
      activeWorkspaceExecutionHostId,
      repos,
      folderWorkspaces,
      projectGroups
    } = useAppStore.getState()
    const previousPlugins = usePluginPanelsStore.getState().plugins
    const api = window.api
    const previous = Object.getOwnPropertyDescriptor(window, 'api')
    const environment = storyEnvironment(globals)
    const ledger = createIssuesData({
      ...environment,
      workspace: 'worktree',
      data: empty ? 'empty' : environment.data
    })
    const invokeCommand: typeof window.api.plugins.invokeCommand = async ({
      pluginKey: key,
      commandId,
      args
    }) => {
      if (key === pluginKey && commandId === 'open') {
        return { panelId }
      }
      if (
        key === pluginKey &&
        commandId === 'panel.badge' &&
        args &&
        typeof args === 'object' &&
        'projectKey' in args &&
        args.projectKey === repoProject
      ) {
        return ledger.invoke(commandId, { projectKey: ledger.projectKey })
      }
      throw new Error('This Issues command is not available in Storybook.')
    }
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ...api, plugins: { ...api?.plugins, invokeCommand } }
    })
    useAppStore.setState({
      activeWorktreeId: null,
      activeView: 'terminal',
      activePluginPage: undefined,
      activeWorkspaceKey:
        surface === 'badge' ? worktreeWorkspaceKey(getRepoMainWorktreeId(repo)) : workspace,
      activeWorkspaceExecutionHostId: 'local',
      repos: [repo],
      folderWorkspaces: [folder],
      projectGroups: [
        {
          id: issueGroupId,
          name: 'Product delivery',
          parentPath: null,
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 0,
          updatedAt: 0
        }
      ]
    })
    usePluginPanelsStore.setState({ plugins })
    const detach = attachPanelNavigation(
      { tabId: pluginPageTabId(panel.tabKey), generation },
      (command) => {
        if (typeof command !== 'string' && 'slotId' in command) {
          setTarget(command)
        }
      }
    )
    return () => {
      detach()
      useAppStore.setState({
        activeWorktreeId,
        activeView,
        activePluginPage,
        activeWorkspaceKey,
        activeWorkspaceExecutionHostId,
        repos,
        folderWorkspaces,
        projectGroups
      })
      usePluginPanelsStore.setState({ plugins: previousPlugins })
      if (previous) {
        Object.defineProperty(window, 'api', previous)
      } else {
        Reflect.deleteProperty(window, 'api')
      }
    }
  }, [empty, globals, surface])
  return (
    <>
      {(surface === 'workspace' || surface === 'project' || surface === 'group') && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline">{surface} actions</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {surface === 'workspace' && (
              <WorkspacePluginSlots
                workspace={workspace}
                host="local"
                disabled={disabled ?? false}
              />
            )}
            {surface === 'project' && <ProjectPluginSlots repo={repo} />}
            {surface === 'group' && <GroupPluginSlots groupId={issueGroupId} />}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {surface === 'status' && <PluginStatusSlots />}
      {surface === 'settings' && <PluginSettingsSlots plugin={plugin} />}
      {surface === 'projectSettings' && <ProjectPluginSettings repo={repo} forceVisible />}
      {surface === 'badge' && <TriageButton />}
      {target && renderIssuesPanel({ screen: 'Slot', target }, { id, globals })}
    </>
  )
}

const meta = {
  title: 'Plugins/Issues Host',
  tags: ['bundled'],
  parameters: {
    docs: {
      description: {
        component:
          'Native entry points contributed by the bundled Issues plugin. Commands and exports stay inside this preview.'
      }
    }
  },
  render: (args, { id, globals }) => {
    if (args.surface === 'export') {
      return <SaveDecision key={id} id={id} globals={globals} />
    }
    if (args.surface === 'shortcuts') {
      return <PluginKeybindingConsentPreview commands={plugin.commands} />
    }
    if (args.surface === 'quickCreate') {
      return <QuickIssueHost key={id} globals={globals} onIssueCreated={args.onIssueCreated} />
    }
    return <IssuesHost key={id} {...args} id={id} globals={globals} />
  }
} satisfies Meta<Args>

export default meta
type Story = StoryObj<Args>

const menuEntry: Story['play'] = async ({ canvas, canvasElement, userEvent }) => {
  const trigger = canvas.getByRole('button', { name: /actions/ })
  trigger.focus()
  await userEvent.keyboard('{Enter}')
  const item = await within(canvasElement.ownerDocument.body).findByRole('menuitem', {
    name: 'Issues'
  })
  await userEvent.click(item)
  await expect(await canvas.findByTitle('Issues')).toBeVisible()
}

export const Shortcuts: Story = {
  args: { surface: 'shortcuts' },
  play: async ({ canvas }) => {
    const shortcuts = canvas.getByRole('region', { name: 'Keyboard shortcuts' })
    await expect(within(shortcuts).getByText('Show issue list')).toBeVisible()
    await expect(within(shortcuts).getByText('New issue')).toBeVisible()
    await expect(
      within(shortcuts).getAllByText('Runs only while a workspace is active.')
    ).toHaveLength(2)
  }
}

export const QuickCreate: Story = {
  args: { surface: 'quickCreate', onIssueCreated: fn() },
  globals: { connection: 'local', data: 'typical' },
  play: async ({ args, canvas, canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const trigger = canvas.getByRole('button', { name: 'New issue' })
    const open = async () => {
      trigger.focus()
      const modifier = shortcutPlatform === 'darwin' ? 'Meta' : 'Control'
      await userEvent.keyboard(`{${modifier}>}{Alt>}n{/Alt}{/${modifier}}`)
      return waitFor(async () => {
        const dialog = body.getByRole('dialog', { name: 'New issue' })
        const frame = within(dialog).getByTitle('Issues')
        if (!(frame instanceof HTMLIFrameElement)) {
          throw new Error('Expected the Issues panel iframe in the quick-create dialog.')
        }
        await expect(frame).toBeVisible()
        await expect(await quickIssueStoryForm(frame)).not.toBeNull()
        return frame
      })
    }
    const dismissed = async () => {
      await waitFor(() =>
        expect(body.queryByRole('dialog', { name: 'New issue' })).not.toBeInTheDocument()
      )
      await waitFor(() => expect(trigger.ownerDocument.activeElement).toBe(trigger))
    }

    const first = await open()
    await expect(await quickIssueStoryForm(first)).toMatchObject({ title: '' })
    const draft = await quickIssueStoryForm(first, 'draft')
    await expect(draft).toMatchObject({ title: 'Keep the queue keyboard-accessible' })
    await quickIssueStoryForm(first, 'escape')
    await dismissed()

    const reopened = await open()
    await expect(await quickIssueStoryForm(reopened)).toEqual(draft)
    await quickIssueStoryForm(reopened, 'cancel')
    await dismissed()

    const filing = await open()
    await expect(await quickIssueStoryForm(filing)).toEqual(draft)
    await quickIssueStoryForm(filing, 'create')
    await dismissed()
    await expect(args.onIssueCreated).toHaveBeenCalledTimes(1)
    await expect(args.onIssueCreated).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Keep the queue keyboard-accessible', status: 'backlog' })
    )

    const reset = await open()
    await expect(await quickIssueStoryForm(reset)).toMatchObject({ title: '' })
  }
}

export const WorkspaceSlot: Story = { args: { surface: 'workspace' }, play: menuEntry }
export const ProjectSlot: Story = { args: { surface: 'project' }, play: menuEntry }
export const GroupSlot: Story = { args: { surface: 'group' }, play: menuEntry }
export const DisabledWorkspaceSlot: Story = {
  args: { surface: 'workspace', disabled: true },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const trigger = canvas.getByRole('button', { name: 'workspace actions' })
    await userEvent.click(trigger)
    const menu = await body.findByRole('menu', { name: 'workspace actions' })
    await expect(within(menu).getByRole('menuitem', { name: 'Issues' })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(menu).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())
  }
}
export const StatusSlot: Story = {
  args: { surface: 'status' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Issues' }))
    await expect(await canvas.findByTitle('Issues')).toBeVisible()
  }
}
export const SettingsSlot: Story = { ...StatusSlot, args: { surface: 'settings' } }
export const ProjectSettingsSlot: Story = {
  args: { surface: 'projectSettings' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Issue prefix and triage' }))
    await expect(await canvas.findByTitle('Issues')).toBeVisible()
  }
}
export const TriageBadge: Story = {
  args: { surface: 'badge' },
  play: async ({ canvas, userEvent }) => {
    const button = await canvas.findByRole('button', { name: /Issues, \d+ to triage/ })
    await userEvent.click(button)
    await expect(await canvas.findByTitle('Issues')).toBeVisible()
  }
}
export const NoTriageBadge: Story = {
  args: { surface: 'badge', empty: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'Issues' })).toBeVisible()
  }
}
export const SaveAsDecision: Story = {
  args: { surface: 'export' },
  play: playSaveDecision
}
