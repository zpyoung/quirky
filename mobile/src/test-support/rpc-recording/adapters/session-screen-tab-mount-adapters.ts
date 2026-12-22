import { hookMount, performHookAction, nextState } from '../hook-mount'
import type { MobileSessionTab } from '../../../session/mobile-session-route-types'
import type { TerminalRecord } from '../../../session/mobile-terminal-records'
import { mountFixture } from '../recorder-fixture-shape'
import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { actionTable } from '../action-table'

const WORKSPACE = 'workspace-1'
const HANDLE = 'terminal-1'

/** Adding, renaming and closing session tabs. Local tab state only changes on an accepted reply. */
export function sessionScreenTabMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'session.content-create': ({ client, effect }) => {
      const useCreate = modules.load<
        typeof import('../../../session/use-mobile-session-content-create-actions')
      >(
        'mobile/src/session/use-mobile-session-content-create-actions.ts'
      ).useMobileSessionContentCreateActions
      let creatingBrowser = false
      let creatingMarkdown = false
      let createError = ''
      let screencastSupported = true
      const pendingBrowserFocusPageIdRef: { current: string | null } = { current: null }
      let actions: ReturnType<typeof useCreate>
      const timers: ReturnType<typeof setTimeout>[] = []
      const hook = hookMount(() => {
        actions = useCreate(
          mountFixture<Parameters<typeof useCreate>[0]>({
            worktreeId: WORKSPACE,
            client,
            creatingBrowser,
            setCreatingBrowser: (value) => {
              creatingBrowser = nextState(value, creatingBrowser)
            },
            creatingMarkdown,
            setCreatingMarkdown: (value) => {
              creatingMarkdown = nextState(value, creatingMarkdown)
            },
            setCreateError: (value) => {
              createError = nextState(value, createError)
            },
            pendingBrowserFocusPageIdRef,
            handleCreateBrowserRef: { current: () => Promise.resolve(false) },
            browserScreencastSupportedRef: { current: screencastSupported },
            scheduleDelayedAction: (callback: () => void, delayMs: number) => {
              timers.push(setTimeout(callback, delayMs))
            },
            showToast: (message: string) => effect('toast', { message }),
            fetchSessionTabs: () => {
              effect('fetch-session-tabs', {})
              return Promise.resolve()
            },
            fetchPendingBrowserSessionTabs: () => {
              effect('fetch-pending-browser-tabs', {})
              return Promise.resolve()
            }
          })
        )
      })
      hook.mount()
      return {
        action(name, args) {
          if (name === 'unsupported') {
            screencastSupported = false
            return hook.update()
          }
          return performHookAction(() =>
            name === 'markdown'
              ? actions.handleCreateMarkdownNote()
              : actions.handleCreateBrowser(String(args.url ?? 'https://example.com'))
          )
        },
        state: () => ({
          creatingBrowser,
          creatingMarkdown,
          createError,
          pendingBrowserFocusPageId: pendingBrowserFocusPageIdRef.current
        }),
        dispose: () => {
          for (const timer of timers) {
            clearTimeout(timer)
          }
          hook.unmount()
        }
      }
    },
    'session.tab-close': ({ client, effect }) => {
      const useClose = modules.load<
        typeof import('../../../session/use-mobile-session-close-actions')
      >('mobile/src/session/use-mobile-session-close-actions.ts').useMobileSessionCloseActions
      const terminalTab = mountFixture<Extract<MobileSessionTab, { type: 'terminal' }>>({
        id: 'tab-1',
        type: 'terminal',
        title: 'Terminal',
        terminal: HANDLE,
        isActive: true
      })
      let terminals: TerminalRecord[] = [{ handle: HANDLE, title: 'Terminal', isActive: true }]
      const terminalsRef = { current: terminals }
      const sessionTabsRef = { current: [terminalTab] }
      let sessionTabs: MobileSessionTab[] = sessionTabsRef.current
      let activeHandle: string | null = HANDLE
      const activeHandleRef: { current: string | null } = { current: HANDLE }
      const renameTarget: { handle: string } | null = { handle: HANDLE }
      const timers: ReturnType<typeof setTimeout>[] = []
      let actions: ReturnType<typeof useClose>
      const hook = hookMount(() => {
        actions = useClose(
          mountFixture<Parameters<typeof useClose>[0]>({
            worktreeId: WORKSPACE,
            hostId: 'host-1',
            client,
            connState: 'connected',
            terminals,
            terminalsRef,
            setTerminals: (update) => {
              terminals = nextState(update, terminals)
            },
            sessionTabsRef,
            setSessionTabs: (update) => {
              sessionTabs = nextState(update, sessionTabs)
            },
            reconcileBufferedDraftsRef: { current: () => {} },
            closedTabTombstonesRef: { current: new Map() },
            setActiveHandle: (value) => {
              activeHandle = nextState(value, activeHandle)
            },
            setActiveSessionTabId: () => {},
            activeSessionTabIdRef: { current: 'tab-1' },
            selectedSessionTabIdRef: { current: 'tab-1' },
            renameTarget,
            setRenameTarget: () => {},
            terminalRefs: { current: new Map() },
            initializedHandlesRef: { current: new Set([HANDLE]) },
            activeHandleRef,
            activeSessionTabTypeRef: { current: 'terminal' },
            pendingSelectionRef: { current: null },
            pendingBrowserFocusPageIdRef: { current: null },
            scheduleDelayedAction: (callback: () => void, delayMs: number) => {
              timers.push(setTimeout(callback, delayMs))
            },
            unsubscribeTerminal: (handle: string) => effect('unsubscribe-terminal', { handle }),
            showToast: (message: string) => effect('toast', { message }),
            subscribeToTerminal: (handle: string) => {
              effect('subscribe-terminal', { handle })
              return true
            },
            fetchTerminals: () => {
              effect('fetch-terminals', {})
              return Promise.resolve(true)
            }
          })
        )
      })
      hook.mount()
      return {
        action: actionTable('tab close action', {
          rename: (args) =>
            performHookAction(() => actions.handleRenameTerminal(String(args.title ?? 'renamed'))),
          'close-terminal': () =>
            performHookAction(() =>
              actions.handleCloseTerminal({ handle: HANDLE, title: 'Terminal', isActive: true })
            ),
          'close-tab': () => performHookAction(() => actions.handleCloseSessionTab(terminalTab))
        }),
        state: () => ({ terminals, sessionTabs, activeHandle }),
        dispose: () => {
          for (const timer of timers) {
            clearTimeout(timer)
          }
          hook.unmount()
        }
      }
    }
  }
}
