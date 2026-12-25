import type { ExportedRunSummary } from '../../../../../plugins/pipelines/src/contracts/pipelines-exports-v1'
import {
  requireGrant,
  type ArmHost,
  type ObserverLink,
  type ObserverRequest
} from './subscription-arm.ts'

type RunsPage = { runs: ExportedRunSummary[]; cursor: string | null }

export type ListRead = {
  runs: Record<string, ExportedRunSummary>
  /** Later pages may be newer. Only what the first page saw is certainly covered. */
  through: number
}

/** Pages the whole list with `runs.list`, or returns null once the connection is gone. */
export async function readRunList(
  host: ArmHost,
  request: ObserverRequest,
  link: ObserverLink,
  shown: Record<string, ExportedRunSummary>
): Promise<ListRead | null> {
  const { reads } = host
  const { projectKey } = request
  // Rows that move between pages stay on screen until the next refresh.
  const runs = { ...shown }
  let through = 0
  let cursor: string | null = null
  do {
    const pageCursor: string | null = cursor
    const body = JSON.stringify({ name: 'runs.list', version: 1, projectKey, cursor: pageCursor })
    const answer = await link.request(body, () => {
      requireGrant(host, request)
      through = pageCursor === null ? reads.sequence(projectKey) : through
      return JSON.stringify(reads.listPage(projectKey, pageCursor))
    })
    if (answer === null) {
      return null
    }
    const page = link.work((): RunsPage => JSON.parse(answer))
    for (const run of page.runs) {
      runs[run.runId] = run
    }
    cursor = page.cursor
  } while (cursor !== null)
  return { runs, through }
}
