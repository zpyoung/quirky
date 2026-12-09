import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate'
import { decodeBase64Bytes, encodeBase64Bytes } from '../transport/base64-byte-codec'
import type {
  DeviceStoreReadResult,
  DeviceStoreTable,
  DeviceStoreWriteResult
} from './device-store'

export const DEVICE_ROW_MAX_LENGTH = 512 * 1024

export type DeviceRows = {
  read(hostId: string, table: DeviceStoreTable, key: string): Promise<DeviceStoreReadResult>
  write(
    hostId: string,
    table: DeviceStoreTable,
    key: string,
    value: string | null
  ): Promise<DeviceStoreWriteResult>
}

let rows: DeviceRows | undefined

export function publishDeviceRows(backend: DeviceRows): void {
  rows = backend
}

export function deviceRowKey(namespace: string, ...parts: readonly string[]): string {
  return `${namespace}:${bytesToHex(sha256(JSON.stringify(parts)))}`
}

export async function readDeviceRow(
  hostId: string,
  table: DeviceStoreTable,
  key: string
): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const result = await rows?.read(hostId, table, key)
  if (result?.status !== 'ok') {
    return { ok: false }
  }
  const raw = result.values[0]
  if (raw == null) {
    return { ok: true, value: null }
  }
  try {
    return { ok: true, value: JSON.parse(strFromU8(gunzipSync(decodeBase64Bytes(raw)))) }
  } catch {
    return { ok: true, value: null }
  }
}

export async function writeDeviceRow(
  hostId: string,
  table: DeviceStoreTable,
  key: string,
  value: unknown
): Promise<boolean> {
  const backend = rows
  if (!backend) {
    return false
  }
  const encoded =
    value === null ? null : encodeBase64Bytes(gzipSync(strToU8(JSON.stringify(value))))
  if (encoded !== null && encoded.length > DEVICE_ROW_MAX_LENGTH) {
    return false
  }
  return (await backend.write(hostId, table, key, encoded)).written
}
