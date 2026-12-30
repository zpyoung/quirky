import { useCallback, useState } from 'react'
import { Bookmark, GitPullRequest } from 'lucide-react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import AiVaultSidebarPanel from '@/components/right-sidebar/AiVaultSidebarPanel'
import SessionInfoPanel from '@/components/right-sidebar/fork-session-info/SessionInfoPanel'
import { getSessionInfoActivityItem } from '@/components/right-sidebar/fork-session-info/session-info-activity-item'
import { AgentSessionHistoryIcon } from '@/components/right-sidebar/agent-session-history-icon'
import { RightSidebarTopActivityBar } from '@/components/right-sidebar/right-sidebar-top-activity-bar'
import {
  ActivityBarButton,
  type ActivityBarItem
} from '@/components/right-sidebar/activity-bar-buttons'
import type { ActiveRightSidebarTab, ActivityBarPosition } from '@/store/slices/editor'
import type { AiVaultSession } from '../../../src/shared/ai-vault-types'
import type { AgentStatusEntry } from '../../../src/shared/agent-status-types'
import { makePaneKey } from '../../../src/shared/stable-pane-id'
import {
  explorerWorkspace,
  installToolApi,
  installToolState,
  useToolFixture,
  workspacePath
} from './file-data'

const scanTime = '2026-12-28T10:00:00.000Z'
const title = 'Trace the Atlas routing regression'
const history: AiVaultSession = {
  id: 'atlas-session',
  executionHostId: 'local',
  agent: 'codex',
  sessionId: 'atlas-001',
  title,
  cwd: workspacePath,
  branch: 'main',
  model: 'GPT-5',
  filePath: '/storybook/history/atlas.jsonl',
  codexHome: null,
  createdAt: scanTime,
  updatedAt: scanTime,
  modifiedAt: scanTime,
  messageCount: 4,
  totalTokens: 14820,
  previewMessages: [{ role: 'user', text: title, timestamp: scanTime }],
  queuedMessageCount: 0,
  subagentTranscriptCount: 0,
  resumeCommand: 'codex resume atlas-001',
  subagent: null
}

const tabId = 'atlas-terminal'
const leafId = '45aa3751-d8a8-4f83-bd29-3391432b40b0'
const paneKey = makePaneKey(tabId, leafId)
const status: AgentStatusEntry = {
  state: 'working',
  prompt: title,
  updatedAt: Date.parse(scanTime),
  stateStartedAt: Date.parse(scanTime),
  agentType: 'codex',
  model: 'GPT-5',
  paneKey,
  tabId,
  stateHistory: []
}
const vaultTab: ActivityBarItem = {
  id: 'vault',
  icon: AgentSessionHistoryIcon,
  title: 'Agents',
  shortcut: ''
}
const ignoreRef = () => {}

type SidebarArgs = {
  initialTab?: 'vault' | 'session-info'
  scan?: 'history' | 'empty' | 'busy' | 'failed'
  focusedAgent?: boolean
  overflow?: boolean
}

function SidebarFixture({
  initialTab = 'vault',
  scan = 'history',
  focusedAgent = true,
  overflow = false
}: SidebarArgs) {
  const [tab, setTab] = useState<ActiveRightSidebarTab>(initialTab)
  const [position, setPosition] = useState<ActivityBarPosition>('top')
  const setup = useCallback(() => {
    // Each scan state gets its own workspace scope in the production vault cache.
    const path = `${workspacePath}-vault-${scan}`
    const workspace = explorerWorkspace('worktree', false, path)
    const worktreeId = workspace.activeWorktreeId
    if (!worktreeId) {
      throw new Error('Sidebar fixture requires a worktree')
    }
    const worktrees = workspace.worktreesByRepo['story-atlas']
    const restoreState = installToolState({
      ...workspace,
      worktreesByRepo:
        workspace.activeRepoId && worktrees ? { [workspace.activeRepoId]: worktrees } : {},
      activeTabType: 'terminal',
      activeTabId: focusedAgent ? tabId : null,
      tabsByWorktree: {
        [worktreeId]: [
          {
            id: tabId,
            worktreeId,
            ptyId: null,
            title: 'Atlas terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 0
          }
        ]
      },
      terminalLayoutsByTabId: {
        [tabId]: { root: { type: 'leaf', leafId }, activeLeafId: leafId, expandedLeafId: null }
      },
      agentStatusByPaneKey: focusedAgent ? { [paneKey]: status } : {}
    })
    const restoreApi = installToolApi({
      fs: { readDir: async () => [] },
      aiVault: {
        listSessions: async () => {
          if (scan === 'busy') {
            return new Promise<never>(() => {})
          }
          if (scan === 'failed') {
            throw new Error('Session history is unavailable')
          }
          return {
            sessions: scan === 'history' ? [{ ...history, cwd: path }] : [],
            issues: [],
            scannedAt: scanTime
          }
        },
        cancelListSessions: async () => {}
      }
    })
    return () => {
      restoreState()
      restoreApi()
    }
  }, [focusedAgent, scan])
  const ready = useToolFixture(setup)
  const sessionTab = getSessionInfoActivityItem()
  return (
    <div className="flex h-[540px] w-full max-w-sm flex-col border border-border bg-sidebar text-foreground">
      {ready && (
        <>
          <RightSidebarTopActivityBar
            hasDesktopWindowChrome={false}
            topActivityStripRef={ignoreRef}
            topActivityLayout={{
              visibleItems: overflow ? [vaultTab] : [vaultTab, sessionTab],
              overflowItems: overflow ? [sessionTab] : []
            }}
            effectiveTab={tab}
            onSelectTab={setTab}
            checksStatus={null}
            closeButton={null}
            activityBarPosition={position}
            onChangeActivityBarPosition={setPosition}
          />
          <div className="min-h-0 flex-1">
            {tab === 'vault' ? <AiVaultSidebarPanel /> : <SessionInfoPanel />}
          </div>
        </>
      )}
    </div>
  )
}

const meta = { title: 'Tools/Sidebar', component: SidebarFixture } satisfies Meta<SidebarArgs>
export default meta

type Story = StoryObj<typeof meta>

export const VaultHistoryAndTabs: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText(title)).toBeVisible()
    const sessionInfo = canvas.getByRole('button', { name: 'Session Info' })
    sessionInfo.focus()
    await userEvent.keyboard('{Enter}')
    await expect(await canvas.findByRole('heading', { name: 'Session Info' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Agents' }))
    await expect(await canvas.findByText(title)).toBeVisible()
  }
}

export const OverflowTabs: Story = {
  args: { overflow: true, focusedAgent: false },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.click(await canvas.findByRole('button', { name: 'More sidebar tabs' }))
    const item = { name: 'Session Info' }
    await waitFor(() => expect(page.getByRole('menuitem', item)).toBeVisible())
    const sessionInfo = page.getByRole('menuitem', item)
    await userEvent.click(sessionInfo)
    await waitFor(() => expect(sessionInfo).not.toBeInTheDocument())
    await expect(await canvas.findByRole('heading', { name: 'No agent session' })).toBeVisible()
  }
}

export const FocusedSessionInfo: Story = {
  args: { initialTab: 'session-info' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'Session Info' })).toBeVisible()
    await expect(canvas.getAllByText('GPT-5')[0]).toBeVisible()
  }
}

export const NoFocusedAgent: Story = {
  args: { initialTab: 'session-info', focusedAgent: false },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'No agent session' })).toBeVisible()
  }
}

export const EmptyVault: Story = {
  args: { scan: 'empty' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('No agent sessions found')).toBeVisible()
  }
}

export const ScanningVault: Story = {
  args: { scan: 'busy' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Scanning sessions')).toBeVisible()
  }
}

export const VaultUnavailable: Story = {
  args: { scan: 'failed' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Session history is unavailable')).toBeVisible()
  }
}

export const TabBadges: Story = {
  render: () => (
    <div className="flex w-fit border border-border bg-sidebar text-foreground">
      <ActivityBarButton
        item={{
          id: 'plugin:resources/inbox',
          icon: Bookmark,
          title: 'Project Resources',
          shortcut: '',
          badgeCount: 128,
          badgeLabel: '128 unread resources'
        }}
        active={false}
        layout="top"
        onClick={ignoreRef}
      />
      <ActivityBarButton
        item={{ id: 'checks', icon: GitPullRequest, title: 'Checks', shortcut: '' }}
        active={false}
        layout="top"
        statusIndicator="failure"
        onClick={ignoreRef}
      />
    </div>
  ),
  play: async ({ canvas }) => {
    const resources = canvas.getByRole('button', {
      name: 'Project Resources, 128 unread resources'
    })
    await expect(within(resources).getByText('99+')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Checks — Error' })).toBeVisible()
  }
}
