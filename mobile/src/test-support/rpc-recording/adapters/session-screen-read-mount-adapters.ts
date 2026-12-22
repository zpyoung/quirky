import { hookMount, performHookAction, nextState } from '../hook-mount'
import type {
  FileDocState,
  MarkdownDocState,
  MobileSessionTab
} from '../../../session/mobile-session-route-types'
import type { TerminalRecord } from '../../../session/mobile-terminal-records'
import { mountFixture } from '../recorder-fixture-shape'
import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { actionTable } from '../action-table'

const WORKSPACE = 'workspace-1'
const HANDLE = 'terminal-1'
const DEVICE_TOKEN = 'device-token-1'

/** What the open session screen reads. Fixtures supply only the members each hook destructures. */
export function sessionScreenReadMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'session.tab-documents': ({ client }) => {
      const useReaders = modules.load<
        typeof import('../../../session/use-mobile-session-document-readers')
      >('mobile/src/session/use-mobile-session-document-readers.ts').useMobileSessionDocumentReaders
      let markdownDocs = new Map<string, MarkdownDocState>()
      let fileDocs = new Map<string, FileDocState>()
      let readers: ReturnType<typeof useReaders>
      const hook = hookMount(() => {
        readers = useReaders(
          mountFixture<Parameters<typeof useReaders>[0]>({
            worktreeId: WORKSPACE,
            client,
            markdownDocsRef: {
              get current() {
                return markdownDocs
              }
            },
            setMarkdownDocs: (update) => {
              markdownDocs = nextState(update, markdownDocs)
            },
            setFileDocs: (update) => {
              fileDocs = nextState(update, fileDocs)
            }
          })
        )
      })
      hook.mount()
      return {
        action: actionTable('document action', {
          markdown: (args) =>
            performHookAction(() =>
              readers.readMarkdownTab(
                mountFixture<Parameters<typeof readers.readMarkdownTab>[0]>({
                  type: 'markdown',
                  id: 'tab-md',
                  relativePath: 'docs/readme.md',
                  isDirty: args.dirty === true
                })
              )
            ),
          file: (args) =>
            performHookAction(() =>
              readers.readFileTab(
                mountFixture<Parameters<typeof readers.readFileTab>[0]>({
                  type: 'file',
                  id: 'tab-file',
                  relativePath: 'src/app.ts',
                  ...(args.diff === true ? { diffSource: 'staged' as const } : {})
                })
              )
            )
        }),
        state: () => ({
          markdown: Object.fromEntries(markdownDocs),
          file: Object.fromEntries(fileDocs)
        }),
        dispose: hook.unmount
      }
    },
    'session.terminal-inventory': ({ client, effect }) => {
      const useList = modules.load<
        typeof import('../../../session/use-mobile-session-terminal-list')
      >('mobile/src/session/use-mobile-session-terminal-list.ts').useMobileSessionTerminalList
      let terminals: TerminalRecord[] = []
      const terminalsRef: { current: TerminalRecord[] } = { current: [] }
      const sessionTabsRef: { current: MobileSessionTab[] } = { current: [] }
      const unsubs = new Map<string, () => void>([[HANDLE, () => {}]])
      let listModel: ReturnType<typeof useList>
      const hook = hookMount(() => {
        listModel = useList(
          mountFixture<Parameters<typeof useList>[0]>({
            hostId: 'host-1',
            worktreeId: WORKSPACE,
            client,
            setTerminals: (update) => {
              terminals = nextState(update, terminals)
            },
            terminalsRef,
            sessionTabsRef,
            setTerminalKeyboardMetrics: () => {},
            setTerminalModes: () => {},
            ptyModesRef: { current: new Map() },
            terminalCwdRef: { current: new Map() },
            subscribeSeqRef: { current: new Map() },
            initialModesSeenRef: { current: new Set() },
            webReadyHandlesRef: { current: new Set() },
            terminalRefs: { current: new Map() },
            terminalUnsubsRef: { current: unsubs },
            initializedHandlesRef: { current: new Set([HANDLE]) },
            viewportResubscribeBudgetRef: {
              current: {
                forget: (handle: string) => effect('forget-viewport-budget', { handle }),
                notifyListedHandles: () => {}
              }
            },
            activeHandleRef: { current: HANDLE },
            showNativeChatRef: { current: false },
            unsubscribeTerminal: (handle: string) => effect('unsubscribe-terminal', { handle }),
            nativeChatStream: { notifyListedHandles: () => {} },
            bufferedTerminalDraftState: { pruneDrafts: () => {} }
          })
        )
      })
      hook.mount()
      return {
        action: (name) =>
          performHookAction(() =>
            listModel.fetchTerminals(name === 'no-empty' ? { allowEmptyLoaded: false } : {})
          ),
        state: () => ({ terminals, known: terminalsRef.current }),
        dispose: hook.unmount
      }
    },
    'session.native-chat-readability': ({ client }) => {
      const useReadability = modules.load<
        typeof import('../../../session/use-mobile-native-chat-readability')
      >('mobile/src/session/use-mobile-native-chat-readability.ts').useMobileNativeChatReadability
      let readable = false
      let worktreeId = `repo-1::/w`
      const hook = hookMount(() => {
        readable = useReadability(client, worktreeId)
      })
      return {
        action: actionTable('readability action', {
          mount: hook.mount,
          reroute: () => {
            worktreeId = 'repo-2::/w'
            return hook.update()
          }
        }),
        state: () => ({ readable, worktreeId }),
        dispose: hook.unmount
      }
    },
    'session.native-chat-stop': ({ client, effect }) => {
      const useStop = modules.load<typeof import('../../../session/use-mobile-native-chat-stop')>(
        'mobile/src/session/use-mobile-native-chat-stop.ts'
      ).useMobileNativeChatStop
      const errors: string[] = []
      let stop: () => void
      let enabled = true
      const hook = hookMount(() => {
        stop = useStop(
          mountFixture<Parameters<typeof useStop>[0]>({
            client,
            enabled,
            handleRef: { current: HANDLE },
            deviceTokenRef: { current: DEVICE_TOKEN },
            streamIdentity: 'stream-1',
            cancelPending: () => effect('cancel-pending', {}),
            onSendError: (message: string) => errors.push(message)
          })
        )
      })
      hook.mount()
      return {
        action: actionTable('stop action', {
          stop: () => performHookAction(() => stop()),
          leave: () => {
            enabled = false
            return hook.update()
          }
        }),
        state: () => ({ errors: [...errors] }),
        dispose: hook.unmount
      }
    }
  }
}
