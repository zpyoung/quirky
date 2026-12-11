import { app } from 'electron'
import { access, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { getSecretStore } from '../../shared/secret-store'
import { writeSecureFile } from '../../shared/secure-file'
import { canProtectBrowserData } from './browser-data-encryption'
import type { CookieClearPartitionKey } from './browser-cookie-import-clear'
import { normalizeCookiePartitionSite } from './browser-cookie-source-partition'

const SNAPSHOT_FORMAT = 'quirky-browser-session-cookies-v1'
const PARTITIONED_SNAPSHOT_FORMAT = 'quirky-browser-session-cookies-v2'
const SNAPSHOT_DIRECTORY = 'browser-session-cookies'

/** A session cookie as Electron lists it; no expiry, so Chromium never writes it to disk itself. */
export type SavedSessionCookie = {
  name: string
  value: string
  domain: string
  hostOnly: boolean
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite: 'unspecified' | 'no_restriction' | 'lax' | 'strict'
  partitionKey?: CookieClearPartitionKey
}

let profileDirectory: string | null = null

export function configureBrowserSessionCookieSnapshots(directory: string): void {
  profileDirectory = directory
}

export function sessionCookieSnapshotPath(partition: string): string {
  return join(
    profileDirectory ?? app.getPath('userData'),
    SNAPSHOT_DIRECTORY,
    `${encodeURIComponent(partition)}.json`
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const SAME_SITE_VALUES = new Set(['unspecified', 'no_restriction', 'lax', 'strict'])

export function isSavedSessionCookie(value: unknown): value is SavedSessionCookie {
  const partition = isRecord(value) ? value.partitionKey : undefined
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    value.name.length > 0 &&
    typeof value.value === 'string' &&
    typeof value.domain === 'string' &&
    value.domain.length > 0 &&
    typeof value.hostOnly === 'boolean' &&
    typeof value.path === 'string' &&
    value.path.startsWith('/') &&
    typeof value.secure === 'boolean' &&
    typeof value.httpOnly === 'boolean' &&
    typeof value.sameSite === 'string' &&
    SAME_SITE_VALUES.has(value.sameSite) &&
    (partition === undefined ||
      (isRecord(partition) &&
        typeof partition.topLevelSite === 'string' &&
        normalizeCookiePartitionSite(partition.topLevelSite) === partition.topLevelSite &&
        typeof partition.hasCrossSiteAncestor === 'boolean'))
  )
}

export function canSealSessionCookies(): Promise<boolean> {
  return canProtectBrowserData()
}

/**
 * A missing file, or one that isn't JSON, reads as no saved cookies: nothing could ever read those
 * bytes, so live cookies may replace them. null means a file that might read on a later launch (an
 * I/O error, a newer format, a refused decrypt, unusable rows): it must be left alone.
 */
export async function readSessionCookieSnapshot(
  filePath: string
): Promise<SavedSessionCookie[] | null> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    return isRecord(error) && error.code === 'ENOENT' ? [] : null
  }
  let persisted: unknown
  try {
    persisted = JSON.parse(raw)
  } catch {
    return []
  }
  try {
    if (
      !isRecord(persisted) ||
      (persisted.format !== SNAPSHOT_FORMAT && persisted.format !== PARTITIONED_SNAPSHOT_FORMAT) ||
      typeof persisted.cookies !== 'string' ||
      !(await canSealSessionCookies())
    ) {
      return null
    }
    const cookies: unknown = JSON.parse(
      await getSecretStore().decryptString(Buffer.from(persisted.cookies, 'base64'))
    )
    return Array.isArray(cookies) && cookies.every(isSavedSessionCookie) ? cookies : null
  } catch {
    return null
  }
}

/** An empty set removes the file; cookies are never written unsealed, and a refusal leaves the old file. */
export async function writeSessionCookieSnapshot(
  filePath: string,
  cookies: readonly SavedSessionCookie[],
  isCurrent: () => boolean
): Promise<boolean> {
  if (!isCurrent()) {
    return false
  }
  if (cookies.length === 0) {
    await removeSessionCookieSnapshot(filePath)
    return true
  }
  if (!(await canSealSessionCookies())) {
    throw new Error('browser_session_cookies_unsealable')
  }
  const sealed = await getSecretStore().encryptString(JSON.stringify(cookies))
  if (!isCurrent()) {
    return false
  }
  writeSecureFile(
    filePath,
    JSON.stringify({
      format: cookies.some((cookie) => cookie.partitionKey)
        ? PARTITIONED_SNAPSHOT_FORMAT
        : SNAPSHOT_FORMAT,
      cookies: sealed.toString('base64')
    })
  )
  return true
}

export async function removeSessionCookieSnapshot(filePath: string): Promise<void> {
  await rm(filePath, { force: true })
}

export function sessionCookieClearMarkerPath(filePath: string): string {
  return `${filePath}.cleared`
}

export async function hasSessionCookieSnapshotFile(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch (error) {
    return !(isRecord(error) && error.code === 'ENOENT')
  }
}

export async function hasSessionCookieClearMarker(filePath: string): Promise<boolean> {
  try {
    await access(sessionCookieClearMarkerPath(filePath))
    return true
  } catch (error) {
    return !(isRecord(error) && error.code === 'ENOENT')
  }
}

export async function writeSessionCookieClearMarker(filePath: string): Promise<void> {
  writeSecureFile(
    sessionCookieClearMarkerPath(filePath),
    JSON.stringify({ format: SNAPSHOT_FORMAT, cleared: true })
  )
}

export async function removeSessionCookieClearMarker(filePath: string): Promise<void> {
  await rm(sessionCookieClearMarkerPath(filePath), { force: true })
}
