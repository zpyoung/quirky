import { z } from 'zod'
import {
  CHROME_EXTENSION_ID_PATTERN,
  type BrowserExtensionEntry
} from '../../../../shared/browser-extensions'

const extensionId = z.string().regex(CHROME_EXTENSION_ID_PATTERN)
export const managementCalls = [
  z.strictObject({ method: z.literal('management.getSelf'), args: z.tuple([]) }),
  z.strictObject({ method: z.literal('management.getAll'), args: z.tuple([]) }),
  z.strictObject({ method: z.literal('management.get'), args: z.tuple([extensionId]) }),
  z.strictObject({
    method: z.literal('management.setEnabled'),
    args: z.tuple([extensionId, z.boolean()])
  })
] as const

export type ManagementCall = z.infer<(typeof managementCalls)[number]>
export type ManagementOwner = {
  list: () => Promise<BrowserExtensionEntry[]>
  disable: (id: string, authorized: () => boolean) => Promise<void>
}

function describe(entry: BrowserExtensionEntry, loaded: Electron.Extension | null) {
  const { id, name, version, permissions, hostPermissions } = entry
  const manifest = loaded?.manifest
  const text = (key: string) => {
    const value: unknown = manifest?.[key]
    return typeof value === 'string' ? value : undefined
  }
  const enabled = entry.enabled && loaded !== null
  const options =
    text('options_page') ??
    (typeof manifest?.options_ui?.page === 'string' ? manifest.options_ui.page : undefined)
  const base = `chrome-extension://${id}/`
  const packageUrl = (path: string) => {
    try {
      const url = new URL(path, base).href
      return url.startsWith(base) ? url : ''
    } catch {
      return ''
    }
  }
  const manifestIcons: unknown = manifest?.icons
  const icons =
    manifestIcons && typeof manifestIcons === 'object'
      ? Object.entries(manifestIcons).flatMap(([key, path]) => {
          const size = Number(key)
          const url = typeof path === 'string' ? packageUrl(path) : ''
          return Number.isSafeInteger(size) && size > 0 && url ? [{ size, url }] : []
        })
      : []
  return {
    id,
    name,
    version,
    permissions: permissions.filter((permission) => permission !== 'nativeMessaging'),
    hostPermissions,
    shortName: text('short_name') ?? name,
    description: text('description') ?? '',
    versionName: text('version_name'),
    homepageUrl: text('homepage_url'),
    optionsUrl: options ? packageUrl(options) : '',
    ...(icons.length ? { icons } : {}),
    enabled,
    mayDisable: true,
    ...(!enabled ? { mayEnable: !entry.enabled, disabledReason: 'unknown' } : {}),
    isApp: false,
    offlineEnabled: manifest?.offline_enabled === true,
    type: 'extension',
    installType: 'normal'
  }
}

export async function dispatchManagement(
  call: ManagementCall,
  caller: string,
  owner: ManagementOwner,
  extensions: Pick<Electron.Extensions, 'getExtension'>,
  authorized: () => boolean
) {
  const entries = await owner.list()
  if (!authorized()) {
    return { ok: false, error: 'Extension API request was refused' }
  }
  if (call.method === 'management.getAll') {
    return {
      ok: true,
      value: entries.map((entry) => describe(entry, extensions.getExtension(entry.id)))
    }
  }
  const id = call.method === 'management.getSelf' ? caller : call.args[0]
  const entry = entries.find((candidate) => candidate.id === id)
  if (!entry) {
    return { ok: false, error: `Failed to find extension with id ${id}.` }
  }
  if (call.method !== 'management.setEnabled') {
    return { ok: true, value: describe(entry, extensions.getExtension(id)) }
  }
  if (id === caller) {
    return { ok: false, error: 'An extension cannot enable or disable itself' }
  }
  if (call.args[1] === entry.enabled) {
    return { ok: true, value: undefined }
  }
  // A worker fetch does not prove a Chrome user gesture. The browser UI still owns enabling.
  if (call.args[1]) {
    return { ok: false, error: 'This function must be called during a user gesture' }
  }
  await owner.disable(id, authorized)
  return { ok: true, value: undefined }
}
