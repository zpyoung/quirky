import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeExecutionHostId } from '../../../src/shared/execution-host'
import { WorkspaceExecutionHostContext } from '../navigation/workspace-execution-host'
import { mountFixture } from '../test-support/rpc-recording/recorder-fixture-shape'
import type { ActionSheetAction } from '../components/ActionSheetModal'
import { useMobileSessionPanelRouteActions } from './use-mobile-session-panel-route-actions'

const sheets = vi.hoisted(
  (): { labelsByTitle: Map<string, string[]>; moreActions: ActionSheetAction[] } => ({
    labelsByTitle: new Map(),
    moreActions: []
  })
)

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles }
}))
vi.mock('lucide-react-native', () => ({
  Bot: 'Icon',
  Copy: 'Icon',
  FileText: 'Icon',
  GitBranch: 'Icon',
  Globe: 'Icon',
  ListChecks: 'Icon',
  MessageSquare: 'Icon',
  RefreshCw: 'Icon',
  SquareTerminal: 'Icon'
}))
vi.mock('../agent-history/MobileAgentSessionHistoryIcon', () => ({
  MobileAgentSessionHistoryIcon: () => null
}))
vi.mock('../components/MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))
vi.mock('../platform/clipboard', () => ({ useClipboardWriter: () => ({}) }))
vi.mock('../platform/haptics', () => ({ triggerSuccess: () => {}, triggerError: () => {} }))
vi.mock('../components/ActionSheetModal', () => ({
  ActionSheetModal: ({
    title,
    actions,
    visible
  }: {
    title?: string
    actions: ActionSheetAction[]
    visible: boolean
  }) => {
    if (title) {
      sheets.labelsByTitle.set(
        title,
        actions.map((action) => action.label)
      )
    } else if (visible) {
      sheets.moreActions = actions
    }
    return null
  }
}))
vi.mock('../components/TextInputModal', () => ({ TextInputModal: () => null }))
vi.mock('../components/ConfirmModal', () => ({ ConfirmModal: () => null }))
vi.mock('../components/CustomKeyModal', () => ({ CustomKeyModal: () => null }))
vi.mock('../components/MobileDictationSetupSheet', () => ({
  MobileDictationSetupSheet: () => null
}))
vi.mock('./QuickCommandsSheet', () => ({ QuickCommandsSheet: () => null }))
vi.mock('./MobileNewChatComposer', () => ({ MobileNewChatComposer: () => null }))
vi.mock('./MobileTerminalLaunchPicker', () => ({ MobileTerminalLaunchPicker: () => null }))
vi.mock('./MobileBrowserTabActionSheet', () => ({ MobileBrowserTabActionSheet: () => null }))
vi.mock('./mobile-terminal-action-sheet-actions', () => ({
  getMobileTerminalActionSheetActions: () => []
}))

import { MobileSessionSheets } from './MobileSessionSheets'

let renderer: ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
})

async function newTabLabels(executionHost?: string): Promise<string[]> {
  sheets.labelsByTitle.clear()
  const controller = mountFixture<Parameters<typeof MobileSessionSheets>[0]['controller']>({
    worktreeId: 'repo::/wt',
    isFolderWorkspaceRoute: false,
    isFloatingWorkspaceRoute: false,
    sessionTabs: [],
    nativeChatController: { isTabChatView: () => false },
    createTabAgentActions: [],
    sendDiffNotesAgentActions: [],
    closeWithBulkActions: () => [],
    bulkCloseConfirm: { visible: false, title: 'Close other tabs?', onCancel: () => {} }
  })
  await act(async () => {
    renderer = create(
      createElement(
        WorkspaceExecutionHostContext.Provider,
        { value: normalizeExecutionHostId(executionHost) ?? undefined },
        createElement(MobileSessionSheets, { controller })
      )
    )
  })
  return sheets.labelsByTitle.get('New Tab') ?? []
}

describe('the New Tab sheet', () => {
  it('offers Markdown Note for a workspace the desktop hosts', async () => {
    expect(await newTabLabels()).toContain('Markdown Note')
  })

  it('leaves out Markdown Note for a server workspace, whose host opens no editor tabs', async () => {
    const labels = await newTabLabels('runtime:vm')
    expect(labels).toEqual(['Terminal', 'Browser'])
  })
})

describe('Source control in More session actions', () => {
  async function openMore(args: { folder: boolean; floating?: boolean; dock?: boolean }) {
    sheets.moreActions = []
    const push = vi.fn()
    const setActivePanel = vi.fn()
    function Session() {
      const routes = useMobileSessionPanelRouteActions(
        mountFixture<Parameters<typeof useMobileSessionPanelRouteActions>[0]>({
          hostId: 'desk',
          worktreeId: args.folder ? 'folder:project' : 'repo::/wt',
          worktreeName: 'Project',
          isFolderWorkspaceRoute: args.folder,
          isFloatingWorkspaceRoute: args.floating ?? false,
          canDockPanel: args.dock ?? false,
          activePanel: null,
          router: { push },
          setActivePanel,
          hostCapabilities: [],
          createTabAgentOptions: [],
          pendingDiffNotesDelivery: null
        })
      )
      return createElement(MobileSessionSheets, {
        controller: mountFixture<Parameters<typeof MobileSessionSheets>[0]['controller']>({
          ...routes,
          worktreeId: 'folder:project',
          isFolderWorkspaceRoute: args.folder,
          isFloatingWorkspaceRoute: args.floating ?? false,
          showHeaderMoreActions: routes.showHeaderMoreButton,
          sessionTabs: [],
          terminals: [],
          terminalLayout: 'single',
          setTerminalLayout: vi.fn(),
          nativeChatController: { isTabChatView: () => false },
          closeWithBulkActions: () => [],
          bulkCloseConfirm: { visible: false, title: 'Close other tabs?', onCancel: () => {} }
        })
      })
    }
    await act(async () => {
      renderer = create(
        createElement(
          WorkspaceExecutionHostContext.Provider,
          {
            value: normalizeExecutionHostId('runtime:vm') ?? undefined
          },
          createElement(Session)
        )
      )
    })
    return {
      action: sheets.moreActions.find(({ label }) => label === 'Source control'),
      push,
      setActivePanel
    }
  }

  it('opens a folder repository panel on the workspace execution host', async () => {
    const { action, push } = await openMore({ folder: true })
    expect(action).toBeDefined()
    action?.onPress()
    expect(push).toHaveBeenCalledWith({
      pathname: '/h/[hostId]/source-control/[worktreeId]',
      params: {
        hostId: 'desk',
        worktreeId: 'folder:project',
        name: 'Project',
        origin: 'session',
        executionHost: 'runtime:vm'
      }
    })
  })

  it('docks Source control in a wide folder session', async () => {
    const { action, setActivePanel, push } = await openMore({ folder: true, dock: true })
    expect(action).toBeDefined()
    action?.onPress()
    expect(setActivePanel).toHaveBeenCalledWith('sourceControl')
    expect(push).not.toHaveBeenCalled()
  })

  it.each([{ folder: false }, { folder: false, floating: true }, { folder: true, floating: true }])(
    'does not add the folder shortcut for %o',
    async (args) => expect((await openMore(args)).action).toBeUndefined()
  )
})
