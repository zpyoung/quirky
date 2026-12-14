// Where each skill Quirky shared came from: the source profile, its revision and the digest of the
// files that left it. The destination owner records an import with no history of its own, so this
// journal is what a review of a shared skill shows as its origin. It holds no skill content.

import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { MercurySkillShareRecord } from '../../shared/mercury-learning'

const FILE = 'skill-shares.jsonl'

const recordSchema = z.strictObject({
  at: z.number().int().min(0),
  sourceProfileKey: z.string().min(1).max(256),
  destinationProfileKey: z.string().min(1).max(256),
  name: z.string().min(1).max(64),
  sourceRevision: z.number().int().min(1),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  reviewId: z.string().min(1).max(256)
})

export class MercurySkillShareJournal {
  private appending: Promise<void> = Promise.resolve()

  constructor(private readonly mercuryRoot: string) {}

  private get path(): string {
    return join(this.mercuryRoot, FILE)
  }

  /** Appends one line; lines are never rewritten, so an earlier share stays as it was recorded. */
  record(entry: MercurySkillShareRecord): Promise<void> {
    const line = `${JSON.stringify(recordSchema.parse(entry))}\n`
    const next = this.appending.then(async () => {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      await appendFile(this.path, line, { mode: 0o600 })
    })
    this.appending = next.catch(() => {})
    return next
  }

  /** The share that created `reviewId` in `destinationProfileKey`, or null. Unreadable lines are
   *  skipped, so one torn write never hides the rest. */
  async find(
    destinationProfileKey: string,
    reviewId: string
  ): Promise<MercurySkillShareRecord | null> {
    const text = await readFile(this.path, 'utf8').catch(() => '')
    for (const line of text.split('\n')) {
      const parsed = recordSchema.safeParse(parseJson(line))
      if (
        parsed.success &&
        parsed.data.destinationProfileKey === destinationProfileKey &&
        parsed.data.reviewId === reviewId
      ) {
        return parsed.data
      }
    }
    return null
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
