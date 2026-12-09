import { z } from 'zod'
import { readDeviceRow, writeDeviceRow } from '../device-store/device-rows'

const snapshotSchema = z.object({ savedAt: z.number().finite(), data: z.unknown() })
const recent = new Map<string, { value: unknown; savedAt: number }>()
const REWRITE_AFTER_MS = 60_000

export async function readScreenSnapshot(hostId: string, key: string) {
  const result = await readDeviceRow(hostId, 'cache', key).catch(() => null)
  return result?.ok ? snapshotSchema.safeParse(result.value).data : undefined
}

export function saveScreenSnapshot(
  hostId: string,
  key: string,
  data: unknown,
  savedAt = Date.now()
): void {
  const identity = `${hostId}\0${key}`
  const last = recent.get(identity)
  if (last?.value === data && last && savedAt - last.savedAt < REWRITE_AFTER_MS) {
    return
  }
  if (recent.size >= 40) {
    const oldest = recent.keys().next().value
    if (oldest) {
      recent.delete(oldest)
    }
  }
  const pending = { value: data, savedAt }
  recent.set(identity, pending)
  void writeDeviceRow(hostId, 'cache', key, { savedAt, data })
    .then((written) => {
      if (!written && recent.get(identity) === pending) {
        recent.delete(identity)
      }
    })
    .catch(() => {
      if (recent.get(identity) === pending) {
        recent.delete(identity)
      }
    })
}
