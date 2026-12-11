import { createElement } from 'react'
import { TERMINAL_ORDERED_INPUT_CAPABILITY } from '../../../../../src/shared/terminal-ordered-input'
import { screenMount } from '../mounted-screen-tree'
import { mountFixture } from '../recorder-fixture-shape'
import type { operationModuleLoader } from '../operation-module-loader'
import type { MobileSessionFileActionsModel } from '../../../session/use-mobile-session-file-actions'
import type { MobileSessionTabSwitchingModel } from '../../../session/use-mobile-session-tab-switching'
import type {
  MobileSessionTerminalInputModel,
  useMobileSessionTerminalInput
} from '../../../session/use-mobile-session-terminal-input'
import type { useMobileSessionTerminalWebview as useTerminalWebview } from '../../../session/use-mobile-session-terminal-webview'
import type { WorkspaceServerContext as ServerContext } from '../../../transport/workspace-server-context'
import type { MountAdapter } from '../recording-scenario'
import type { TerminalModes } from '../../../terminal/terminal-webview-contract'
import type {
  Terminal,
  TerminalGestureInputBucket,
  TerminalGestureInputQueue
} from '../../../session/mobile-session-route-types'

const HANDLE = 'terminal-1'
const DEVICE_TOKEN = 'device-token-1'
const WHEEL_REPORT = '\x1b[<64;10;5M'
/** Mouse reporting on, alt screen off: the gate a gesture byte has to pass to reach the wire. */
const PTY_MODES: TerminalModes = {
  bracketedPasteMode: false,
  altScreen: false,
  mouseTrackingMode: 'any',
  sgrMouseMode: true,
  sgrMousePixelsMode: false,
  applicationCursorKeysMode: false,
  kittyKeyboardFlags: 0,
  modifyOtherKeys: 0
}

// Mount the route's sender and gesture hooks together; no WebView is needed to record their writes.
export function sessionTerminalGestureMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  function mountGestureInput(hostCapabilities: readonly string[]): MountAdapter {
    return ({ client, effect }) => {
      const { useMobileSessionTerminalInput: useTerminalInput } = modules.load<{
        useMobileSessionTerminalInput: typeof useMobileSessionTerminalInput
      }>('mobile/src/session/use-mobile-session-terminal-input.ts')
      const takeover = modules.load<
        typeof import('../../../terminal/worker-terminal-takeover-report')
      >('mobile/src/terminal/worker-terminal-takeover-report.ts')
      // The per-client report window is module state; a fresh recording must not inherit one.
      takeover.resetWorkerTerminalTakeoverReportsForTest()
      const { useMobileSessionTerminalWebview } = modules.load<{
        useMobileSessionTerminalWebview: typeof useTerminalWebview
      }>('mobile/src/session/use-mobile-session-terminal-webview.ts')
      const { WorkspaceServerContext } = modules.load<{
        WorkspaceServerContext: typeof ServerContext
      }>('mobile/src/transport/workspace-server-context.ts')

      const buckets = { current: new Map<string, TerminalGestureInputBucket>() }
      const queues = { current: new Map<string, TerminalGestureInputQueue>() }
      const inFlight = { current: new Map<string, TerminalGestureInputQueue>() }
      const scope = mountFixture<MobileSessionTabSwitchingModel & MobileSessionFileActionsModel>({
        client,
        connState: 'connected',
        hostCapabilities,
        hostId: 'host-1',
        worktreeId: 'worktree-1',
        activeHandle: HANDLE,
        clientRef: { current: client },
        connStateRef: { current: 'connected' },
        deviceTokenRef: { current: DEVICE_TOKEN },
        activeHandleRef: { current: HANDLE },
        activeSessionTabTypeRef: { current: 'terminal' },
        pendingSelectionRef: { current: null },
        visibleTerminalHandles: [HANDLE],
        ptyModesRef: { current: new Map([[HANDLE, PTY_MODES]]) },
        terminalGestureInputBucketsRef: buckets,
        terminalGestureInputQueuesRef: queues,
        terminalGestureInputInFlightRef: inFlight,
        terminalUnsubsRef: { current: new Map() },
        hostQueryReplyInputSupportedRef: { current: false },
        hostProgramStatusSupportedRef: { current: false },
        getTerminalRef: () => undefined,
        showToast: (message: string, durationMs?: number) =>
          effect('toast', { message, durationMs: durationMs ?? null })
      })
      let input:
        | Pick<MobileSessionTerminalInputModel, 'handleTerminalInput' | 'handleClearTerminal'>
        | undefined
      function Harness(): null {
        const webview = useMobileSessionTerminalWebview(scope)
        input = useTerminalInput({ ...scope, ...webview })
        return null
      }
      const server = {
        client,
        state: 'connected',
        desktopCapabilities: [TERMINAL_ORDERED_INPUT_CAPABILITY]
      } as const
      const screen = screenMount(
        () =>
          createElement(WorkspaceServerContext.Provider, { value: server }, createElement(Harness)),
        effect
      )

      return {
        action(name, args) {
          if (name === 'mount') {
            return screen.mount()
          }
          if (name === 'gesture') {
            return input!.handleTerminalInput(HANDLE, String(args.bytes ?? WHEEL_REPORT))
          }
          if (name === 'clear') {
            const target: Terminal = { handle: HANDLE, title: 'zsh', isActive: true }
            return input!.handleClearTerminal(target)
          }
          throw new Error(`Unknown terminal gesture action: ${name}`)
        },
        state: () => ({
          queuedSequences: queues.current.get(HANDLE)?.sequenceCount ?? null,
          queuedBytes: queues.current.get(HANDLE)?.bytes ?? null,
          inFlight: inFlight.current.has(HANDLE),
          bucketTokens: buckets.current.get(HANDLE)?.tokens ?? null,
          crash: screen.crash()
        }),
        dispose: () => {
          takeover.resetWorkerTerminalTakeoverReportsForTest()
          screen.unmount()
        }
      }
    }
  }
  return {
    'session.terminal-gesture-input': mountGestureInput([]),
    'session.terminal-gesture-ordered-input': mountGestureInput([TERMINAL_ORDERED_INPUT_CAPABILITY])
  }
}
