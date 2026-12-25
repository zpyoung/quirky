import type { Invocation, ProjectCatalog } from '@quirky/plugin-sdk'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { holdsCredential } from './address-credentials'
import type { ResourceContext } from './approved-projects'
import { ReferenceRefusal, type RefusalCode } from './reference-refusal'
import type { ResourceEntry } from './resource-entry'
import { resolveTarget, resourceTargetSchema } from './resource-target'
import { openResourcesDb, UnsupportedStoreVersion } from './store/resources-db'
import { ResourceStore, RevisionConflict } from './store/resource-store'

const projectKey = z
  .string()
  .regex(/^(project|folder):[^\0\r\n]+$/)
  .max(4096)
const operationId = z.string().regex(/^[A-Za-z0-9_-]{8,100}$/)
const label = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^\P{Cc}*$/u)
const id = z.string().min(1).max(100)
const expectedRevision = z.int().positive()

const listInput = z.strictObject({
  projectKey,
  limit: z.int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(500).optional()
})
const saveInput = z.strictObject({
  projectKey,
  operationId,
  target: resourceTargetSchema,
  label: label.nullable().default(null)
})
const renameInput = z.strictObject({
  projectKey,
  operationId,
  id,
  expectedRevision,
  /** Null goes back to the name taken from the source. */
  label: label.nullable()
})
const unlinkInput = z.strictObject({ projectKey, operationId, id, expectedRevision })

export type ResourceResult =
  | { ok: true; value: unknown }
  | {
      ok: false
      code: RefusalCode | 'revision_conflict' | 'read_only' | 'unsupported_version'
      message: string
      current?: ResourceEntry
    }

type Request = { projectKey: string }
type Call<T> = { store: ResourceStore; input: T; catalog: ProjectCatalog }
type Command = (
  context: ResourceContext,
  input: unknown,
  checkGeneration: () => void
) => Promise<ResourceResult>

function visibleTo(caller: Invocation, entry: ResourceEntry): ResourceEntry {
  if (caller.kind === 'desktop' || entry.source.kind !== 'workspace-path') {
    return entry
  }
  const { workspaceKey: _hostPath, ...source } = entry.source
  return { ...entry, source }
}

function operationFor(command: string, input: Request & { operationId: string }) {
  const digest = createHash('sha256')
    .update(JSON.stringify([command, input]))
    .digest('hex')
  return { operationId: input.operationId, digest }
}

function refusalOf(error: unknown): ResourceResult {
  if (error instanceof ReferenceRefusal) {
    return { ok: false, code: error.code, message: error.message }
  }
  if (error instanceof RevisionConflict) {
    return {
      ok: false,
      code: 'revision_conflict',
      message: error.message,
      current: error.current
    }
  }
  if (error instanceof UnsupportedStoreVersion) {
    return { ok: false, code: 'unsupported_version', message: error.message }
  }
  throw error
}

function command<T extends Request>(
  schema: z.ZodType<T>,
  access: 'read' | 'write',
  run: (call: Call<T>, caller: Invocation) => unknown
): Command {
  return async (context, raw, checkGeneration) => {
    const caller = context.invocation
    if (!caller || (caller.kind !== 'desktop' && caller.kind !== 'paired-device')) {
      throw new Error('scope_denied')
    }
    const parsed = schema.safeParse(raw)
    if (!parsed.success) {
      return refusalOf(new ReferenceRefusal('invalid_argument'))
    }
    const input = parsed.data
    if (!caller.projectKeys.includes(input.projectKey)) {
      throw new Error('scope_denied')
    }
    if (access === 'write' && caller.kind !== 'desktop') {
      return {
        ok: false,
        code: 'read_only',
        message: 'Paired devices can read saved resources but not change them.'
      }
    }
    const directory = await context.profile.directory()
    // The grant is read last, so nothing can change between this check and the query.
    const catalog = await context.projects.catalog()
    if (!catalog.approved.includes(input.projectKey)) {
      throw new Error('scope_denied')
    }
    checkGeneration()
    try {
      const db = openResourcesDb(directory.path)
      try {
        const store = new ResourceStore(db, input.projectKey)
        return { ok: true, value: run({ store, input, catalog }, caller) }
      } finally {
        db.close()
      }
    } catch (error) {
      return refusalOf(error)
    }
  }
}

export const resourceCommands: Readonly<Record<string, Command>> = {
  'resources.list': command(listInput, 'read', ({ store, input }, caller) => {
    const { items, nextCursor } = store.list(input)
    return { items: items.map((entry) => visibleTo(caller, entry)), nextCursor }
  }),
  'resources.save': command(saveInput, 'write', ({ store, input, catalog }) => {
    const operation = operationFor('save', input)
    if (input.label && holdsCredential(input.label)) {
      throw new ReferenceRefusal('credentials_refused')
    }
    return store.save(operation, {
      resolveSource: () => resolveTarget(input.target, catalog, input.projectKey),
      label: input.label,
      savedFrom: 'desktop'
    })
  }),
  'resources.rename': command(renameInput, 'write', ({ store, input }) => {
    if (input.label && holdsCredential(input.label)) {
      throw new ReferenceRefusal('credentials_refused')
    }
    return store.rename(operationFor('rename', input), input)
  }),
  'resources.unlink': command(unlinkInput, 'write', ({ store, input }) =>
    store.unlink(operationFor('unlink', input), input)
  )
}
