import { z } from 'zod'
import { callHostRoute } from '@/runtime/host-route-call'
import type { HandoffResourceRef } from '../../../packages/plugin-sdk/handoff'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { toRemoteRuntimeClientErrorLike } from '../../../shared/remote-runtime-client-error-classification'

const PROVIDER = 'quirky.project-resources'

const ListedCopySchema = z.object({
  id: z.string(),
  revision: z.string(),
  digest: z.string(),
  label: z.string(),
  origin: z.object({
    kind: z.string(),
    workspace: z.string().nullable(),
    lines: z.object({ start: z.number(), end: z.number() }).nullable(),
    uncommitted: z.boolean().nullable()
  }),
  characters: z.number(),
  capturedAt: z.number()
})
const AnswerSchema = z.discriminatedUnion('available', [
  z.object({ available: z.literal(false), reason: z.enum(['not_enabled', 'incompatible']) }),
  z.object({
    available: z.literal(true),
    result: z.object({
      ok: z.literal(true),
      value: z.object({ items: z.array(ListedCopySchema), nextCursor: z.string().nullable() })
    })
  })
])

export type ListedExactCopy = z.infer<typeof ListedCopySchema>
export type ExactCopyListing =
  | { status: 'ready'; copies: readonly ListedExactCopy[] }
  | { status: 'off' | 'too-old' | 'not-allowed' | 'failed' }

/** Every copy that a loop in `workspace` could be given now. Only for a workspace of this app. */
export async function readExactCopies(workspace: string): Promise<ExactCopyListing> {
  const copies = new Map<string, ListedExactCopy>()
  try {
    for (let cursor: string | null | undefined; cursor !== null;) {
      const answer = AnswerSchema.parse(
        await callHostRoute(
          { target: { kind: 'local' }, at: LOCAL_EXECUTION_HOST_ID },
          'plugins.readProvider',
          {
            pluginKey: PROVIDER,
            workspace,
            name: 'inputs.list',
            version: 1,
            input: cursor === undefined ? {} : { cursor }
          }
        )
      )
      if (!answer.available) {
        return { status: answer.reason === 'not_enabled' ? 'off' : 'too-old' }
      }
      const { items, nextCursor } = answer.result.value
      items.forEach((copy) => copies.set(copy.id, copy))
      cursor = nextCursor
    }
    return { status: 'ready', copies: [...copies.values()] }
  } catch (error) {
    const isDenied = toRemoteRuntimeClientErrorLike(error).code === 'scope_denied'
    return { status: isDenied ? 'not-allowed' : 'failed' }
  }
}

/** A new choice is required until the person says otherwise. */
export function chosenCopy({ id, revision, digest }: ListedExactCopy): HandoffResourceRef {
  return { provider: PROVIDER, id, revision, digest, required: true }
}

/** Names one exact text. Whether it's required is a separate setting. */
export function exactCopyKey({
  provider,
  id,
  revision,
  digest
}: Omit<HandoffResourceRef, 'required'>): string {
  return JSON.stringify([provider, id, revision, digest])
}

/** Lays what the user changed from `before` over `live`, for each copy and for what it requires. */
export function mergeExactCopies(
  before: readonly HandoffResourceRef[],
  changed: readonly HandoffResourceRef[],
  live: readonly HandoffResourceRef[]
): HandoffResourceRef[] {
  const byKey = (copies: readonly HandoffResourceRef[]): Map<string, HandoffResourceRef> =>
    new Map(copies.map((copy) => [exactCopyKey(copy), copy]))
  const [opened, wanted, current] = [byKey(before), byKey(changed), byKey(live)]
  const kept = live.flatMap((copy) => {
    const key = exactCopyKey(copy)
    const mine = wanted.get(key)
    if (!mine) {
      return opened.has(key) ? [] : [copy]
    }
    const isChanged = mine.required !== opened.get(key)?.required
    return [isChanged ? { ...copy, required: mine.required } : copy]
  })
  const added = changed.filter((copy) => {
    const key = exactCopyKey(copy)
    return !opened.has(key) && !current.has(key)
  })
  return [...kept, ...added]
}
