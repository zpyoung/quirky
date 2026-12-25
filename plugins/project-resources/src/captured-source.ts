import type { CaptureDraft, CaptureRecord, ProjectCatalog } from '@quirky/plugin-sdk'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { ResourceContext } from './approved-projects'
import { ReferenceRefusal } from './reference-refusal'
import type { ResourceSource } from './resource-entry'
import { resolveTarget } from './resource-target'
import { refuseCredentials } from './user-text'

const DRAFT_VERSION = 1

/** What the plugin that holds a record answers about it. */
const heldRecord = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('found'),
    title: z.string().trim().min(1).max(300),
    revision: z.string().min(1).max(256).nullable()
  }),
  z.object({ state: z.literal('missing') })
])
export type HeldRecord = Extract<z.infer<typeof heldRecord>, { state: 'found' }>

/** Asks its own plugin, so this one never needs a copy of what the record holds. */
export async function findRecord(
  { requests }: ResourceContext,
  projectKey: string,
  { pluginKey, type, id }: Pick<CaptureRecord, 'pluginKey' | 'type' | 'id'>
): Promise<HeldRecord | ReferenceRefusal> {
  const answer = await requests
    .send({ pluginKey, projectKey, name: 'captures.resolve', version: 1, input: { type, id } })
    .catch(() => null)
  const record = answer?.available ? heldRecord.safeParse(answer.result) : null
  if (!record?.success) {
    return new ReferenceRefusal('source_unavailable')
  }
  return record.data.state === 'found' ? record.data : new ReferenceRefusal('source_missing')
}

export function readableDraft(draft: CaptureDraft): CaptureDraft {
  if (draft.version !== DRAFT_VERSION) {
    throw new ReferenceRefusal('capture_unreadable')
  }
  return draft
}

export type Capture = { draft: CaptureDraft; handle: string | null; record: HeldRecord | null }

/** Checks the source again. It answers a refusal instead of throwing, so a retry can ignore it. */
export async function confirmCapture(
  context: ResourceContext,
  { projectKey, captureId }: { projectKey: string; captureId: string }
): Promise<Capture | ReferenceRefusal> {
  const answer = await context.captures.confirm({ projectKey, captureId })
  switch (answer.status) {
    case 'ready': {
      const { draft, handle } = answer
      if (draft.version !== DRAFT_VERSION) {
        return new ReferenceRefusal('capture_unreadable')
      }
      if (draft.source.kind !== 'record') {
        return { draft, handle, record: null }
      }
      const record = await findRecord(context, projectKey, draft.source)
      return record instanceof ReferenceRefusal ? record : { draft, handle, record }
    }
    case 'gone':
      return new ReferenceRefusal('capture_gone')
    default:
      return new ReferenceRefusal(answer.status)
  }
}

const digestOf = (text: string) => createHash('sha256').update(text).digest('hex')

/** What to save under the reviewed title, and the text to keep when the user chose to. */
export function capturedSource(
  { draft, handle, record }: Capture,
  { title, keepText }: { title: string; keepText: boolean },
  catalog: ProjectCatalog,
  projectKey: string
): { source: ResourceSource; excerpt: string | null } {
  const excerpt = keepText ? (draft.excerpt?.text ?? null) : null
  refuseCredentials(title, excerpt, record?.title ?? null)
  const { source } = draft
  switch (source.kind) {
    case 'page':
      return {
        source: resolveTarget({ kind: 'url', url: source.url }, catalog, projectKey),
        excerpt
      }
    case 'terminal':
      if (excerpt === null) {
        throw new ReferenceRefusal('invalid_argument')
      }
      return {
        source: resolveTarget({ kind: 'snippet', text: excerpt }, catalog, projectKey),
        excerpt: null
      }
    case 'chat':
    case 'artifact':
      if (handle === null) {
        throw new ReferenceRefusal('source_missing')
      }
      return {
        source: {
          kind: source.kind,
          identity: JSON.stringify([source.kind, digestOf(handle)]),
          name: title,
          handle
        },
        excerpt
      }
    case 'record': {
      const { pluginKey, type, id, revision } = source
      return {
        source: {
          kind: 'record',
          identity: JSON.stringify(['record', pluginKey, type, id]),
          name: record?.title ?? title,
          pluginKey,
          recordType: type,
          recordId: id,
          recordRevision: revision ?? record?.revision ?? null
        },
        excerpt
      }
    }
  }
}
