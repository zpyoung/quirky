import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import { durableWriteTempPath, writeFileDurable } from '../durable-file-write'
import type { PiDurableSessionStorage } from './durable-session-storage'
import { piDurableScheduleSchema, type PiDurableSchedule } from './durable-worker-protocol'

type SessionFolder = Pick<PiDurableSessionStorage, 'directory'>

const SCHEDULE_FILE = 'schedule.json'
const STARTS_FILE = 'wake-starts.json'

const startsSchema = z.object({
  count: z.number().int().nonnegative(),
  /** When the last of them was. */
  at: z.number(),
  /** When the first of them was, which names the series. */
  since: z.number()
})
/** How often Quirky started the work by itself since it last came to rest. */
export type PiDurableWakeStarts = z.infer<typeof startsSchema>
export const NO_PI_DURABLE_WAKE_STARTS: PiDurableWakeStarts = { count: 0, at: 0, since: 0 }

async function readSaved<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  try {
    return schema.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch (error) {
    if (isDefinitiveAbsence(error) || error instanceof SyntaxError || error instanceof z.ZodError) {
      return null
    }
    throw error
  }
}

/** What the session's last worker saved; null for one from before schedules, which waits for a
 *  message as it always did. */
export const readPiDurableSchedule = ({ directory }: SessionFolder) =>
  readSaved<PiDurableSchedule>(join(directory, SCHEDULE_FILE), piDurableScheduleSchema)

export const readPiDurableWakeStarts = async ({ directory }: SessionFolder) =>
  (await readSaved(join(directory, STARTS_FILE), startsSchema)) ?? NO_PI_DURABLE_WAKE_STARTS

export async function savePiDurableWakeStarts(
  { directory }: SessionFolder,
  starts: PiDurableWakeStarts
): Promise<void> {
  const file = join(directory, STARTS_FILE)
  await writeFileDurable(durableWriteTempPath(file), file, JSON.stringify(starts))
}

/** Whether any chat under `home` has saved work that needs a process now or later. */
export async function hasPiDurableSavedWork(home: string): Promise<boolean> {
  if (!existsSync(home)) {
    return false
  }
  for (const chat of await readdir(home, { withFileTypes: true })) {
    if (!chat.isDirectory()) {
      continue
    }
    for (const conversation of await readdir(join(home, chat.name))) {
      const schedule = await readPiDurableSchedule({
        directory: join(home, chat.name, conversation)
      })
      if (schedule && schedule.state !== 'idle') {
        return true
      }
    }
  }
  return false
}
