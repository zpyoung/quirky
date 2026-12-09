import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import {
  readKeyedJsonRows,
  type JsonCacheLocation,
  type JsonCacheRow
} from './keyed-json-row-cache'

export type JsonCacheBaseline = { revision: string | null; receipt: string | null }

/** An unreadable row store is not an invitation to restore a possibly stale JSON file. */
export function hydrateKeyedJsonCache<T>(input: {
  location: JsonCacheLocation
  legacyPath: string
  parseLegacy: (value: unknown) => T | undefined
  decodeRows: (rows: readonly JsonCacheRow[]) => T
  inline?: T
}): { value: T | undefined; baseline: JsonCacheBaseline; needsImport: boolean } {
  const saved = readKeyedJsonRows(input.location)
  const legacy = readLegacyJson(input.legacyPath, saved?.receipt ?? null)
  const baseline = { revision: saved?.revision ?? null, receipt: saved?.receipt ?? null }
  if (input.inline !== undefined) {
    baseline.receipt = legacy?.receipt ?? baseline.receipt
    return { value: input.inline, baseline, needsImport: true }
  }
  if (legacy) {
    const value = input.parseLegacy(legacy.value)
    if (value !== undefined) {
      baseline.receipt = legacy.receipt
      return { value, baseline, needsImport: true }
    }
  }
  return { value: saved ? input.decodeRows(saved.rows) : undefined, baseline, needsImport: false }
}

function readLegacyJson(
  path: string,
  consumed: string | null
): { value: unknown; receipt: string } | undefined {
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return undefined
    }
    throw error
  }
  try {
    // The previous writer used atomic rename. A replacement has a new identity even for identical bytes.
    const { dev, ino, mtimeNs, ctimeNs, size } = fstatSync(fd, { bigint: true })
    const receipt = `${dev}:${ino}:${mtimeNs}:${ctimeNs}:${size}`
    if (receipt === consumed) {
      return undefined
    }
    const bytes = readFileSync(fd)
    let value: unknown
    try {
      value = JSON.parse(bytes.toString('utf8'))
    } catch {
      return undefined
    }
    return { value, receipt }
  } finally {
    closeSync(fd)
  }
}
