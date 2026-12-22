import { hookMount, nextState } from '../hook-mount'
import { mountFixture } from '../recorder-fixture-shape'
import type { operationModuleLoader } from '../operation-module-loader'
import type { MountAdapter } from '../recording-scenario'
import { actionTable } from '../action-table'

const WORKTREE_ID = 'wt-1'
const HOST_ID = 'host-1'

/** `consume-created-route` re-runs the effect down the other `worktree.activate` branch. */
export function sessionStartupMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'session.startup': ({ client, effect }) => {
      const useStartup = modules.load<typeof import('../../../session/use-mobile-session-startup')>(
        'mobile/src/session/use-mobile-session-startup.ts'
      ).useMobileSessionStartup

      let created: string | undefined
      let isFloatingWorkspaceRoute = false
      let tabLoadRejects = false
      let terminalsLoaded = true
      let activeHandle: string | null = 'terminal-0'
      const activeHandleRef: { current: string | null } = { current: 'terminal-0' }
      const initializedHandlesRef = { current: new Set<string>() }
      const appliedSnapshotMarkerRef = { current: { epoch: 'epoch-0', version: 7 } }
      const closedTabTombstonesRef = { current: new Map<string, number>() }
      const terminalGestureInputQueuesRef = { current: new Map<string, never>() }
      const terminalGestureInputInFlightRef = { current: new Set<string>() }
      const sessionTabActionSheetRequestSeqRef = { current: 0 }

      const hook = hookMount(() => {
        useStartup(
          mountFixture<Parameters<typeof useStartup>[0]>({
            hostId: HOST_ID,
            worktreeId: WORKTREE_ID,
            created,
            isFloatingWorkspaceRoute,
            connState: 'connected',
            client,
            setTerminals: () => {},
            terminalsRef: { current: [] },
            setSessionTabs: () => {},
            sessionTabs: [],
            sessionTabsRef: { current: [] },
            activeSessionTabId: null,
            activeSessionTabIdRef: { current: null },
            appliedSnapshotMarkerRef,
            closedTabTombstonesRef,
            setTerminalsLoaded: (value: boolean) => {
              terminalsLoaded = value
            },
            setActiveHandle: (update) => {
              activeHandle = nextState(update, activeHandle)
            },
            setActiveSessionTabId: () => {},
            setMarkdownDocs: () => {},
            setFileDocs: () => {},
            terminalGestureInputQueuesRef,
            terminalGestureInputInFlightRef,
            sessionTabActionSheetKeyboardHideSubRef: { current: null },
            sessionTabActionSheetRequestSeqRef,
            initializedHandlesRef,
            terminalDiagnosticsRef: {
              current: { resetRoute: () => effect('diagnostics-reset-route', {}) }
            },
            activeHandleRef,
            activeSessionTabTypeRef: { current: 'terminal' },
            pendingSelectionRef: { current: null },
            selectedSessionTabIdRef: { current: null },
            pendingBrowserFocusPageIdRef: { current: null },
            pendingTerminalActivationAttemptRef: { current: null },
            initialSessionAutoCreateRef: { current: null },
            bufferedTerminalDraftState: {
              resetDrafts: () => effect('reset-drafts', {}),
              clearPendingRestorations: () => effect('clear-pending-restorations', {})
            },
            clearPendingLiveInputCommit: () => effect('clear-pending-live-input-commit', {}),
            clearDelayedActionTimers: () => effect('clear-delayed-action-timers', {}),
            showToast: (message: string, durationMs?: number) =>
              effect('toast', { message, durationMs: durationMs ?? null }),
            clearTerminalCache: () => effect('clear-terminal-cache', {}),
            fetchTerminals: async (options) => {
              effect('fetch-terminals', { allowEmptyLoaded: options?.allowEmptyLoaded ?? null })
              return true
            },
            ensureSessionTabs: async () => {
              effect('ensure-session-tabs', {})
              if (tabLoadRejects) {
                throw new Error('Could not load session tabs')
              }
            }
          })
        )
      })

      return {
        action: actionTable('session startup action', {
          mount: (args) => {
            // Which of the two activation sites exists is the scenario's declaration, not this stub's.
            created = args.created === undefined ? undefined : String(args.created)
            isFloatingWorkspaceRoute = args.floating === true
            tabLoadRejects = args.tabLoadRejects === true
            for (const handle of Array.isArray(args.initialized) ? args.initialized : []) {
              initializedHandlesRef.current.add(String(handle))
            }
            return hook.mount()
          },
          'consume-created-route': () => {
            // What the auto-create does on a fresh workspace: `router.setParams({ created:
            // undefined })` on the mounted screen, which re-runs the effect down its other branch.
            created = undefined
            return hook.update()
          },
          unmount: hook.unmount
        }),
        state: () => ({
          terminalsLoaded,
          activeHandle,
          initializedHandles: [...initializedHandlesRef.current].sort(),
          appliedSnapshotMarker: appliedSnapshotMarkerRef.current,
          closedTabTombstones: closedTabTombstonesRef.current.size,
          actionSheetRequestSeq: sessionTabActionSheetRequestSeqRef.current
        }),
        dispose: hook.unmount
      }
    }
  }
}
