import type { ExportedRunSummary } from '../../../../../plugins/pipelines/src/contracts/pipelines-exports-v1'
import {
  requireGrant,
  type ArmHost,
  type ObserverLink,
  type ObserverRequest
} from './subscription-arm.ts'

export type RunsPage = { runs: ExportedRunSummary[]; cursor: string | null }

export type ListRead = {
  runs: Record<string, ExportedRunSummary>
  /** Later pages may be newer. Only what the first page saw is certainly covered. */
  through: number
}

/** One page of `runs.list`, or null once the connection is gone. */
export async function readListPage(
  host: ArmHost,
  request: ObserverRequest,
  link: ObserverLink,
  cursor: string | null,
  onRead?: () => void
): Promise<RunsPage | null> {
  const { projectKey } = request
  const body = JSON.stringify({ name: 'runs.list', version: 1, projectKey, cursor })
  const answer = await link.request(body, () => {
    requireGrant(host, request)
    onRead?.()
    return JSON.stringify(host.reads.listPage(projectKey, cursor))
  })
  return answer === null ? null : link.work((): RunsPage => JSON.parse(answer))
}

/** Pages the whole list, or returns null once the connection is gone. */
export async function readRunList(
  host: ArmHost,
  request: ObserverRequest,
  link: ObserverLink,
  shown: Record<string, ExportedRunSummary>
): Promise<ListRead | null> {
  // Rows that move between pages stay on screen until the next refresh.
  const runs = { ...shown }
  let through = 0
  let cursor: string | null = null
  do {
    const isFirst: boolean = cursor === null
    const page = await readListPage(host, request, link, cursor, () => {
      through = isFirst ? host.reads.sequence(request.projectKey) : through
    })
    if (!page) {
      return null
    }
    for (const run of page.runs) {
      runs[run.runId] = run
    }
    cursor = page.cursor
  } while (cursor !== null)
  return { runs, through }
}
