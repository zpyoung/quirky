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
export type RecordAnswer = Answer | Unanswered

export const isScopeDenied = (error: unknown) =>
  error instanceof Error && error.message.includes('scope_denied')

type NamedRecord = Pick<CaptureRecord, 'pluginKey' | 'type' | 'id'>
type Unanswered = { state: 'off' | 'denied' | 'failed' }

async function askOwner<T>(
  { requests }: Pick<ResourceContext, 'requests'>,
  projectKey: string,
  { pluginKey, type, id }: NamedRecord,
  name: string,
  schema: z.ZodType<T>
): Promise<T | Unanswered> {
  try {
    const answer = await requests.send({
      pluginKey,
      projectKey,
      name,
      version: 1,
      input: { type, id }
    })
    if (!answer.available) {
      return { state: 'off' }
    }
    const result = schema.safeParse(answer.result)
    return result.success ? result.data : { state: 'failed' }
  } catch (error) {
    return { state: isScopeDenied(error) ? 'denied' : 'failed' }
  }
}

/** Asks its own plugin, so this one never needs a copy of what the record holds. */
export const askForRecord = (
  context: ResourceContext,
  projectKey: string,
  record: NamedRecord
): Promise<RecordAnswer> => askOwner(context, projectKey, record, 'captures.resolve', heldRecord)

/** Everything a record says, as its own plugin writes it out. */
const exportedRecord = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('found'),
    title: z.string(),
    revision: z.string().min(1).max(256),
    text: z.string().min(1)
  }),
  z.object({ state: z.literal('missing') }),
  /** More than one answer can hold, so it is more than a copy can hold as well. */
  z.object({ state: z.literal('too_large') })
])

export const askForRecordText = (
  context: Pick<ResourceContext, 'requests'>,
  projectKey: string,
  record: NamedRecord
) => askOwner(context, projectKey, record, 'captures.export', exportedRecord)
