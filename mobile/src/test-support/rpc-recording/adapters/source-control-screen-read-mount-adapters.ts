import { createElement } from 'react'
import { hookMount, performHookAction } from '../hook-mount'
import { projectMountedScreen, renderedElementProps, screenMount } from '../mounted-screen-tree'
import { mountFixture } from '../recorder-fixture-shape'
import { hostClientContextExposure, loadHostClientContext } from '../host-client-context-exposure'
import type { OperationExposure, operationModuleLoader } from '../operation-module-loader'
import type { MountAdapter } from '../recording-scenario'
import type { RpcClientContextValue } from '../../../transport/rpc-client-context-contract'
import type {
  MobileBranchCompareState,
  MobileBranchDiffPreviewState
} from '../../../source-control/mobile-source-control-screen-state'
import type {
  MobileGitBranchChangeEntry,
  MobileGitBranchCompareReply
} from '../../../source-control/git-compare-reply-schema'
import { actionTable } from '../action-table'

const HOST = 'host-1'
const WORKTREE = 'repo42::/p'

/** The commit list reads its reconnect handle through the context `client-context.tsx` keeps. */
export const sourceControlScreenReadMountExposures: readonly OperationExposure[] = [
  hostClientContextExposure
]

/** Mounted through the owning hook or screen, where each reply becomes visible. */
export function sourceControlScreenReadMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'source-control.changes-load': ({ client, effect }) => {
      const useLoaders = modules.load<
        typeof import('../../../source-control/use-mobile-source-control-loaders')
      >(
        'mobile/src/source-control/use-mobile-source-control-loaders.ts'
      ).useMobileSourceControlLoaders
      let loaders: ReturnType<typeof useLoaders>
      // Stable across renders: the mount effect keys on these callbacks.
      const reportActionError = (message: string | null): void =>
        effect('source-control.action-error', { message })
      const reportStatusLoadSuccess = (): void => effect('source-control.status-load-success', {})
      const hook = hookMount(() => {
        loaders = useLoaders({
          client,
          connState: 'connected',
          statusIdentityKey: `${HOST}:${WORKTREE}`,
          worktreeId: WORKTREE,
          setActionError: reportActionError,
          onStatusLoadSuccess: reportStatusLoadSuccess
        })
      })
      return {
        action: actionTable('changes load action', {
          mount: hook.mount,
          remount: hook.mount,
          unmount: hook.unmount,
          load: () => performHookAction(() => loaders.loadStatus())
        }),
        // The status load also loads the branch compare, so project both.
        state: () => ({
          screenState: loaders?.screenState ?? 'unmounted',
          branchCompareState: loaders?.branchCompareState ?? 'unmounted'
        }),
        dispose: hook.unmount
      }
    },
    'source-control.history-commit-files': ({ client, effect }) => {
      const List = modules.load<typeof import('../../../source-control/MobileGitHistoryList')>(
        'mobile/src/source-control/MobileGitHistoryList.tsx'
      ).MobileGitHistoryList
      const hostClientContext = loadHostClientContext(modules)
      const context = mountFixture<RpcClientContextValue>({
        acquire: () => client,
        release: () => {},
        getAllClients: () => [{ hostId: HOST, client }],
        subscribeHostState: () => () => {},
        forceReconnect: (hostId) => {
          effect('host-client.force-reconnect', { hostId })
          return Promise.resolve()
        }
      })
      const screen = screenMount(
        () =>
          createElement(
            hostClientContext.Provider,
            { value: context },
            createElement(List, {
              client,
              connState: 'connected',
              worktreeId: WORKTREE,
              hostId: HOST,
              bottomInset: 34
            })
          ),
        effect
      )
      return {
        action: actionTable('history commit action', {
          mount: () => screen.mount(),
          remount: () => screen.mount(),
          unmount: () => screen.unmount(),
          expand: () =>
            // An inert FlatList never calls `renderItem`, so render one row and press it.
            performHookAction(() => pressFirstCommit(screen.tree()))
        }),
        state: () => ({
          ...projectMountedScreen(screen),
          // The commit-compare reply is only drawn inside a row, so render the row to observe it.
          commitRow: projectFirstCommitRow(screen.tree())
        }),
        dispose: screen.unmount
      }
    },
    'source-control.branch-diff-preview': ({ client, effect }) => {
      const useOpeners = modules.load<
        typeof import('../../../source-control/use-mobile-source-control-openers')
      >(
        'mobile/src/source-control/use-mobile-source-control-openers.ts'
      ).useMobileSourceControlOpeners
      const mountedRef = { current: true }
      const busyActionRef: { current: string | null } = { current: null }
      let openers: ReturnType<typeof useOpeners>
      const hook = hookMount(() => {
        openers = useOpeners({
          client,
          connState: 'connected',
          hostId: HOST,
          worktreeId: WORKTREE,
          name: 'quirky',
          // Only the session origin previews in place; any other pushes a route instead.
          origin: 'session',
          embedded: true,
          branchCompareState: BRANCH_COMPARE_READY,
          mountedRef,
          busyActionRef,
          setActionError: (message) => effect('source-control.action-error', { message })
        })
      })
      return {
        action: actionTable('branch diff action', {
          mount: hook.mount,
          remount: hook.mount,
          unmount: hook.unmount,
          open: () => performHookAction(() => openers.openBranchDiff(BRANCH_ENTRY))
        }),
        // Highlighted lines render the diff and say nothing about the reply.
        state: () => ({ preview: projectBranchDiffPreview(openers?.branchDiffPreview) }),
        dispose: hook.unmount
      }
    }
  }
}

const BRANCH_ENTRY = mountFixture<MobileGitBranchChangeEntry>({
  path: 'src/app.ts',
  status: 'modified',
  added: 2,
  removed: 1
})

/** A compare the screen has already loaded, which is the precondition the diff open guards on. */
const BRANCH_COMPARE_READY: MobileBranchCompareState = {
  kind: 'ready',
  result: mountFixture<MobileGitBranchCompareReply>({
    summary: {
      baseRef: 'origin/main',
      baseOid: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      compareRef: 'feature',
      headOid: 'f0e1d2c3b4a5968778695a4b3c2d1e0f98765432',
      mergeBase: '0123456789abcdef0123456789abcdef01234567',
      changedFiles: 1,
      status: 'ready'
    },
    entries: [BRANCH_ENTRY]
  })
}

function projectBranchDiffPreview(preview: MobileBranchDiffPreviewState | null): unknown {
  if (!preview) {
    return 'unopened'
  }
  if (preview.kind === 'ready') {
    return { kind: 'ready', lines: preview.lines.length, truncated: preview.truncated }
  }
  return preview.kind === 'error'
    ? { kind: 'error', message: preview.message }
    : { kind: preview.kind }
}

type RenderedRow = { props?: { onPress?: () => void; children?: unknown } }
type CommitList = { data?: unknown; renderItem?: (row: { item: unknown }) => unknown }

/** The copy the first commit row carries, which is where an expanded commit's files are drawn. */
function projectFirstCommitRow(tree: unknown): unknown {
  const row = renderFirstCommit(tree)
  if (!row) {
    return 'unrendered'
  }
  const text: string[] = []
  collectElementText(row, text)
  return text
}

/** The first commit row the list rendered, pressed through the handler the screen gave it. */
function pressFirstCommit(tree: unknown): void {
  const press = findPressHandler(renderFirstCommit(tree))
  if (!press) {
    throw new Error('The history list rendered no commit to expand')
  }
  press()
}

/** An inert FlatList never calls `renderItem`. */
function renderFirstCommit(tree: unknown): unknown {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both members are read back optionally and guarded below; FlatList props are whatever the screen passed.
  const list = renderedElementProps(tree, 'FlatList')[0] as CommitList | undefined
  const rows = Array.isArray(list?.data) ? list.data : []
  const render = list?.renderItem
  return typeof render === 'function' && rows.length > 0 ? render({ item: rows[0] }) : null
}

/** The strings an unmounted element tree would draw, in render order. */
function collectElementText(node: unknown, text: string[]): void {
  if (typeof node === 'string') {
    text.push(node)
    return
  }
  if (typeof node === 'number') {
    text.push(String(node))
    return
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      collectElementText(child, text)
    }
    return
  }
  if (!node || typeof node !== 'object' || !('props' in node)) {
    return
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a React element's children are read back optionally and every shape is handled above.
  collectElementText((node as RenderedRow).props?.children, text)
}

/** First `onPress` in a rendered-but-unmounted element, depth first. */
function findPressHandler(node: unknown): (() => void) | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findPressHandler(child)
      if (found) {
        return found
      }
    }
    return null
  }
  if (!node || typeof node !== 'object' || !('props' in node)) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a React element's props are read back optionally and the handler is typeof-checked.
  const element = node as RenderedRow
  return typeof element.props?.onPress === 'function'
    ? element.props.onPress
    : findPressHandler(element.props?.children)
}
