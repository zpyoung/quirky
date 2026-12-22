import type { Dispatch, SetStateAction } from 'react'
import type { MountAdapter } from '../recording-scenario'
import { hookMount, performHookAction, nextState } from '../hook-mount'
import type { operationModuleLoader } from '../operation-module-loader'
import { actionTable } from '../action-table'

const WORKTREE_ID = 'worktree-1'
const PAGE_ID = 'page-1'
const LAYOUT = { width: 390, height: 700, pageX: 0, pageY: 0 }
const FRAME_METADATA = { deviceWidth: 390, deviceHeight: 700, pageScaleFactor: 1 }

/** Mounted over the real page-request hook so the send is recorded. */
export function browserMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'browser.page-commands': ({ client, effect }) => {
      const useRequest = modules.load<typeof import('../../../browser/use-mobile-browser-request')>(
        'mobile/src/browser/use-mobile-browser-request.ts'
      ).useMobileBrowserRequest
      const useCommands = modules.load<
        typeof import('../../../browser/use-mobile-browser-commands')
      >('mobile/src/browser/use-mobile-browser-commands.ts').useMobileBrowserCommands
      const busyRef = { current: false }
      let busy = false
      let error: string | null = null
      let dialog: { dialogType: string; message: string } | null = null
      let keyboardValue = 'hello'
      let pointerModifiers: string[] = []
      // React's own setter shape, so the recorder reads an updater the way the hook writes one.
      const setter =
        <T>(read: () => T, write: (value: T) => void): Dispatch<SetStateAction<T>> =>
        (next) =>
          write(nextState(next, read()))
      let commands: ReturnType<typeof useCommands>
      const hook = hookMount(() => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder supplies plain setters where the hook declares React dispatchers.
        const { pageParams, sendBrowserRequest } = useRequest({
          busyRef,
          client,
          pageId: PAGE_ID,
          setBusy: setter(
            () => busy,
            (value) => {
              busy = value
            }
          ),
          setError: setter(
            () => error,
            (value) => {
              error = value
            }
          ),
          worktreeId: WORKTREE_ID
        } as unknown as Parameters<typeof useRequest>[0])
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder supplies only the refs, setters and geometry the commands hook reads.
        commands = useCommands({
          client,
          frameMetadataRef: { current: FRAME_METADATA },
          isInputBlocked: () => dialog !== null,
          keyboardValue,
          layoutRef: { current: LAYOUT },
          onToast: (message: string) => effect('toast', { message }),
          pageParams,
          pointerModifiers,
          sendBrowserRequest,
          setDialog: setter(
            () => dialog,
            (value) => {
              dialog = value
            }
          ),
          setError: setter(
            () => error,
            (value) => {
              error = value
            }
          ),
          setKeyboardValue: setter(
            () => keyboardValue,
            (value) => {
              keyboardValue = value
            }
          ),
          setPointerModifiers: setter(
            () => pointerModifiers,
            (value) => {
              pointerModifiers = value
            }
          ),
          zoomRef: { current: { scale: 1, offsetX: 0, offsetY: 0 } }
        } as unknown as Parameters<typeof useCommands>[0])
      })
      return {
        action: actionTable('browser command action', {
          mount: hook.mount,
          'keyboard-text': () => performHookAction(() => commands.sendKeyboardText()),
          keypress: (args) =>
            performHookAction(() => commands.sendKeypress(String(args.key ?? 'Enter'))),
          dialog: (args) =>
            performHookAction(() =>
              commands.sendDialogCommand(
                args.accept === false ? 'browser.dialogDismiss' : 'browser.dialogAccept'
              )
            ),
          wheel: () => performHookAction(() => commands.sendWheel({ x: 40, y: 80 }, 0, 120, 1)),
          click: (args) =>
            performHookAction(() =>
              commands.sendPointerClick(
                { x: 40, y: 80 },
                args.button === 'right' ? 'right' : 'left'
              )
            )
        }),
        state: () => ({
          busy,
          error,
          dialog,
          keyboardValue,
          pointerModifiers: [...pointerModifiers]
        }),
        dispose: hook.unmount
      }
    }
  }
}
