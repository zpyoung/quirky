import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveRuntimeHome } from '../../shared/runtime-home'
import {
  cancelPendingCredentialWrites,
  writeEncryptedCredential
} from '../integration-credential-file'
import { mapSecretOperation, type SecretOperation } from '../../shared/secret-store'
import { readCredentialFileProtection } from '../credential-file-protection'
import type { SecretAtRestProtection } from '../../shared/secret-at-rest-protection'
import type { JiraSite, JiraSiteSelection } from '../../shared/jira-types'
import { createIntegrationStateFileCache } from '../integration-state-file-cache'
import { isJiraGatewayBaseUrl } from './gateway-base-url'
import { resolveJiraAuthType } from './site-identity'
import { createIntegrationTokenFileCache } from '../integration-token-file-cache'

export type JiraSiteFile = {
  version: 1
  activeSiteId: string | null
  selectedSiteId: JiraSiteSelection | null
  sites: JiraSite[]
}

const siteFileCache = createIntegrationStateFileCache({
  filePath: getSiteFilePath,
  readFromDisk: readSiteFileFromDisk
})
const tokenFileCache = createIntegrationTokenFileCache({ service: 'Jira', filePath: getTokenPath })

export function getCredentialError(siteId: string): string | undefined {
  return tokenFileCache.error(siteId)
}

function getQuirkyDir(): string {
  return join(resolveRuntimeHome(), '.quirky')
}

function getSiteFilePath(): string {
  return join(getQuirkyDir(), 'jira-sites.json')
}

export function getTokenDir(): string {
  return join(getQuirkyDir(), 'jira-tokens')
}

function getTokenPath(siteId: string): string {
  return join(getTokenDir(), `${Buffer.from(siteId).toString('base64url')}.enc`)
}

function ensureQuirkyDir(): void {
  const dir = getQuirkyDir()
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
}

function ensureTokenDir(): void {
  const dir = getTokenDir()
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
}

function emptySiteFile(): JiraSiteFile {
  return {
    version: 1,
    activeSiteId: null,
    selectedSiteId: null,
    sites: []
  }
}

export function hasStoredToken(siteId: string): boolean {
  return tokenFileCache.has(siteId)
}

function normalizeSite(input: unknown): JiraSite | null {
  if (!input || typeof input !== 'object') {
    return null
  }
  const record = input as Record<string, unknown>
  if (
    typeof record.id !== 'string' ||
    typeof record.siteUrl !== 'string' ||
    typeof record.email !== 'string' ||
    typeof record.displayName !== 'string' ||
    typeof record.accountId !== 'string'
  ) {
    return null
  }
  if (record.apiBaseUrl !== undefined && !isJiraGatewayBaseUrl(record.apiBaseUrl)) {
    return null
  }
  // An emailless server record is a PAT site; coercing it to Cloud would drop it and orphan its token.
  const authType =
    record.authType === 'server' && !record.email
      ? 'server'
      : resolveJiraAuthType(record.siteUrl, record.authType)
  if (authType !== 'server' && !record.email && !isJiraGatewayBaseUrl(record.apiBaseUrl)) {
    return null
  }
  return {
    id: record.id,
    siteUrl: record.siteUrl,
    email: record.email,
    displayName: record.displayName,
    accountId: record.accountId,
    authType,
    ...(authType !== 'server' && isJiraGatewayBaseUrl(record.apiBaseUrl)
      ? { apiBaseUrl: record.apiBaseUrl }
      : {})
  }
}

function readSiteFileFromDisk(): JiraSiteFile {
  const path = getSiteFilePath()
  if (!existsSync(path)) {
    return emptySiteFile()
  }
  try {
    const parsed = JSON.parse(readFileSync(path, { encoding: 'utf-8' })) as Partial<JiraSiteFile>
    const sites = Array.isArray(parsed.sites)
      ? parsed.sites
          .map((site) => normalizeSite(site))
          .filter((site): site is JiraSite => site !== null)
      : []
    const activeSiteId =
      typeof parsed.activeSiteId === 'string' &&
      sites.some((site) => site.id === parsed.activeSiteId)
        ? parsed.activeSiteId
        : (sites[0]?.id ?? null)
    const selectedSiteId =
      parsed.selectedSiteId === 'all' ||
      (typeof parsed.selectedSiteId === 'string' &&
        sites.some((site) => site.id === parsed.selectedSiteId))
        ? parsed.selectedSiteId
        : activeSiteId
    return { version: 1, activeSiteId, selectedSiteId, sites }
  } catch {
    return emptySiteFile()
  }
}

export function getSiteFile(): JiraSiteFile {
  const file = siteFileCache.get()
  return selectableSiteFile(file)
}

function selectableSiteFile(file: JiraSiteFile): JiraSiteFile {
  const sites = file.sites.filter((site) => hasStoredToken(site.id))
  const activeSiteId =
    file.activeSiteId && sites.some((site) => site.id === file.activeSiteId)
      ? file.activeSiteId
      : (sites[0]?.id ?? null)
  const selectedSiteId =
    file.selectedSiteId === 'all'
      ? 'all'
      : file.selectedSiteId && sites.some((site) => site.id === file.selectedSiteId)
        ? file.selectedSiteId
        : activeSiteId

  return {
    version: 1,
    activeSiteId,
    selectedSiteId,
    sites
  }
}

export function writeSiteFile(file: JiraSiteFile): void {
  ensureQuirkyDir()
  const next = selectableSiteFile(file)
  writeFileSync(getSiteFilePath(), JSON.stringify(next, null, 2), {
    encoding: 'utf-8',
    mode: 0o600
  })
  siteFileCache.invalidate()
}

export function readToken(siteId: string): SecretOperation<string | null> {
  return tokenFileCache.read(siteId)
}

/** How a site's stored token sits on disk, or null when none is stored. */
export function getSiteTokenProtection(siteId: string): SecretAtRestProtection | null {
  return readCredentialFileProtection(getTokenPath(siteId))
}

export function saveToken(siteId: string, apiToken: string): SecretOperation<void> {
  ensureQuirkyDir()
  ensureTokenDir()
  return mapSecretOperation(
    writeEncryptedCredential('Jira', getTokenPath(siteId), apiToken),
    () => {
      // The next action reads the actual file, including any overlapping writer's replacement.
      tokenFileCache.forget(siteId)
    }
  )
}

export function deleteToken(siteId: string): void {
  const path = getTokenPath(siteId)
  cancelPendingCredentialWrites(path)
  tokenFileCache.forget(siteId)
  try {
    unlinkSync(path)
  } catch {
    // Token may not exist — safe to ignore.
  }
}
