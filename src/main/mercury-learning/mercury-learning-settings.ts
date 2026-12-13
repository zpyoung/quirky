// What you let each Mercury profile's chats do with memory and skills on their own: save notes, and
// propose skills for your review. Both are off for every profile until you turn them on, and a reset
// or clone gets a new profile key, so they start off again. This file holds only those choices;
// notes and skills stay in each profile's own Mercury store.

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import {
  MERCURY_LEARNING_OPT_IN_VALUES,
  type MercuryLearningOptIn,
  type MercuryLearningOptIns
} from '../../shared/mercury-learning'

const FILE = 'learning-settings.json'

const fileSchema = z.strictObject({
  version: z.literal(1),
  profiles: z.record(
    z.string().min(1).max(256),
    z.array(z.enum(MERCURY_LEARNING_OPT_IN_VALUES)).max(MERCURY_LEARNING_OPT_IN_VALUES.length)
  )
})
type SettingsFile = z.infer<typeof fileSchema>

export class MercuryLearningSettings {
  private state: SettingsFile | null = null
  private writing: Promise<void> = Promise.resolve()

  constructor(private readonly mercuryRoot: string) {}

  async optIns(profileKey: string): Promise<MercuryLearningOptIns> {
    const chosen = (await this.load()).profiles[profileKey] ?? []
    return {
      noteWrites: chosen.includes('noteWrites'),
      skillDrafts: chosen.includes('skillDrafts')
    }
  }

  /** Serialized and atomic, so two toggles never interleave and a crash leaves one whole file. */
  set(profileKey: string, optIn: MercuryLearningOptIn, enabled: boolean): Promise<void> {
    const next = this.writing.then(async () => {
      const state = await this.load()
      const profiles = { ...state.profiles }
      const chosen = new Set(profiles[profileKey] ?? [])
      if (enabled) {
        chosen.add(optIn)
      } else {
        chosen.delete(optIn)
      }
      if (chosen.size === 0) {
        delete profiles[profileKey]
      } else {
        profiles[profileKey] = MERCURY_LEARNING_OPT_IN_VALUES.filter((value) => chosen.has(value))
      }
      const updated: SettingsFile = { version: 1, profiles }
      await writeAtomically(join(this.mercuryRoot, FILE), JSON.stringify(updated))
      this.state = updated
    })
    this.writing = next.catch(() => {})
    return next
  }

  /** A missing file means nothing was turned on; an unreadable one also reads as all off. */
  private async load(): Promise<SettingsFile> {
    if (this.state) {
      return this.state
    }
    const text = await readFile(join(this.mercuryRoot, FILE), 'utf8').catch(() => null)
    const parsed = text === null ? null : fileSchema.safeParse(parseJson(text))
    this.state = parsed?.success ? parsed.data : { version: 1, profiles: {} }
    return this.state
  }
}

async function writeAtomically(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${randomUUID()}`
  await writeFile(temporary, text, { mode: 0o600 })
  await rename(temporary, path)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
