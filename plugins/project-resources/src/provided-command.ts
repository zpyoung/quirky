import type { ProjectCatalog } from '@quirky/plugin-sdk'
import type { DatabaseSync } from 'node:sqlite'
import type { z } from 'zod'
import type { ResourceContext } from './approved-projects'
import { openedStore, requireApproved, storesOf, type Stores } from './project-stores'
import { ReferenceRefusal } from './reference-refusal'
import { performOnce, readIndexed, refusalOf, type Command } from './scoped-command'
import type { OperationReceipts, Receipt } from './store/operation-receipts'
import { SearchIndex } from './store/search-index'

/** The app itself, as the manifest names it among the consumers of a route. */
const HOST_CONSUMER = 'quirky.host'

type ProvidedCall<T> = Stores & {
  input: T
  projectKey: string
  /** The plugin that asked, or the app. It only ever speaks for its own records. */
  consumer: string
  catalog: ProjectCatalog
  index: SearchIndex
}
type Provided<T> = {
  name: string
  version: number
  schema: z.ZodType<T>
  /** The app may ask as well, and then calls as the owner's desktop. */
  forHost?: boolean
}

/** Who asks about which one project. Agents and paired devices never do. */
async function askerOf(
  { invocation: caller, requests }: Pick<ResourceContext, 'invocation' | 'requests'>,
  { name, version, forHost }: Pick<Provided<unknown>, 'name' | 'version' | 'forHost'>
): Promise<{ projectKey: string; consumer: string }> {
  const [projectKey, ...others] = caller?.projectKeys ?? []
  if (caller && projectKey && others.length === 0) {
    const { kind, subject: consumer, authority } = caller
    if (kind === 'desktop' && forHost) {
      return { projectKey, consumer: HOST_CONSUMER }
    }
    if (
      kind === 'plugin' &&
      authority &&
      (await requests.verify({ consumer, projectKey, name, version, authority }))
    ) {
      return { projectKey, consumer }
    }
  }
  throw new Error('scope_denied')
}

/** Answers another plugin, or the app, about the one project its caller is in. */
export function providedCommand<T>(
  route: Provided<T>,
  run: (call: ProvidedCall<T>, db: DatabaseSync, receipts: OperationReceipts) => object
): Command {
  return async (context, raw, checkGeneration) => {
    const { projectKey, consumer } = await askerOf(context, route)
    const parsed = route.schema.safeParse(raw)
    try {
      if (!parsed.success) {
        throw new ReferenceRefusal('invalid_argument')
      }
      const value = await openedStore(
        context,
        checkGeneration,
        requireApproved(projectKey),
        (db, catalog) => {
          const { receipts, ...stores } = storesOf(db, projectKey)
          const index = new SearchIndex(db, [projectKey])
          const call = { ...stores, input: parsed.data, projectKey, consumer, catalog, index }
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
