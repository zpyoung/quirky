import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as Fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { nextBrowserPageZoomLevel } from '../../shared/browser-page-zoom'

const readFailure = vi.hoisted(() => ({ path: '' }))

vi.mock('electron', () => ({ app: {} }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>()
  return {
    ...fs,
    openSync: (path: Parameters<typeof fs.openSync>[0], flags: string | number, mode?: number) => {
      if (path === readFailure.path) {
        throw Object.assign(new Error('Synthetic read error'), { code: 'EIO' })
      }
      return fs.openSync(path, flags, mode)
    }
  }
})

const origin = 'https://example.test'
const otherOrigin = 'https://other.test'
const permissionsName = 'browser-site-permissions.json'
let directory: string
let path: string

async function restart(ownerDirectory = directory) {
  // Reload the singletons so restart assertions read persisted state, not the old cache.
  vi.resetModules()
  const permissions = await import('./browser-site-permission-store')
  const display = await import('./browser-site-display-store')
  permissions.configureBrowserSitePermissionStore(ownerDirectory)
  display.configureBrowserSiteDisplayStore(ownerDirectory)
  return { permissions, display }
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'quirky-browser-site-store-'))
  path = join(directory, permissionsName)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  readFailure.path = ''
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

it('initializes only an absent primary and keeps a different owner directory separate', async () => {
  const { permissions } = await restart()
  expect(permissions.listBrowserSitePermissions('default')).toEqual([])
  expect(existsSync(path)).toBe(false)

  permissions.setBrowserSitePermissionDecisions('default', origin, ['camera'], 'allow')
  expect(existsSync(`${path}.bak`)).toBe(false)
  const ownerBytes = readFileSync(path)

  const otherDirectory = join(directory, 'second-owner')
  const other = await restart(otherDirectory)
  expect(other.permissions.listBrowserSitePermissions('default')).toEqual([])
  other.permissions.setBrowserSitePermissionDecisions('default', origin, ['camera'], 'block')
  const restarted = await restart()
  expect(restarted.permissions.getBrowserSitePermissionDecision('default', origin, 'camera')).toBe(
    'allow'
  )
  expect(readFileSync(path)).toEqual(ownerBytes)
  expect(JSON.parse(readFileSync(join(otherDirectory, permissionsName), 'utf8'))).toEqual({
    version: 1,
    profiles: { default: { [origin]: { camera: 'block' } } }
  })
})

it('lists web and external-app answers without advertising archived file site answers', async () => {
  const bytes = JSON.stringify({
    version: 1,
    profiles: {
      default: {
        'file://': { camera: 'allow', 'external-app:test': 'allow' },
        'file:///scratch/empty.html': { microphone: 'allow' },
        [origin]: { camera: 'allow' }
      }
    }
  })
  writeFileSync(path, bytes)
  const { permissions } = await restart()

  expect(permissions.listBrowserSitePermissions('default')).toEqual([
    { origin: 'file://', decisions: { 'external-app:test': 'allow' } },
    { origin, decisions: { camera: 'allow' } }
  ])
  expect(readFileSync(path, 'utf8')).toBe(bytes)
  expect(existsSync(`${path}.bak`)).toBe(false)
})

it('does not replace a dangling link as though the primary were absent', async () => {
  const target = join(directory, 'missing.json')
  symlinkSync(target, path)
  const { permissions } = await restart()
  permissions.setBrowserSitePermissionDecisions('default', origin, ['camera'], 'allow')
  expect(readlinkSync(path)).toBe(target)
  expect(existsSync(target)).toBe(false)
  expect(existsSync(`${path}.bak`)).toBe(false)
})

it('does not overwrite a temporarily unreadable file, including with a warm read cache', async () => {
  const profiles = {
    default: {
      [origin]: { camera: 'block', microphone: 'allow', 'future-permission': 'block' },
      [otherOrigin]: { 'external-app:test': 'allow' }
    },
    work: { [origin]: { location: 'allow' } }
  }
  const bytes = Buffer.from(`${JSON.stringify({ version: 1, profiles })}\n`)
  writeFileSync(path, bytes)
  const { permissions } = await restart()
  expect(permissions.getBrowserSitePermissionDecision('default', origin, 'camera')).toBe('block')

  readFailure.path = path
  permissions.setBrowserSitePermissionDecisions('default', origin, ['camera'], 'allow')
  permissions.forgetBrowserSitePermissions('work')
  expect(permissions.getBrowserSitePermissionDecision('default', origin, 'camera')).toBeUndefined()
  expect(readFileSync(path)).toEqual(bytes)
  expect(existsSync(`${path}.bak`)).toBe(false)

  readFailure.path = ''
  permissions.setBrowserSitePermissionDecisions('default', origin, ['camera'], 'allow')
  permissions.setBrowserSitePermissionDecisions('default', origin, ['microphone'], null)
  const restarted = await restart()
  expect(restarted.permissions.listBrowserSitePermissions('default')).toEqual([
    { origin, decisions: { camera: 'allow' } },
    { origin: otherOrigin, decisions: { 'external-app:test': 'allow' } }
  ])
  expect(restarted.permissions.getBrowserSitePermissionDecision('work', origin, 'location')).toBe(
    'allow'
  )
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
    version: 1,
    profiles: {
      default: {
        [origin]: { camera: 'allow', 'future-permission': 'block' },
        [otherOrigin]: profiles.default[otherOrigin]
      },
      work: profiles.work
    }
  })
})

it.each([
  ['JSON syntax', Buffer.from('{"version":1,"profiles":\r\n')],
  ['malformed UTF-8', Buffer.from([0x7b, 0xff, 0x7d])],
  ['profile map', Buffer.from('{"version":1,"profiles":[]}')],
  ['nested site map', Buffer.from('{"version":1,"profiles":{"default":[]}}')],
  [
    'nested decisions',
    Buffer.from('{"version":1,"profiles":{"default":{"https://example.test":null}}}')
  ],
  ['unrecognized version', Buffer.from('{"version":2,"profiles":{}}')]
])('preserves %s failures and never replaces existing backup bytes', async (_failure, bytes) => {
  const { permissions } = await restart()
  writeFileSync(path, bytes)
  permissions.setBrowserSitePermissionDecisions('default', origin, ['camera'], 'allow')
  expect(readFileSync(path)).toEqual(bytes)
  expect(readFileSync(`${path}.bak`)).toEqual(bytes)

  const repaired = { version: 1, profiles: { work: { [origin]: { location: 'block' } } } }
  writeFileSync(path, JSON.stringify(repaired))
  permissions.setBrowserSitePermissionDecisions('default', origin, ['camera'], 'allow')
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
    version: 1,
    profiles: { ...repaired.profiles, default: { [origin]: { camera: 'allow' } } }
  })

  const nextFailure = Buffer.from('{"version":')
  writeFileSync(path, nextFailure)
  permissions.forgetBrowserSitePermissions('work')
  expect(readFileSync(path)).toEqual(nextFailure)
  expect(readFileSync(`${path}.bak`)).toEqual(bytes)
})

it('updates and forgets only the selected display fields and profile', async () => {
  const displayPath = join(directory, 'browser-site-display.json')
  const zoomLevel = nextBrowserPageZoomLevel(0, 'in')
  const profiles = {
    default: {
      [origin]: { colorScheme: 'dark', zoomLevel, futureStyle: true },
      [otherOrigin]: { colorScheme: 'light' }
    },
    work: { [origin]: { colorScheme: 'dark' } }
  }
  writeFileSync(displayPath, JSON.stringify({ version: 1, profiles }))
  const { display } = await restart()
  display.updateBrowserSiteDisplay('default', origin, { colorScheme: undefined })
  display.forgetBrowserSiteDisplay('work')

  const restarted = await restart()
  expect(restarted.display.getBrowserSiteDisplay('default', origin)).toEqual({ zoomLevel })
  expect(restarted.display.getBrowserSiteDisplay('default', otherOrigin)).toEqual({
    colorScheme: 'light'
  })
  expect(restarted.display.getBrowserSiteDisplay('work', origin)).toEqual({})
  expect(JSON.parse(readFileSync(displayPath, 'utf8'))).toEqual({
    version: 1,
    profiles: { default: { ...profiles.default, [origin]: { zoomLevel, futureStyle: true } } }
  })
})
