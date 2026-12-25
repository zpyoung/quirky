import type { Invocation, ProjectCatalog } from '@quirky/plugin-sdk'
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { ResourceContext } from './approved-projects'
import type { LinkedPlace } from './association'
import type { Placement } from './collection'
import { forPairedReader } from './paired-text'
import { ReferenceRefusal, type RefusalCode } from './reference-refusal'
import { AssociationStore } from './store/association-store'
import { BindingStore } from './store/binding-store'
import { CollectionStore } from './store/collection-store'
import { HealthStore } from './store/health-store'
import { HomeStore } from './store/home-store'
import { MembershipStore } from './store/membership-store'
import { OperationReceipts, type Receipt } from './store/operation-receipts'
import { ResourceStore } from './store/resource-store'
import { ResourceUses } from './store/resource-uses'
import { SearchIndex } from './store/search-index'
import { inTransaction, openResourcesDb, UnsupportedStoreVersion } from './store/resources-db'
import { RevisionConflict, type Revised } from './store/revision-conflict'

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
      current?: Revised
      placements?: Placement[]
      associations?: LinkedPlace[]
    }
export const confirmedUses = {
  /** The memberships the user was shown. Any other one stops the change. */
  confirmedMemberships: z.array(id).max(100).optional(),
  /** The links the user was shown, in the same way. */
  confirmedAssociations: z.array(id).max(100).optional()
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
  bindings: BindingStore
  health: HealthStore
  collections: CollectionStore
  memberships: MembershipStore
  associations: AssociationStore
  uses: ResourceUses
  home: HomeStore
}
export type Call<T> = Stores & { input: T; catalog: ProjectCatalog; caller: Invocation }
type Receipts = { receipts: OperationReceipts }
type ScopedCall<T, P> = Call<T> & Receipts & { db: DatabaseSync; prepared: P }

/** Opens the store for a moment, after checking the grant again. */
export type InStore<T> = <R>(work: (call: Call<T>) => R) => Promise<R>

/** The store is only open during `run`, because the host can take seconds to answer. */
type Steps<T, P, V> = {
  prepare: (context: ResourceContext, input: T, inStore: InStore<T>) => Promise<P>
  run: (call: ScopedCall<T, P>) => V
  finish: (context: ResourceContext, value: V, input: T, inStore: InStore<T>) => Promise<unknown>
}

/** Something is used in a place the user was not shown when they confirmed its removal. */
export class PlacementsChanged extends Error {
  readonly placements: Placement[]
  readonly associations: LinkedPlace[]

  constructor(placements: Placement[], associations: LinkedPlace[]) {
    super('This is used in a place that was not confirmed.')
    this.name = 'PlacementsChanged'
    this.placements = placements
    this.associations = associations
  }
}

/** Stops a change until the user was shown every place that uses the resource. */
export function requireConfirmedUses(
  { memberships, associations }: Stores,
  resourceId: string,
  confirmed: { confirmedMemberships?: string[]; confirmedAssociations?: string[] }
): Placement[] {
  const placements = memberships.placements([resourceId])
  const links = associations.placesOf([resourceId])
  const shown = new Set([
    ...(confirmed.confirmedMemberships ?? []),
    ...(confirmed.confirmedAssociations ?? [])
  ])
  if (
    placements.some(({ membershipId }) => !shown.has(membershipId)) ||
    links.some((link) => !shown.has(link.id))
  ) {
    throw new PlacementsChanged(placements, links)
  }
  return placements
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
      placements: error.placements,
      associations: error.associations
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

const answerFor = ({ kind }: Invocation, value: unknown): CommandResult => ({
  ok: true,
  value: kind === 'paired-device' ? forPairedReader(value) : value
})

/** `permit` answers which projects can be read, or throws before the store is opened. */
async function openedStore<P, V>(
  context: Pick<ResourceContext, 'profile' | 'projects'>,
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

const requireApproved = (projectKey: string) => (approved: string[]) => {
  if (!approved.includes(projectKey)) {
    throw new Error('scope_denied')
  }
}

function storesOf(db: DatabaseSync, projectKey: string) {
  const scope = { db, projectKey, now: Date.now }
  const collections = new CollectionStore(scope)
  const resources = new ResourceStore(scope)
  return {
    resources,
    bindings: new BindingStore(scope, resources),
    health: new HealthStore(scope),
    collections,
    memberships: new MembershipStore(scope, collections),
    associations: new AssociationStore(scope),
    uses: new ResourceUses(scope),
    home: new HomeStore(scope),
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
    const opened = <R>(work: (db: DatabaseSync, call: Call<T> & Receipts) => R) =>
      openedStore(context, checkGeneration, requireApproved(input.projectKey), (db, catalog) =>
        work(db, { input, catalog, caller, ...storesOf(db, input.projectKey) })
      )
    const inStore: InStore<T> = (work) => opened((db, call) => inTransaction(db, () => work(call)))
    try {
      const prepared = await prepare(context, input, inStore)
      const value = await opened((db, call) => run({ ...call, db, prepared }))
      return answerFor(caller, await finish(context, value, input, inStore))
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

/** The first read after a change also indexes it, which needs the write lock. */
const readIndexed = <V>(db: DatabaseSync, index: SearchIndex, read: () => V): V =>
  index.isComplete()
    ? inTransaction(db, read, 'DEFERRED')
    : inTransaction(db, () => {
        index.complete()
        return read()
      })

export type SearchCall<T> = {
  input: T
  catalog: ProjectCatalog
  caller: Invocation
  index: SearchIndex
  /** The projects this caller can search now, whatever it asked for. */
  projectKeys: string[]
  storesOf: (projectKey: string) => Stores
}

/** Reads across every permitted project. A refused one is left out without saying so. */
function acrossProjects<T extends { projectKeys?: string[] }>(
  schema: z.ZodType<T>,
  read: (db: DatabaseSync, call: Omit<SearchCall<T>, 'index'>) => object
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
        (db, catalog, projectKeys) =>
          read(db, { input, catalog, caller, projectKeys, storesOf: (key) => storesOf(db, key) })
      )
      return answerFor(caller, value)
    } catch (error) {
      return refusalOf(error)
    }
  }
}

export const searchCommand = <T extends { projectKeys?: string[] }>(
  schema: z.ZodType<T>,
  run: (call: SearchCall<T>) => object
): Command =>
  acrossProjects(schema, (db, call) => {
    const index = new SearchIndex(db, call.projectKeys)
    return readIndexed(db, index, () => run({ ...call, index }))
  })

/** The same without the search index, for a list that needs none of its text. */
export const projectsCommand = <T extends { projectKeys?: string[] }>(
  schema: z.ZodType<T>,
  run: (call: Omit<SearchCall<T>, 'index'>) => object
): Command => acrossProjects(schema, (db, call) => inTransaction(db, () => run(call), 'DEFERRED'))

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

/** Reads what is saved, asks about it, then keeps what it learned if the grant still stands. */
export function checkCommand<T extends ReadRequest, P, V>(
  schema: z.ZodType<T>,
  ask: (context: ResourceContext, input: T, inStore: InStore<T>) => Promise<P>,
  keep: (call: Call<T> & { prepared: P }) => V,
  answer: (context: ResourceContext, value: V, input: T, inStore: InStore<T>) => Promise<object>
): Command {
  return command(schema, 'read', {
    prepare: ask,
    run: (call) => inTransaction(call.db, () => keep(call)),
    finish: answer
  })
}

/** Runs `apply` once for each operation and answers a retry from what is there now. */
function performOnce<T extends { operationId: string }>(
  { db, receipts }: { db: DatabaseSync; receipts: OperationReceipts },
  name: string,
  input: T,
  apply: () => Receipt,
  describe: (receipt: Receipt) => object
) {
  const digest = createHash('sha256')
    .update(JSON.stringify([name, input]))
    .digest('hex')
  return inTransaction(db, () =>
    receipts.perform({ operationId: input.operationId, digest }, apply, (receipt) => ({
      status: receipt.outcome,
      ...describe(receipt)
    }))
  )
}

export type HostReadCall<T> = SearchCall<T> & Stores & { projectKey: string }

/**
 * Answers the app's own screens about one project. The host checked the route and the grants, and
 * it checks them again before it passes the answer on.
 */
export const hostRead =
  <T>(schema: z.ZodType<T>, run: (call: HostReadCall<T>) => object): Command =>
  async ({ invocation: caller, ...context }, raw, checkGeneration) => {
    const [projectKey, ...others] = caller?.projectKeys ?? []
    // Agents call as the CLI, and nothing here is theirs to read yet, whatever its `visibility`.
    if (
      !caller ||
      !['desktop', 'paired-device'].includes(caller.kind) ||
      !projectKey ||
      others.length > 0
    ) {
      throw new Error('scope_denied')
    }
    const parsed = schema.safeParse(raw)
    if (!parsed.success) {
      return refusalOf(new ReferenceRefusal('invalid_argument'))
    }
    try {
      const value = await openedStore(
        context,
        checkGeneration,
        requireApproved(projectKey),
        (db, catalog) => {
          const index = new SearchIndex(db, [projectKey])
          const { receipts: _receipts, ...stores } = storesOf(db, projectKey)
          return readIndexed(db, index, () =>
            run({
              ...stores,
              input: parsed.data,
              catalog,
              caller,
              index,
              projectKey,
              projectKeys: [projectKey],
              storesOf: () => stores
            })
          )
        }
      )
      return answerFor(caller, value)
    } catch (error) {
      return refusalOf(error)
    }
  }

type ProvidedCall<T> = Stores & {
  input: T
  projectKey: string
  /** The plugin that asked. It only ever speaks for its own records. */
  consumer: string
  index: SearchIndex
}
type Provided<T> = { name: string; version: number; schema: z.ZodType<T> }

/** Answers another plugin about the one project its caller is in. */
function providedCommand<T>(
  { name, version, schema }: Provided<T>,
  run: (call: ProvidedCall<T>, db: DatabaseSync, receipts: OperationReceipts) => object
): Command {
  return async (context, raw, checkGeneration) => {
    const caller = context.invocation
    const [projectKey, ...others] = caller?.projectKeys ?? []
    if (caller?.kind !== 'plugin' || !caller.authority || !projectKey || others.length > 0) {
      throw new Error('scope_denied')
    }
    const { subject: consumer, authority } = caller
    if (!(await context.requests.verify({ consumer, projectKey, name, version, authority }))) {
      throw new Error('scope_denied')
    }
    const parsed = schema.safeParse(raw)
    try {
      if (!parsed.success) {
        throw new ReferenceRefusal('invalid_argument')
      }
      const value = await openedStore(
        context,
        checkGeneration,
        requireApproved(projectKey),
        (db) => {
          const { receipts, ...stores } = storesOf(db, projectKey)
          const index = new SearchIndex(db, [projectKey])
          const call = { ...stores, input: parsed.data, projectKey, consumer, index }
          return run(call, db, receipts)
        }
      )
      return { ok: true, value }
    } catch (error) {
      const refusal = refusalOf(error)
      return refusal.ok ? refusal : { ok: false, code: refusal.code, message: refusal.message }
    }
  }
}

export const providedRead = <T>(
  route: Provided<T>,
  run: (call: ProvidedCall<T>) => object
): Command => providedCommand(route, (call, db) => readIndexed(db, call.index, () => run(call)))

export const providedWrite = <T extends { operationId: string }>(
  route: Provided<T>,
  apply: (call: ProvidedCall<T>) => Receipt,
  describe: (call: ProvidedCall<T>, receipt: Receipt) => object
): Command =>
  providedCommand(route, (call, db, receipts) =>
    performOnce(
      { db, receipts },
      `${call.consumer}/${route.name}`,
      call.input,
      () => apply(call),
      (receipt) => describe(call, receipt)
    )
  )

/**
 * `apply` runs once for each operation. `describe` also answers a retry, from what is there now.
 * `prepare` runs every time, so only `apply` may act on what it found.
 */
export function preparedWriteCommand<T extends WriteRequest, P>(
  name: string,
  schema: z.ZodType<T>,
  prepare: (context: ResourceContext, input: T, inStore: InStore<T>) => Promise<P>,
  apply: (call: Call<T> & { prepared: P }) => Receipt,
  describe: (call: Call<T>, receipt: Receipt) => object
): Command {
  return command(schema, 'desktop', {
    prepare,
    run: (call) =>
      performOnce(
        call,
        name,
        call.input,
        () => apply(call),
        (receipt) => describe(call, receipt)
      ),
    finish: asIs
  })
}

export const writeCommand = <T extends WriteRequest>(
  name: string,
  schema: z.ZodType<T>,
  apply: (call: Call<T>) => Receipt,
  describe: (call: Call<T>, receipt: Receipt) => object
): Command => preparedWriteCommand(name, schema, nothing, apply, describe)
