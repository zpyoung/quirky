import { z } from 'zod'
import type { ResourceContext } from './approved-projects'
import { openedStore, requireApproved, storesOf } from './project-stores'
import { isScopeDenied } from './record-provider'
import { isAsReviewed, lookAgain, type ReadStore } from './start-checks'
import { digestOfOperation } from './start-draft'
import { isUnresolved, isVoided, voidStart } from './start-progress'
import { inTransaction } from './store/resources-db'
import { isExpired, reviewedIn, type StartRow } from './store/start-store'

const verifyInput = z.strictObject({ operationId: z.string().min(1).max(200) })

const canStillStart = (row: StartRow | null): row is StartRow =>
  row !== null && row.target === 'loop' && isUnresolved(row) && !isExpired(row) && !isVoided(row)

/**
 * The host asks this right before New loop starts its agent, because the dialog can stay open while
 * the resources change. False ends the draft. An error starts nothing and leaves it usable.
 */
export async function verifyLoopDraft(
  { invocation: caller, ...context }: ResourceContext,
  raw: unknown,
  checkGeneration: () => void
): Promise<{ ready: boolean }> {
  const [projectKey, ...others] = caller?.projectKeys ?? []
  if (caller?.kind !== 'desktop' || !projectKey || others.length > 0) {
    throw new Error('scope_denied')
  }
  const digest = digestOfOperation(verifyInput.parse(raw).operationId)
  if (digest === null) {
    return { ready: false }
  }
  const read = <R>(
    work: (call: Parameters<Parameters<ReadStore>[0]>[0] & ReturnType<typeof storesOf>) => R
  ): Promise<R> =>
    openedStore(context, checkGeneration, requireApproved(projectKey), (db, catalog) =>
      inTransaction(db, () => work({ ...storesOf(db, projectKey), catalog, caller }), 'DEFERRED')
    )
  try {
    const row = await read(({ starts }) => starts.byDigest(digest))
    const payload = canStillStart(row) ? reviewedIn(row, projectKey) : null
    const look = payload && (await lookAgain(context, payload, read))
    if (!payload || !look) {
      return { ready: false }
    }
    return {
      ready: await read(
        (call) => canStillStart(call.starts.byDigest(digest)) && isAsReviewed(call, payload, look)
      )
    }
  } catch (error) {
    if (isScopeDenied(error)) {
      voidStart(digest)
    }
    throw error
  }
}
