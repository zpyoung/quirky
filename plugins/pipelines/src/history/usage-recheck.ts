import type { Context } from '@quirky/plugin-sdk'
import type { PipelinesDb } from '../store/pipelines-db'
import type { RunHistoryStore } from './run-history'

const PAGE_SIZE = 100

function checkedKey(projectKey: string): string {
  return `usage_checked_at:${projectKey}`
}

/** When this project's usage was last read from the host. Null before the first time. */
export function usageCheckedAt(store: PipelinesDb, projectKey: string): number | null {
  const checkedAt = store.getMeta(checkedKey(projectKey))
  return checkedAt === null ? null : Number(checkedAt)
}

/** The host no longer has the sample that the cursor names, so its feed has to be read again. */
export function isUsageCursorExpired(error: unknown): boolean {
  return error instanceof Error && error.message.includes('cursor_expired')
}

/**
 * Finds corrections to samples that were already read. They keep their place in the usage feed, so
 * a cursor never reaches them again. This walks the whole feed over and over, one page a call.
 */
export async function recheckProjectUsage(
  context: Pick<Context, 'agentUsage'>,
  store: PipelinesDb,
  history: RunHistoryStore,
  projectKey: string,
  now = Date.now()
): Promise<void> {
  const run = store.db.prepare('SELECT 1 FROM runs WHERE project_key = ? LIMIT 1').get(projectKey)
  if (!context.agentUsage || !run) {
    return
  }
  const cursorKey = `usage_recheck:${projectKey}`
  const cursor = store.getMeta(cursorKey) || undefined
  let page
  try {
    page = await context.agentUsage.changes({ projectKey, cursor, limit: PAGE_SIZE })
  } catch (error) {
    // Any other failure can continue later.
    if (isUsageCursorExpired(error)) {
      store.setMeta(cursorKey, '')
    }
    return
  }
  history.ingestUsageSamples(projectKey, page.items)
  store.setMeta(cursorKey, page.cursor ?? '')
  store.setMeta(checkedKey(projectKey), String(now))
}
