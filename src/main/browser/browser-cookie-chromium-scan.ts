import type { BrowserCookieImportResult } from '../../shared/browser-workspace-types'
import {
  isGoogleSourceBoundCookie,
  isNonTransplantableCookieDomain,
  normalizeCookieImportDomain
} from './browser-cookie-import-policy'
import { isExpiredImportRow, MAX_COOKIE_IMPORT_ENTRIES } from './browser-cookie-import-write'
import { chromiumTimestampToUnix } from './browser-cookie-sqlite'
import { databaseSameSite } from './browser-cookie-validation'
import {
  buildUndecryptableWarning,
  cookieEncryptionVersion,
  decryptCookieValueRaw
} from './browser-cookie-decryption'
import { diag } from './browser-cookie-import-diagnostics'
import type { ChromiumImportContext } from './browser-cookie-chromium-types'

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function decodeValue(bytes: Uint8Array): string {
  try {
    return utf8.decode(bytes)
  } catch {
    return Buffer.from(bytes).toString('latin1')
  }
}

/** Decrypt readable source rows for the live merge. */
export function scanChromiumCookieRows(
  context: ChromiumImportContext
): BrowserCookieImportResult | null {
  const { sourceRows, sourceKey, plannedSourceRows, partitionBySourceRow } = context

  for (const sourceRow of sourceRows) {
    const domain = sourceRow.host_key as string
    const name = sourceRow.name as string

    if (isGoogleSourceBoundCookie(name, domain)) {
      context.integritySkipped++
      continue
    }
    // Why: transplanting these replaces a working sign-in with a session the site rejects.
    if (isNonTransplantableCookieDomain(domain)) {
      context.nonTransplantableSkipped++
      continue
    }

    const encRaw = sourceRow.encrypted_value
    // Why: node:sqlite returns BLOBs as Uint8Array; treat any other type as missing, not an empty buffer that would silently blank the cookie value.
    const encBuf = encRaw instanceof Uint8Array ? Buffer.from(encRaw) : null
    const plainRaw = sourceRow.value
    let value: string
    if (encBuf && encBuf.length > 0) {
      const version = cookieEncryptionVersion(encBuf)
      const appBoundIneligible = version === 'v20'
      const keyringIneligible =
        version === 'v11' &&
        sourceKey?.mode === 'aes-128-cbc' &&
        sourceKey.keyringUnavailable === true
      const raw =
        sourceKey && !appBoundIneligible && !keyringIneligible
          ? decryptCookieValueRaw(encBuf, sourceKey, domain)
          : null
      if (!raw) {
        // Why: once decrypt returns null every failure looks identical, so attribute the cause
        // here while the version prefix is still in hand. Without this an undecryptable profile
        // is indistinguishable from an empty one and reports success.
        context.decryptFailed++
        if (appBoundIneligible) {
          context.appBoundFailed++
        } else if (keyringIneligible) {
          context.keyringUnavailableFailed++
        }
        context.skipped++
        continue
      }
      value = decodeValue(raw)
    } else if (plainRaw instanceof Uint8Array) {
      value = decodeValue(plainRaw)
    } else {
      value = typeof plainRaw === 'string' ? plainRaw : ''
    }

    let validDomain = context.sourceDomainValidity.get(domain)
    if (validDomain === undefined) {
      validDomain = normalizeCookieImportDomain(domain) !== null
      context.sourceDomainValidity.set(domain, validDomain)
    }
    if (!validDomain) {
      context.skipped++
      continue
    }
    // Unreadable partition identities cannot be imported faithfully.
    if (!plannedSourceRows.has(sourceRow)) {
      context.skipped++
      continue
    }

    const path = sourceRow.path as string
    const secure = sourceRow.is_secure === 1n
    const httpOnly = sourceRow.is_httponly === 1n
    // Why: pre-samesite schemas and NULL rows follow Chromium's own unspecified fallback.
    const sameSite = databaseSameSite(Number(sourceRow.samesite ?? -1))
    const expiresUtc = chromiumTimestampToUnix(sourceRow.expires_utc as bigint)
    if (isExpiredImportRow({ expirationDate: expiresUtc > 0 ? expiresUtc : undefined })) {
      context.skipped++
      continue
    }
    if (context.decryptedCookies.length >= MAX_COOKIE_IMPORT_ENTRIES) {
      context.skipped++
      continue
    }
    const partition = partitionBySourceRow.get(sourceRow)!
    context.decryptedCookies.push({
      value,
      domain,
      name,
      path,
      secure,
      httpOnly,
      sameSite,
      expirationDate: expiresUtc > 0 ? expiresUtc : undefined,
      partition
    })
  }

  diag(
    `  skipped ${context.integritySkipped} Google integrity cookies (SIDCC/STRP/AEC) and ${context.nonTransplantableSkipped} non-transplantable-domain cookies`
  )
  context.googleCookiesSkipped = context.integritySkipped + context.nonTransplantableSkipped
  context.undecryptableWarning = buildUndecryptableWarning({
    decryptFailed: context.decryptFailed,
    appBoundFailed: context.appBoundFailed,
    keyringUnavailableFailed: context.keyringUnavailableFailed
  })

  // Why: an older remote client ignores the new counter and would present this loss as success.
  // Placed before the early return and before any jar mutation, so a client that cannot render
  // the skip fails the import outright rather than reporting a partial import as complete.
  if (context.partitionSkipped > 0 && context.options.canReportPartitionSkippedCookies === false) {
    return {
      ok: false,
      reason:
        'This Quirky client cannot report cookies skipped for an unreadable site partition. Update Quirky on this device and try again.'
    }
  }
  return null
}
