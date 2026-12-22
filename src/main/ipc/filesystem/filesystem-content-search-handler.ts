import { ipcMain } from 'electron'
import type { SearchOptions, SearchResult } from '../../../shared/code-search-types'
import { throwIfSignalAborted, waitForPromiseWithSignal } from '../../../shared/abort-signal-reason'
import { SshHostNotServedError } from '../../providers/ssh-host-not-served-error'
import { resolveDesktopAuthorizedPath } from '../local-file-access-resolution'
import { createSenderScopedRequestCancellations } from '../sender-scoped-request-cancellation'
import { stopBundledRipgrep } from '../../ripgrep/bundled-ripgrep-stop'
import { runBundledRipgrepTextSearch } from '../../ripgrep/bundled-ripgrep-text-search'
import type { FilesystemHandlerContext } from './filesystem-handler-context'

export function registerFilesystemContentSearchHandler(context: FilesystemHandlerContext): void {
  const { store, activeTextSearches } = context
  const searches = createSenderScopedRequestCancellations()
  ipcMain.handle('fs:cancelSearch', (event, args: { requestToken: string }) => {
    searches.cancel(event, args.requestToken)
  })

  ipcMain.handle(
    'fs:search',
    async (
      event,
      args: SearchOptions & { connectionId?: string; requestToken?: string }
    ): Promise<SearchResult> => {
      const controller = searches.begin(event, args.requestToken)
      const signal = controller?.signal
      const { requestToken: _requestToken, connectionId: _connectionId, ...options } = args
      try {
        throwIfSignalAborted(signal)
        if (args.connectionId) {
          throw new SshHostNotServedError(args.connectionId)
        }
        const rootPath = await waitForPromiseWithSignal(
          resolveDesktopAuthorizedPath(args.rootPath, store),
          signal
        )
        throwIfSignalAborted(signal)
        const searchKey = `${event.sender.id}:${rootPath}`

        const previousChild = activeTextSearches.get(searchKey)
        if (previousChild) {
          stopBundledRipgrep(previousChild)
        }
        return await runBundledRipgrepTextSearch({
          options,
          rootPath,
          resultRootPath: args.rootPath,
          signal,
          onSpawn: (child) => {
            activeTextSearches.set(searchKey, child)
            return () => {
              if (activeTextSearches.get(searchKey) === child) {
                activeTextSearches.delete(searchKey)
              }
            }
          }
        })
      } finally {
        searches.finish(event, args.requestToken, controller)
      }
    }
  )
}
