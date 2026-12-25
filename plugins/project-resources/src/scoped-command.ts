import type { Invocation, ProjectCatalog } from '@quirky/plugin-sdk'
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { ResourceContext } from './approved-projects'
import type { Collection, Membership, Placement } from './collection'
import { ReferenceRefusal, type RefusalCode } from './reference-refusal'
import type { ResourceEntry } from './resource-entry'
import { CollectionStore } from './store/collection-store'
import { MembershipStore } from './store/membership-store'
import { OperationReceipts, type Receipt } from './store/operation-receipts'
import { ResourceStore } from './store/resource-store'
import { SearchIndex } from './store/search-index'
import { inTransaction, openResourcesDb, UnsupportedStoreVersion } from './store/resources-db'
import { RevisionConflict } from './store/revision-conflict'

export const projectKey = z
  .string()
  .regex(/^(project|folder):[^\0\r\n]+$/)
  .max(4096)
export const operationId = z.string().regex(/^[A-Za-z0-9_-]{8,100}$/)
export const id = z.string().min(1).max(100)
export const expectedRevision = z.int().positive()
export const pageInput = {
  limit: z.int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(500).optional()
}

export type CommandResult =
  | { ok: true; value: unknown }
  | {
      ok: false
      code:
        | RefusalCode
        | 'revision_conflict'
        | 'placements_changed'
        | 'read_only'
        | 'unsupported_version'
      message: string
      current?: ResourceEntry | Collection | Membership
      placements?: Placement[]
    }
export type Command = (
  context: ResourceContext,
  input: unknown,
  checkGeneration: () => void
) => Promise<CommandResult>

type ReadRequest = { projectKey: string }
type WriteRequest = ReadRequest & { operationId: string }
export type Stores = {
  resources: ResourceStore
  collections: CollectionStore
  memberships: MembershipStore
}
type Call<T> = Stores & { input: T; catalog: ProjectCatalog; caller: Invocation }
type ScopedCall<T, P> = Call<T> & { db: DatabaseSync; receipts: OperationReceipts; prepared: P }

/** The store is only open during `run`, because the host can take seconds to answer. */
type Steps<T, P, V> = {
  prepare: (context: ResourceContext, input: T) => Promise<P>
  run: (call: ScopedCall<T, P>) => V
  finish: (context: ResourceContext, value: V, input: T) => Promise<unknown>
}

/** A resource is used somewhere the user was not shown when they confirmed its removal. */
export class PlacementsChanged extends Error {
  readonly placements: Placement[]

  constructor(placements: Placement[]) {
    super('This resource is used in a collection that was not confirmed.')
    this.name = 'PlacementsChanged'
    this.placements = placements
  }
}

function refusalOf(error: unknown): CommandResult {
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
  if (error instanceof PlacementsChanged) {
    return {
      ok: false,
      code: 'placements_changed',
      message: error.message,
      placements: error.placements
    }
  }
  if (error instanceof UnsupportedStoreVersion) {
    return { ok: false, code: 'unsupported_version', message: error.message }
  }
  throw error
}

function callerOf({ invocation }: ResourceContext): Invocation {
  if (!invocation || (invocation.kind !== 'desktop' && invocation.kind !== 'paired-device')) {
    throw new Error('scope_denied')
  }
  return invocation
}

/** `permit` answers which projects can be read, or throws before the store is opened. */
async function openedStore<P, V>(
  context: ResourceContext,
  checkGeneration: () => void,
  permit: (approved: string[]) => P,
  work: (db: DatabaseSync, catalog: ProjectCatalog, permitted: P) => V
): Promise<V> {
  const directory = await context.profile.directory()
  // The grant is read last, so nothing can change between this check and the query.
  const catalog = await context.projects.catalog()
  const permitted = permit(catalog.approved)
  checkGeneration()
  const db = openResourcesDb(directory.path)
  try {
    return work(db, catalog, permitted)
  } finally {
    db.close()
  }
}

function storesOf(db: DatabaseSync, projectKey: string) {
  const scope = { db, projectKey, now: Date.now }
  const collections = new CollectionStore(scope)
  return {
    resources: new ResourceStore(scope),
    collections,
    memberships: new MembershipStore(scope, collections),
    receipts: new OperationReceipts(scope)
  }
}

function command<T extends ReadRequest, P, V>(
  schema: z.ZodType<T>,
  access: 'read' | 'desktop',
  { prepare, run, finish }: Steps<T, P, V>
): Command {
  return async (context, raw, checkGeneration) => {
    const caller = callerOf(context)
    const parsed = schema.safeParse(raw)
    if (!parsed.success) {
      return refusalOf(new ReferenceRefusal('invalid_argument'))
    }
    const input = parsed.data
    if (!caller.projectKeys.includes(input.projectKey)) {
      throw new Error('scope_denied')
    }
    if (access === 'desktop' && caller.kind !== 'desktop') {
      return {
        ok: false,
        code: 'read_only',
        message: 'Paired devices can read saved resources but not change them.'
      }
    }
    try {
      const prepared = await prepare(context, input)
      const value = await openedStore(
        context,
        checkGeneration,
        (approved) => {
          if (!approved.includes(input.projectKey)) {
            throw new Error('scope_denied')
          }
        },
        (db, catalog) =>
          run({ input, catalog, caller, db, prepared, ...storesOf(db, input.projectKey) })
      )
      return { ok: true, value: await finish(context, value, input) }
    } catch (error) {
      return refusalOf(error)
    }
  }
}

const nothing = async () => null
const asIs = async (_context: ResourceContext, value: unknown) => value

export function readCommand<T extends ReadRequest>(
  schema: z.ZodType<T>,
  run: (call: Call<T>) => object
): Command {
  // One transaction, so a page and the names around it come from the same moment.
  return command(schema, 'read', {
    prepare: nothing,
    run: (call) => inTransaction(call.db, () => run(call), 'DEFERRED'),
    finish: asIs
  })
}

type SearchCall<T> = {
  input: T
  catalog: ProjectCatalog
  index: SearchIndex
  /** The projects this caller can search now, whatever it asked for. */
  projectKeys: string[]
  storesOf: (projectKey: string) => Stores
}

/** Reads across every permitted project. A refused one is left out without saying so. */
export function searchCommand<T extends { projectKeys?: string[] }>(
  schema: z.ZodType<T>,
  run: (call: SearchCall<T>) => object
): Command {
  return async (context, raw, checkGeneration) => {
    const caller = callerOf(context)
    const parsed = schema.safeParse(raw)
    if (!parsed.success) {
      return refusalOf(new ReferenceRefusal('invalid_argument'))
    }
    const input = parsed.data
    try {
      const value = await openedStore(
        context,
        checkGeneration,
        (approved) =>
          approved
            .filter((key) => caller.projectKeys.includes(key))
            .filter((key) => input.projectKeys?.includes(key) ?? true)
            .toSorted(),
        (db, catalog, projectKeys) => {
          const index = new SearchIndex(db, projectKeys)
          const search = () =>
            run({ input, catalog, index, projectKeys, storesOf: (key) => storesOf(db, key) })
          return index.isComplete()
            ? inTransaction(db, search, 'DEFERRED')
            : inTransaction(db, () => {
                index.complete()
                return search()
              })
        }
      )
      return { ok: true, value }
    } catch (error) {
      return refusalOf(error)
    }
  }
}

/** Reads what is saved, then asks the owning host about it. */
export function hostCommand<T extends ReadRequest, V>(
  schema: z.ZodType<T>,
  access: 'read' | 'desktop',
  read: (call: Call<T>) => V,
  ask: (context: ResourceContext, value: V, input: T) => Promise<object>
): Command {
  return command(schema, access, {
    prepare: nothing,
    run: (call) => inTransaction(call.db, () => read(call), 'DEFERRED'),
    finish: ask
  })
}

/**
 * `apply` runs once for each operation. `describe` also answers a retry, from what is there now.
 * `prepare` runs every time, so only `apply` may act on what it found.
 */
export function preparedWriteCommand<T extends WriteRequest, P>(
  name: string,
  schema: z.ZodType<T>,
  prepare: (context: ResourceContext, input: T) => Promise<P>,
  apply: (call: Call<T> & { prepared: P }) => Receipt,
  describe: (call: Call<T>, receipt: Receipt) => object
): Command {
  return command(schema, 'desktop', {
    prepare,
    run: (call) => {
      const { input, receipts } = call
      const digest = createHash('sha256')
        .update(JSON.stringify([name, input]))
        .digest('hex')
      return inTransaction(call.db, () =>
        receipts.perform(
          { operationId: input.operationId, digest },
          () => apply(call),
          (receipt) => ({ status: receipt.outcome, ...describe(call, receipt) })
        )
      )
    },
    finish: asIs
  })
}

export const writeCommand = <T extends WriteRequest>(
  name: string,
  schema: z.ZodType<T>,
  apply: (call: Call<T>) => Receipt,
  describe: (call: Call<T>, receipt: Receipt) => object
): Command => preparedWriteCommand(name, schema, nothing, apply, describe)
