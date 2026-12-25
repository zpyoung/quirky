import type { CaptureRecord } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { ResourceContext } from './approved-projects'

/** What the plugin that holds a record answers about it. */
const heldRecord = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('found'),
    title: z.string().trim().min(1).max(300),
    revision: z.string().min(1).max(256).nullable(),
    /** The record of the same type that replaced it. Older providers never say. */
    supersededBy: z
      .object({ id: z.string().min(1).max(256), title: z.string().trim().min(1).max(300) })
      .nullish()
  }),
  z.object({ state: z.literal('missing') })
])
type Answer = z.infer<typeof heldRecord>
export type HeldRecord = Extract<Answer, { state: 'found' }>
/** `off` is an answer from the host. `failed` means that nobody could tell. */
export type RecordAnswer = Answer | { state: 'off' | 'denied' | 'failed' }

export const isScopeDenied = (error: unknown) =>
  error instanceof Error && error.message.includes('scope_denied')

/** Asks its own plugin, so this one never needs a copy of what the record holds. */
export async function askForRecord(
  { requests }: ResourceContext,
  projectKey: string,
  { pluginKey, type, id }: Pick<CaptureRecord, 'pluginKey' | 'type' | 'id'>
): Promise<RecordAnswer> {
  try {
    const answer = await requests.send({
      pluginKey,
      projectKey,
      name: 'captures.resolve',
      version: 1,
      input: { type, id }
    })
    if (!answer.available) {
      return { state: 'off' }
    }
    const record = heldRecord.safeParse(answer.result)
    return record.success ? record.data : { state: 'failed' }
  } catch (error) {
    return { state: isScopeDenied(error) ? 'denied' : 'failed' }
  }
}
