import { ipcMain } from 'electron'
import { z } from 'zod'
import type {
  BrowserDataImportBrowser,
  BrowserDataImportResult,
  BrowserDataImportSource
} from '../../shared/browser-data-import'
import type {
  BrowserCookieImportResult,
  BrowserProfileCookieImportArgs
} from '../../shared/browser-workspace-types'
import { importCookiesIntoClientRoutePartition } from '../browser/browser-client-route-cookie-import'
import { getPairedRuntimeBrowserClientRouteIdentity } from '../browser/paired-runtime-browser-client-host-runtime'
import { isSafeBrowserProfileDirectory } from '../browser/browser-cookie-detection-types'
import { detectBrowserDataSources, importBrowserHistory } from '../browser/browser-history-import'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

const id = z.string().min(1).max(256)
const requestSchema = z.strictObject({
  browserFamily: id,
  browserProfile: id.refine(isSafeBrowserProfileDirectory),
  categories: z.strictObject({ history: z.boolean(), cookies: z.boolean() }),
  destination: z.union([
    z.strictObject({ profileId: id, sshTargetId: id.optional() }),
    z.strictObject({
      profileId: id,
      environmentId: id,
      profile: z
        .strictObject({
          id,
          label: z.string().max(256),
          scope: z.enum(['default', 'isolated', 'imported'])
        })
        .optional()
    })
  ])
})

export function registerBrowserDataImportHandlers(
  importProfileCookies: (
    request: BrowserDataImportSource & BrowserProfileCookieImportArgs
  ) => Promise<BrowserCookieImportResult>
): void {
  ipcMain.removeHandler('browser:session:detectDataSources')
  ipcMain.removeHandler('browser:session:importDataFromBrowser')
  ipcMain.handle(
    'browser:session:detectDataSources',
    async (event, environmentId: unknown): Promise<BrowserDataImportBrowser[] | null> => {
      if (
        !isTrustedBrowserRenderer(event.sender) ||
        !event.senderFrame ||
        event.senderFrame !== event.sender.mainFrame
      ) {
        return null
      }
      if (
        environmentId !== undefined &&
        (typeof environmentId !== 'string' ||
          !getPairedRuntimeBrowserClientRouteIdentity(environmentId))
      ) {
        return null
      }
      return detectBrowserDataSources()
    }
  )
  const running = new Set<string>()
  ipcMain.handle(
    'browser:session:importDataFromBrowser',
    async (event, request: unknown): Promise<BrowserDataImportResult> => {
      if (
        !isTrustedBrowserRenderer(event.sender) ||
        !event.senderFrame ||
        event.senderFrame !== event.sender.mainFrame
      ) {
        return { ok: false, reason: 'Not authorized.' }
      }
      const parsed = requestSchema.safeParse(request)
      if (!parsed.success) {
        return { ok: false, reason: 'Invalid browser import request.' }
      }
      const { categories, destination, ...source } = parsed.data
      if (!categories.cookies && !categories.history) {
        return { ok: false, reason: 'Select at least one type of data to import.' }
      }
      const route =
        'environmentId' in destination
          ? ['client', destination.environmentId]
          : destination.sshTargetId
            ? ['ssh', destination.sshTargetId]
            : ['local']
      const key = JSON.stringify([...route, destination.profileId])
      if (running.has(key)) {
        return { ok: false, reason: 'An import is already running for this profile.' }
      }
      running.add(key)
      try {
        const [history, cookies] = await Promise.all([
          categories.history
            ? importBrowserHistory(source).catch(() => ({
                ok: false as const,
                reason: 'error' as const
              }))
            : undefined,
          categories.cookies
            ? (async (): Promise<BrowserCookieImportResult> => {
                if ('environmentId' in destination) {
                  return (
                    (await importCookiesIntoClientRoutePartition({
                      ...source,
                      environmentId: destination.environmentId,
                      browserProfileId: destination.profileId,
                      profile: destination.profile
                    })) ?? {
                      ok: false,
                      reason: 'This server no longer opens pages on this device. Try again.'
                    }
                  )
                }
                return importProfileCookies({ ...source, ...destination })
              })().catch(() => ({
                ok: false as const,
                reason: 'Could not import cookies into this profile.'
              }))
            : undefined
        ])
        return { ok: true, history, cookies }
      } finally {
        running.delete(key)
      }
    }
  )
}
