import { hookScreenMount } from '../mounted-screen-tree'
import { mountFixture } from '../recorder-fixture-shape'
import type { operationModuleLoader } from '../operation-module-loader'
import type { MountAdapter } from '../recording-scenario'
import type { TerminalModes } from '../../../terminal/terminal-webview-contract'
import type {
  Terminal,
  TerminalGestureInputBucket,
  TerminalGestureInputQueue
} from '../../../session/mobile-session-route-types'
import { actionTable } from '../action-table'

const HANDLE = 'terminal-1'
const DEVICE_TOKEN = 'device-token-1'
/** A two-finger scroll as the WebView bridge reports it: one SGR wheel sequence. */
const WHEEL_REPORT = '[<64;10;5M'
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

/** No webview ref is substituted; state is the hook's queue accounting. */
export function sessionTerminalGestureMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'session.terminal-gesture-input': ({ client, effect }) => {
      const useTerminalInput = modules.load<
        typeof import('../../../session/use-mobile-session-terminal-input')
      >('mobile/src/session/use-mobile-session-terminal-input.ts').useMobileSessionTerminalInput
      const takeover = modules.load<
        typeof import('../../../terminal/worker-terminal-takeover-report')
      >('mobile/src/terminal/worker-terminal-takeover-report.ts')
      // The per-client report window is module state; a fresh recording must not inherit one.
      takeover.resetWorkerTerminalTakeoverReportsForTest()

      const buckets = { current: new Map<string, TerminalGestureInputBucket>() }
      const queues = { current: new Map<string, TerminalGestureInputQueue>() }
      const inFlight = { current: new Set<string>() }
      let input: ReturnType<typeof useTerminalInput> | undefined
      const screen = hookScreenMount(() => {
        input = useTerminalInput(
          mountFixture<Parameters<typeof useTerminalInput>[0]>({
            client,
            connState: 'connected',
            activeHandle: HANDLE,
            clientRef: { current: client },
            connStateRef: { current: 'connected' },
            deviceTokenRef: { current: DEVICE_TOKEN },
            activeHandleRef: { current: HANDLE },
            activeSessionTabTypeRef: { current: 'terminal' },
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
        )
      }, effect)

      return {
        action: actionTable('terminal gesture action', {
          mount: () => screen.mount(),
          gesture: (args) => input!.handleTerminalInput(HANDLE, String(args.bytes ?? WHEEL_REPORT)),
          clear: () => {
            const target: Terminal = { handle: HANDLE, title: 'zsh', isActive: true }
            return input!.handleClearTerminal(target)
          }
        }),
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
}
