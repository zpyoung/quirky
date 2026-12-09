import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/runtime-environment-revision'
import type { BrowserSlice, BrowserSliceGet, BrowserSliceSet } from './browser-slice-contract'
import type { BrowserCookieImportResult } from '../../../../../shared/browser-workspace-types'
import type {
  BrowserProfileImportFromBrowserResult,
  BrowserProfileClearDefaultCookiesResult
} from '../../../../../shared/runtime-types'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { selectExecutionHostDisplayLabel } from '@/lib/execution-host-display-label'
import {
  getBrowserSettingsHostId,
  getBrowserSettingsRuntimeEnvironmentId,
  browserImportStateForHostUpdate,
  retainCookieImportExecutionHost
} from './browser-host-state'
import { importSshPageCookies } from './browser-ssh-page-cookie-import'
import {
  clientHostCookieImportTarget,
  pageCookieImportHostId
} from './browser-page-cookie-import-route'
import { parseExecutionHostId } from '../../../../../shared/execution-host'

export function createBrowserCookieImportActions(
  set: BrowserSliceSet,
  get: BrowserSliceGet
): Pick<BrowserSlice, 'importCookiesFromBrowser' | 'clearDefaultSessionCookies'> {
  return {
    importCookiesFromBrowser: async (profileId, browserFamily, browserProfile?, pageRoute?) => {
      if (pageRoute?.kind === 'ssh') {
        return importSshPageCookies(get, pageRoute, () =>
          window.api.browser.sessionImportFromBrowser({
            profileId,
            browserFamily,
            browserProfile,
            sshTargetId: pageRoute.sshTargetId
          })
        )
      }
      const initialState = get()
      const hostId = pageCookieImportHostId(pageRoute) ?? getBrowserSettingsHostId(initialState)
      const executionHostLabel = selectExecutionHostDisplayLabel(initialState, hostId)
      const parsedHostId = parseExecutionHostId(hostId)
      const runtimeEnvironmentId =
        parsedHostId?.kind === 'runtime' ? parsedHostId.environmentId : null
      if (runtimeEnvironmentId) {
        set((state) =>
          browserImportStateForHostUpdate(state, hostId, {
            profileId,
            status: 'importing',
            summary: null,
            error: null
          })
        )
        // Why: tracked across the try so a failed fallback RPC still reports the machine it ran on.
        let ranOnClient = false
        try {
          // Why: client-hosted pages render on this desktop, so their logins live
          // here -- detecting and importing on the headless remote finds nothing.
          // A page's import never returns null, so it never falls back to the server's own store.
          const clientHostResult = await window.api.browser.sessionImportFromBrowserForClientHost({
            ...clientHostCookieImportTarget(
              initialState,
              runtimeEnvironmentId,
              profileId,
              pageRoute
            ),
            browserFamily,
            browserProfile
          })
          ranOnClient = clientHostResult != null
          const pairingRevision = captureRuntimeEnvironmentRequestRevision(runtimeEnvironmentId)
          const result: BrowserProfileImportFromBrowserResult =
            clientHostResult ??
            (await callRuntimeRpc<BrowserProfileImportFromBrowserResult>(
              { kind: 'environment', environmentId: runtimeEnvironmentId },
              'browser.profileImportFromBrowser',
              { profileId, browserFamily, browserProfile, supportsPartitionSkippedCookies: true },
              { timeoutMs: 30_000, expectedEnvironmentPairingRevision: pairingRevision }
            ))
          if (result.ok) {
            set((state) =>
              browserImportStateForHostUpdate(state, hostId, {
                profileId,
                status: 'success',
                summary: result.summary,
                error: null
              })
            )
            await get()
              .fetchBrowserSessionProfiles(hostId)
              .catch(() => {})
          } else {
            set((state) =>
              browserImportStateForHostUpdate(state, hostId, {
                profileId,
                status: 'error',
                summary: null,
                error: result.reason
              })
            )
          }
          return retainCookieImportExecutionHost(
            result,
            hostId,
            executionHostLabel,
            ranOnClient ? 'client' : 'remote'
          )
        } catch (err) {
          const reason = String((err as Error)?.message ?? err)
          set((state) =>
            browserImportStateForHostUpdate(state, hostId, {
              profileId,
              status: 'error',
              summary: null,
              error: reason
            })
          )
          return retainCookieImportExecutionHost(
            { ok: false as const, reason },
            hostId,
            executionHostLabel,
            ranOnClient ? 'client' : 'remote'
          )
        }
      }
      set((state) =>
        browserImportStateForHostUpdate(state, hostId, {
          profileId,
          status: 'importing',
          summary: null,
          error: null
        })
      )
      try {
        const result = (await window.api.browser.sessionImportFromBrowser({
          profileId,
          browserFamily,
          browserProfile
        })) as BrowserCookieImportResult
        if (result.ok) {
          get().recordFeatureInteraction?.('cookie-import')
          set((state) =>
            browserImportStateForHostUpdate(state, hostId, {
              profileId,
              status: 'success',
              summary: result.summary,
              error: null
            })
          )
          if (getBrowserSettingsHostId(get()) === hostId) {
            await get()
              .fetchBrowserSessionProfiles()
              .catch(() => {})
          }
        } else {
          set((state) =>
            browserImportStateForHostUpdate(state, hostId, {
              profileId,
              status: 'error',
              summary: null,
              error: result.reason
            })
          )
        }
        return retainCookieImportExecutionHost(result, hostId, executionHostLabel, 'client')
      } catch (err) {
        const reason = String((err as Error)?.message ?? err)
        set((state) =>
          browserImportStateForHostUpdate(state, hostId, {
            profileId,
            status: 'error',
            summary: null,
            error: reason
          })
        )
        return retainCookieImportExecutionHost(
          { ok: false as const, reason },
          hostId,
          executionHostLabel,
          'client'
        )
      }
    },

    clearDefaultSessionCookies: async () => {
      const hostId = getBrowserSettingsHostId(get())
      const runtimeEnvironmentId = getBrowserSettingsRuntimeEnvironmentId(get())
      if (runtimeEnvironmentId) {
        // The profile has two jars: this desktop's for This-device pages (where import lands)
        // and the server's for its own pages, phones and agents. Clearing it signs out of both.
        const [clientCleared, serverCleared] = await Promise.all([
          window.api.browser
            .sessionClearDefaultCookiesForClientHost({ environmentId: runtimeEnvironmentId })
            .catch(() => false),
          callRuntimeRpc<BrowserProfileClearDefaultCookiesResult>(
            { kind: 'environment', environmentId: runtimeEnvironmentId },
            'browser.profileClearDefaultCookies',
            undefined,
            { timeoutMs: 15_000 }
          ).then(
            (result) => result.cleared,
            () => false
          )
        ])
        if ((clientCleared || serverCleared) && getBrowserSettingsHostId(get()) === hostId) {
          await get()
            .fetchBrowserSessionProfiles()
            .catch(() => {})
        }
        return clientCleared !== false && serverCleared
      }
      try {
        const ok = await window.api.browser.sessionClearDefaultCookies()
        if (ok && getBrowserSettingsHostId(get()) === hostId) {
          get().recordFeatureInteraction?.('cookie-import')
          await get().fetchBrowserSessionProfiles()
        }
        return ok
      } catch {
        return false
      }
    }
  }
}
