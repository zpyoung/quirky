import { hookScreenMount } from '../mounted-screen-tree'
import { mountFixture } from '../recorder-fixture-shape'
import type { operationModuleLoader } from '../operation-module-loader'
import type { MountAdapter } from '../recording-scenario'
import type { MobileDisplayMode } from '../../../session/mobile-session-route-types'
import { actionTable } from '../action-table'

const HANDLE = 'terminal-1'

/** Viewport and token start empty so a scenario can record a send without them. */
export function sessionTerminalDisplayModeMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'session.terminal-display-mode': ({ client, effect }) => {
      const useStreamDisplay = modules.load<
        typeof import('../../../session/use-mobile-session-terminal-stream-display')
      >(
        'mobile/src/session/use-mobile-session-terminal-stream-display.ts'
      ).useMobileSessionTerminalStreamDisplay

      const terminalModes = new Map<string, MobileDisplayMode>()
      const viewportRef: { current: { cols: number; rows: number } | null } = { current: null }
      const deviceTokenRef: { current: string | null } = { current: null }
      let display: ReturnType<typeof useStreamDisplay> | undefined
      const screen = hookScreenMount(() => {
        display = useStreamDisplay(
          mountFixture<Parameters<typeof useStreamDisplay>[0]>({
            client,
            activeHandle: HANDLE,
            coveredStreamRevision: 0,
            terminalModes,
            deviceTokenRef,
            viewportRef,
            terminalUnsubsRef: { current: new Map() },
            subscribingHandlesRef: { current: new Set() },
            leaseOnlyHandlesRef: { current: new Set() },
            initializedHandlesRef: { current: new Set() },
            webReadyHandlesRef: { current: new Set([HANDLE]) },
            activeSessionTab: { id: 'tab-1', type: 'terminal' },
            nativeChatInputLeaseReady: false,
            showNativeChat: false,
            unsubscribeTerminal: (handle: string) => effect('unsubscribe-terminal', { handle }),
            subscribeToTerminal: (handle: string) => {
              effect('subscribe-terminal', { handle })
              return true
            }
          })
        )
      }, effect)

      return {
        action: actionTable('terminal display-mode action', {
          mount: (args) => {
            // Declared by the scenario, never by this stub: both are recorded params.
            deviceTokenRef.current = typeof args.deviceToken === 'string' ? args.deviceToken : null
            const viewport = args.viewport
            if (viewport !== undefined) {
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scenario declares this argument as the `{cols, rows}` pair the hook forwards.
              viewportRef.current = viewport as { cols: number; rows: number } | null
            }
            for (const [handle, mode] of Object.entries(args.modes ?? {})) {
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scenario declares the stored mode the toggle reads.
              terminalModes.set(handle, mode as MobileDisplayMode)
            }
            return screen.mount()
          },
          toggle: (args) => display!.toggleDisplayMode(String(args.handle ?? HANDLE))
        }),
        state: () => ({
          inFlight: [...(display?.toggleInFlightRef.current ?? [])].sort(),
          viewport: viewportRef.current,
          crash: screen.crash()
        }),
        dispose: screen.unmount
      }
    }
  }
}
