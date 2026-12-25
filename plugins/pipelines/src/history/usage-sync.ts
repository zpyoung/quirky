import type { Context } from '@quirky/plugin-sdk'
import type { RunHistoryStore } from './run-history'

const MAX_PAGES = 10

/** The host no longer has the sample that the cursor names, so its feed has to be read again. */
export function isUsageCursorExpired(error: unknown): boolean {
  return String(error).includes('cursor_expired')
}

/**
 * Copies the host's new usage samples into history. The host sorts samples by time and moves one to
 * a later time when an unfinished turn's cost grows, which would leave a plain cursor past it. So the
 * sample last read must still come next, or reading starts again before anything that could move.
 */
export async function syncProjectUsage(
  context: Pick<Context, 'agentUsage'>,
  history: RunHistoryStore,
  projectKey: string,
  deadline = Number.POSITIVE_INFINITY
): Promise<void> {
  if (!context.agentUsage) {
    return
  }
  const resume = history.usage.resumePoint(projectKey)
  const { earlier } = resume
  let { cursor, expected } = resume
  for (let pageCount = 0; pageCount < MAX_PAGES && Date.now() < deadline; pageCount++) {
    let page: Awaited<ReturnType<Context['agentUsage']['changes']>>
    try {
      page = await context.agentUsage.changes({ projectKey, cursor, limit: 100 })
    } catch (error) {
      if (!isUsageCursorExpired(error) || earlier.length === 0) {
        return
      }
      cursor = earlier.shift()
      expected = null
      continue
    }
    const first = page.items[0]
    if (
      expected &&
      (first?.sampleId !== expected.sampleId || first.capturedAt !== expected.capturedAt)
    ) {
      cursor = earlier.shift()
      expected = null
      continue
    }
    expected = null
    history.usage.save(projectKey, page.items)
    const last = page.items.at(-1)?.cursor
    if (last) {
      history.usage.setCursor(projectKey, last)
    }
    if (!page.cursor) {
      return
    }
    cursor = page.cursor
  }
}
